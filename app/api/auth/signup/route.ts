import { NextResponse, after } from "next/server";
import bcrypt from "bcryptjs";
import { timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";
import { normalizeJoinCode } from "@/lib/codes";
import { MAX_PER_IP, clientIp, ipKey, isThrottled, pauseMessage, recordFailure } from "@/lib/throttle";
import { breachedPasswordProblem } from "@/lib/pwned";
import { emailConfigured, sendEmail } from "@/lib/email";
import { siteOrigin } from "@/lib/site";
import { createAccount } from "@/lib/signup-db";
import { alreadyHaveAccountEmail, confirmSignupEmail, makeSignupToken } from "@/lib/account-links";

/** Accounts one address can create inside the throttle window. */
const MAX_SIGNUPS_PER_IP = 10;
/** Signup emails to one inbox inside the throttle window. */
const MAX_SIGNUPS_PER_EMAIL = 3;
const signupIpKey = (ip: string | null) => (ip ? `signup:${ip}` : null);

/** Compare without leaking, through timing, how much of the code was right. */
function sameSecret(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 120) : "";
  const code = typeof body?.code === "string" ? body.code : "";

  const addressKey = ipKey(clientIp(req.headers));
  const signupKey = signupIpKey(clientIp(req.headers));
  const paused = await isThrottled([addressKey, signupKey]);
  if (paused) return NextResponse.json({ error: pauseMessage(paused) }, { status: 429 });

  // Anyone can make an account and set up their own LLC — that's how a new
  // landlord gets started, and every account only ever sees its own
  // companies, so an open door exposes nobody else's books. The code box is
  // optional: a join code from an LLC's owner puts you straight onto that
  // team. An owner who wants the old invite-only door can set
  // SIGNUPS=invite-only, and then SIGNUP_CODE or a live join code is needed.
  const inviteOnly = process.env.SIGNUPS === "invite-only";
  const requiredCode = process.env.SIGNUP_CODE ?? "";
  const matchesSignupCode = requiredCode !== "" && code.trim() !== "" && sameSecret(code.trim(), requiredCode);

  const token = matchesSignupCode ? "" : normalizeJoinCode(code);
  const invite = token ? await prisma.invite.findUnique({ where: { token } }) : null;
  const validJoinCode = Boolean(invite && !invite.acceptedAt && invite.expiresAt > new Date());

  if (code.trim() && !matchesSignupCode && !validJoinCode) {
    await recordFailure([{ key: addressKey, max: MAX_PER_IP }]);
    return NextResponse.json(
      {
        error: inviteOnly
          ? "That code isn't valid — it may have been used already or expired."
          : "That join code isn't valid — it may have been used already or expired. Leave it blank to set up your own LLC.",
      },
      { status: 403 }
    );
  }
  if (inviteOnly && !matchesSignupCode && !validJoinCode) {
    await recordFailure([{ key: addressKey, max: MAX_PER_IP }]);
    return NextResponse.json(
      { error: "Signups here are by invitation. Ask an LLC's owner for a join code." },
      { status: 403 }
    );
  }

  if (!email || !email.includes("@")) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (!password || password.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }
  if (email.length > 200 || password.length > 200) {
    return NextResponse.json({ error: "That's too long." }, { status: 400 });
  }

  const breached = await breachedPasswordProblem(password);
  if (breached) return NextResponse.json({ error: breached }, { status: 400 });

  // Asking about the same email is limited too, whether or not it has an
  // account, so nobody's inbox can be filled from here.
  const emailKey = `signup:email:${email}`;
  const emailPaused = await isThrottled([emailKey]);
  if (emailPaused) return NextResponse.json({ error: pauseMessage(emailPaused) }, { status: 429 });
  await recordFailure([
    { key: signupKey, max: MAX_SIGNUPS_PER_IP },
    { key: emailKey, max: MAX_SIGNUPS_PER_EMAIL },
  ]);

  const passwordHash = await bcrypt.hash(password, 12);
  const pending = { email, name, passwordHash, code: validJoinCode ? token : "" };

  // The answer is the same whether or not the email has an account, and it
  // goes out before anything is looked up. Which of the two emails follows
  // is only ever seen by whoever reads that inbox, and the account isn't
  // made until they use the link, so nobody can register someone else's address.
  if (emailConfigured()) {
    const origin = siteOrigin(req.url);
    after(async () => {
      const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
      const link = `${origin}/signup/confirm?token=${encodeURIComponent(makeSignupToken(process.env.NEXTAUTH_SECRET ?? "", pending))}`;
      const sent = await sendEmail({ to: email, ...(existing ? alreadyHaveAccountEmail(origin) : confirmSignupEmail(link)) });
      if (!sent.sent) console.error("signup email not sent:", sent.reason);
    });
    return NextResponse.json({ ok: true, checkEmail: true });
  }

  // No way to send email (a local copy, or a site not set up yet): make it now.
  const made = await createAccount(pending);
  if (!made.ok) {
    return NextResponse.json({ error: "Couldn't create that account. If you already have one, sign in or reset its password." }, { status: 409 });
  }
  return NextResponse.json({ ok: true, joinedCompanyId: made.joined });
}
