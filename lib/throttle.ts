import { prisma } from "@/lib/prisma";
import { LOCK_MS, WINDOW_MS, afterFailure, lockedFor } from "@/lib/throttle-rules";

export * from "@/lib/throttle-rules";

/**
 * Storage for the rules in throttle-rules.ts. It lives in the database rather
 * than in memory because the app runs on serverless functions — memory is
 * per-instance and gone between requests.
 */

/** Seconds of pause left across these keys, or 0 when none is paused. */
export async function isThrottled(keys: (string | null)[]): Promise<number> {
  const live = keys.filter((k): k is string => Boolean(k));
  if (live.length === 0) return 0;
  const rows = await prisma.loginThrottle.findMany({ where: { key: { in: live } } });
  const now = new Date();
  return rows.reduce((worst, r) => Math.max(worst, lockedFor(r, now)), 0);
}

/** One more wrong answer against each key, with each key's own ceiling. */
export async function recordFailure(entries: { key: string | null; max: number }[]) {
  const now = new Date();
  for (const { key, max } of entries) {
    if (!key) continue;
    const row = await prisma.loginThrottle.findUnique({ where: { key } });
    const next = afterFailure(row, max, now);
    await prisma.loginThrottle.upsert({
      where: { key },
      create: { key, ...next },
      update: next,
    });
  }
}

/**
 * A right answer wipes the account's slate. The address key is deliberately
 * left alone — one good login from a machine that has been guessing at forty
 * accounts is not a reason to trust it. Also sweeps rows nobody has touched
 * in a day, so the table can't grow without bound.
 */
export async function clearFailures(key: string) {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await prisma.$transaction([
    prisma.loginThrottle.deleteMany({ where: { key } }),
    prisma.loginThrottle.deleteMany({ where: { updatedAt: { lt: dayAgo } } }),
  ]);
}

type AttemptKey = { key: string | null; max: number };

/**
 * Count a sign-in attempt BEFORE the password is looked at, in one atomic
 * statement. Counting only after a wrong answer leaves a gap: a hundred
 * guesses sent at the same moment would all read "no failures yet" and all
 * be checked. Here the sixth of them is refused whatever it contains.
 *
 * Follow with failAttempt when the answer was wrong, or passAttempt when it
 * was right (or was only half an answer, like a password with no code yet).
 */
export async function takeAttempt(entries: AttemptKey[]): Promise<{ allowed: boolean }> {
  let allowed = true;
  const windowSecs = WINDOW_MS / 1000;
  for (const { key, max } of entries) {
    if (!key) continue;
    const [row] = await prisma.$queryRaw<{ failures: number; locked: boolean }[]>`
      INSERT INTO "LoginThrottle" AS t ("key", "failures", "windowStart", "lockedUntil", "updatedAt")
      VALUES (${key}, 1, timezone('utc', now()), NULL, timezone('utc', now()))
      ON CONFLICT ("key") DO UPDATE SET
        "failures" = CASE WHEN t."windowStart" > timezone('utc', now()) - make_interval(secs => ${windowSecs}::double precision)
          THEN t."failures" + 1 ELSE 1 END,
        "windowStart" = CASE WHEN t."windowStart" > timezone('utc', now()) - make_interval(secs => ${windowSecs}::double precision)
          THEN t."windowStart" ELSE timezone('utc', now()) END,
        "updatedAt" = timezone('utc', now())
      RETURNING "failures", COALESCE("lockedUntil" > timezone('utc', now()), false) AS locked`;
    if (row.locked || row.failures > max) allowed = false;
  }
  return { allowed };
}

/** The answer was wrong. Pauses any key that has reached its ceiling, and says which were paused just now. */
export async function failAttempt(entries: AttemptKey[]): Promise<string[]> {
  const now = new Date();
  const paused: string[] = [];
  for (const { key, max } of entries) {
    if (!key) continue;
    const r = await prisma.loginThrottle.updateMany({
      where: { key, failures: { gte: max }, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
      data: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
    });
    if (r.count === 1) paused.push(key);
  }
  return paused;
}

/**
 * The answer was right: wipe the account's count, and give the address its
 * one attempt back without forgiving the wrong ones it has made.
 */
export async function passAttempt(entries: AttemptKey[]) {
  for (const { key } of entries) {
    if (!key) continue;
    if (key.startsWith("ip:")) await refundAttempt([{ key, max: 0 }]);
    else await clearFailures(key);
  }
}

/** Take back an attempt that turned out not to be a guess. */
export async function refundAttempt(entries: AttemptKey[]) {
  const keys = entries.map((e) => e.key).filter((k): k is string => Boolean(k));
  await prisma.loginThrottle.updateMany({ where: { key: { in: keys }, failures: { gt: 0 } }, data: { failures: { decrement: 1 } } });
}
