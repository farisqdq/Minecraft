import { NextResponse } from "next/server";
import { MAX_PER_IP, clientIp, ipKey, isThrottled, pauseMessage, recordFailure } from "@/lib/throttle";
import { readSignupToken } from "@/lib/account-links";
import { createAccount } from "@/lib/signup-db";

/** Makes the account from the emailed link. Works once: after that the email is taken. */
export async function POST(req: Request) {
  const addressKey = ipKey(clientIp(req.headers));
  const paused = await isThrottled([addressKey]);
  if (paused) return NextResponse.json({ error: pauseMessage(paused) }, { status: 429 });

  const body = await req.json().catch(() => null);
  const pending = readSignupToken(process.env.NEXTAUTH_SECRET ?? "", body?.token);
  if (!pending) {
    await recordFailure([{ key: addressKey, max: MAX_PER_IP }]);
    return NextResponse.json({ error: "That link has expired or isn't complete. Sign up again to get a new one." }, { status: 400 });
  }
  const made = await createAccount(pending);
  if (!made.ok) return NextResponse.json({ error: "That link was already used. Sign in instead." }, { status: 409 });
  return NextResponse.json({ ok: true, joinedCompanyId: made.joined });
}
