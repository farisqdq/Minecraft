import type { AuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { clientIp, failAttempt, isThrottled, passAttempt, refundAttempt, takeAttempt } from "@/lib/throttle";
import { alertLockedAccount } from "@/lib/login-alert";
import { loginThrottleKeys } from "@/lib/login-rules";
import { cookieFrom, readTrustToken, trustCookieName } from "@/lib/device-trust";
import { open } from "@/lib/sealed";
import { hashRecoveryCode, looksLikeRecoveryCode, verifyTotp } from "@/lib/totp";
import { TWO_FACTOR_INVALID, TWO_FACTOR_REQUIRED } from "@/lib/auth-messages";
import { recordActivity } from "@/lib/activity-db";

/**
 * Who a session belongs to. Two different kinds of person sign in here and
 * they must never be mistaken for one another:
 *
 *   "user"   — a landlord or someone on their team. Reaches data by walking
 *              user -> company -> property, which is the whole ledger.
 *   "tenant" — someone renting one unit. Reaches exactly their own tenant row
 *              and nothing that hangs off a company.
 *   "owner"  — a property owner or investor (PropertyOwner), reading only
 *              the properties they've been assigned. Never writes.
 *
 * Every token carries this, and `getCurrentUserId` refuses anything that
 * isn't "user". A role column on a shared table would put the three one
 * missed `if` apart; this keeps them in separate tables with separate
 * providers.
 */
export type SessionKind = "user" | "tenant" | "owner";

/**
 * A real bcrypt hash of a random string, compared against when an email has
 * no account. Without it, a wrong password for a real account takes a
 * quarter of a second (bcrypt) and one for a made-up email takes none, and
 * that difference is enough to learn which emails are customers. Cost 12,
 * the same as every account the signup routes create.
 */
const DUMMY_HASH = bcrypt.hashSync(`no-account-${Math.random()}`, 12);

type RawHeaders = Record<string, unknown> | undefined;

function header(headers: RawHeaders, name: string): string | null {
  const v = headers?.[name] ?? headers?.[name.toLowerCase()];
  return typeof v === "string" ? v : null;
}

/** When this device was trusted for this account, or null. */
function trustedSince(kind: SessionKind, email: string, sessionVersion: number, headers: RawHeaders) {
  return readTrustToken({
    secret: process.env.NEXTAUTH_SECRET ?? "",
    token: cookieFrom(header(headers, "cookie"), trustCookieName(kind)),
    kind,
    email,
    sessionVersion,
  });
}

/**
 * One wrong answer. When it's the one that pauses a real account (or a
 * trusted device of it), the admins hear about it. An email with no account
 * is paused just the same, but there is nobody to warn about.
 */
async function wrongAnswer(
  kind: SessionKind,
  keys: { key: string | null; max: number }[],
  realEmail: string | null,
  ip: string | null
) {
  const paused = await failAttempt(keys);
  if (realEmail && paused.some((k) => !k.startsWith("ip:"))) alertLockedAccount(kind, realEmail, ip);
}

export const authOptions: AuthOptions = {
  session: {
    strategy: "jwt",
    // A week, renewed on each day of use. Someone signed in every day stays
    // signed in; a session nobody has touched for a week ends by itself.
    maxAge: 7 * 24 * 60 * 60,
    updateAge: 24 * 60 * 60,
  },
  pages: {
    signIn: "/login",
  },
  providers: [
    CredentialsProvider({
      id: "credentials",
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        code: { label: "Authenticator code", type: "text" },
      },
      async authorize(credentials, req) {
        const email = credentials?.email?.trim().toLowerCase();
        const password = credentials?.password;
        const code = credentials?.code?.trim() ?? "";
        if (!email || !password || email.length > 200 || password.length > 200) return null;

        const user = await prisma.user.findUnique({ where: { email } });
        const keys = loginThrottleKeys({
          kind: "user",
          email,
          ip: clientIp(req?.headers),
          trustedSince: user ? trustedSince("user", email, user.sessionVersion, req?.headers) : null,
        });

        // Paused accounts and addresses get the same answer as a wrong
        // password. The login page asks separately whether it's a pause, so
        // the person sees "try again in 12 minutes" rather than being told
        // their right password is wrong.
        if (await isThrottled(keys.map((k) => k.key))) return null;
        if (!(await takeAttempt(keys)).allowed) return null;

        // A miss on an unknown email counts too, and costs the same time, so
        // neither can be used to learn which emails have accounts.
        const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
        if (!user || !valid) {
          await wrongAnswer("user", keys, user ? email : null, clientIp(req?.headers));
          return null;
        }

        // Two-factor, when it's on. A right password alone gets you as far as
        // being asked for the code.
        if (user.totpSecret) {
          if (!code) {
            // The password was right and this is only half a sign-in, so it isn't a guess.
            await refundAttempt(keys);
            throw new Error(TWO_FACTOR_REQUIRED);
          }

          let passed = false;
          if (looksLikeRecoveryCode(code)) {
            // A backup code works once: it's removed as it's used, in a
            // single conditional update so two tabs can't both spend it.
            const hash = hashRecoveryCode(code);
            if (user.recoveryCodes.includes(hash)) {
              const spent = await prisma.user.updateMany({
                where: { id: user.id, recoveryCodes: { has: hash } },
                data: { recoveryCodes: user.recoveryCodes.filter((h) => h !== hash) },
              });
              passed = spent.count === 1;
            }
          } else {
            const secret = open(user.totpSecret);
            const step = secret ? verifyTotp({ secret, code, lastStep: user.totpLastStep }) : null;
            if (step != null) {
              // Record the window only if nobody got there first, so the same
              // code can't be used twice in the same thirty seconds.
              const claimed = await prisma.user.updateMany({
                where: {
                  id: user.id,
                  OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }],
                },
                data: { totpLastStep: step },
              });
              passed = claimed.count === 1;
            }
          }
          if (!passed) {
            await wrongAnswer("user", keys, user ? email : null, clientIp(req?.headers));
            throw new Error(TWO_FACTOR_INVALID);
          }
        }

        await passAttempt(keys);
        return {
          id: user.id,
          email: user.email,
          name: user.name ?? undefined,
          kind: "user",
          sv: user.sessionVersion,
        };
      },
    }),
    CredentialsProvider({
      id: "tenant",
      name: "Tenant portal",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        const email = credentials?.email?.trim().toLowerCase();
        const password = credentials?.password;
        if (!email || !password || email.length > 200 || password.length > 200) return null;

        const account = await prisma.tenantAccount.findUnique({
          where: { email },
          include: { tenant: { select: { id: true, name: true, active: true } } },
        });
        const keys = loginThrottleKeys({
          kind: "tenant",
          email,
          ip: clientIp(req?.headers),
          trustedSince: account ? trustedSince("tenant", email, account.sessionVersion, req?.headers) : null,
        });
        if (await isThrottled(keys.map((k) => k.key))) return null;
        if (!(await takeAttempt(keys)).allowed) return null;

        const valid = await bcrypt.compare(password, account?.passwordHash ?? DUMMY_HASH);
        if (!account || !valid) {
          await wrongAnswer("tenant", keys, account ? email : null, clientIp(req?.headers));
          return null;
        }

        // A tenant who has moved out keeps their record for the ledger's sake
        // but loses the portal — otherwise last year's tenant still sees the
        // place they left. Not counted as a failure: the password was right.
        if (!account.tenant.active) return null;

        await passAttempt(keys);
        await prisma.tenantAccount.update({
          where: { id: account.id },
          data: { lastLoginAt: new Date() },
        });

        return {
          id: account.id,
          email: account.email,
          name: account.tenant.name,
          kind: "tenant",
          sv: account.sessionVersion,
        };
      },
    }),
    CredentialsProvider({
      id: "owner",
      name: "Owner portal",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        const email = credentials?.email?.trim().toLowerCase();
        const password = credentials?.password;
        if (!email || !password || email.length > 200 || password.length > 200) return null;

        const owner = await prisma.propertyOwner.findUnique({ where: { email } });
        const keys = loginThrottleKeys({
          kind: "owner",
          email,
          ip: clientIp(req?.headers),
          trustedSince: owner ? trustedSince("owner", email, owner.sessionVersion, req?.headers) : null,
        });
        if (await isThrottled(keys.map((k) => k.key))) return null;
        if (!(await takeAttempt(keys)).allowed) return null;

        // An owner restored from a backup has no password yet (see the
        // schema); they compare against the dummy like an unknown email.
        const valid = await bcrypt.compare(password, owner?.passwordHash || DUMMY_HASH);
        if (!owner || !owner.passwordHash || !valid) {
          await wrongAnswer("owner", keys, owner ? email : null, clientIp(req?.headers));
          return null;
        }

        await passAttempt(keys);
        await prisma.propertyOwner.update({ where: { id: owner.id }, data: { lastLoginAt: new Date() } });

        return { id: owner.id, email: owner.email, name: owner.name, kind: "owner", sv: owner.sessionVersion };
      },
    }),
  ],
  // The activity log (a34): sign-ins and sign-outs, for all three kinds of account.
  events: {
    async signIn({ user }) {
      const kind = (user as { kind?: SessionKind }).kind;
      await recordActivity({
        actorKind: kind === "tenant" || kind === "owner" ? kind : "user",
        actorId: user.id,
        actorEmail: user.email ?? "",
        actorName: user.name ?? null,
        method: "EVENT",
        path: "sign-in",
      });
    },
    async signOut({ token }) {
      if (!token || typeof token.id !== "string") return;
      await recordActivity({
        actorKind: token.kind === "tenant" || token.kind === "owner" ? token.kind : "user",
        actorId: token.id,
        actorEmail: typeof token.email === "string" ? token.email : "",
        actorName: typeof token.name === "string" ? token.name : null,
        method: "EVENT",
        path: "sign-out",
      });
    },
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        const kind = (user as { kind?: SessionKind }).kind;
        token.kind = kind === "tenant" || kind === "owner" ? kind : "user";
        token.sv = (user as { sv?: number }).sv ?? 0;
      }
      // Landlord tokens minted before this field existed carry no kind. They
      // were landlords, so that is what they stay — and it means nobody gets
      // signed out by the deploy. A tenant or owner token can only come from
      // the providers above, which always stamp their kind, so nothing gains
      // access by having the field missing.
      if (token.kind !== "tenant" && token.kind !== "owner") token.kind = "user";
      // Likewise a token from before sessionVersion existed: version 0, which
      // is every account's starting value, so it stays valid until the
      // account's first "sign out everywhere".
      if (typeof token.sv !== "number") token.sv = 0;
      return token;
    },
    async session({ session, token }) {
      session.kind = token.kind === "tenant" || token.kind === "owner" ? token.kind : "user";
      session.sv = typeof token.sv === "number" ? token.sv : 0;
      if (session.user) {
        session.user.id = token.id as string;
      }
      return session;
    },
  },
};
