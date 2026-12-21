import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { sendToDevices } from "@/lib/push-db";
import { takeAttempt } from "@/lib/throttle";
import type { ThrottleKind } from "@/lib/throttle-rules";

/** At most this many alerts per window, so someone guessing at every account can't flood the phone. */
const MAX_ALERTS = 10;

const DOOR: Record<ThrottleKind, string> = {
  user: "landlord account",
  tenant: "tenant login",
  owner: "property owner login",
};

export function lockAlertText(kind: ThrottleKind, email: string, ip: string | null) {
  return {
    title: "Repeated failed sign-ins",
    body: `${email} (${DOOR[kind]}) was paused for 15 minutes after 5 wrong tries${ip ? ` from ${ip}` : ""}.`,
  };
}

/**
 * Tell the site's admins, by phone notification and email, that one account
 * keeps failing to sign in. Sent after the response has gone: otherwise the
 * extra time would tell a stranger that the email has an account.
 */
export function alertLockedAccount(kind: ThrottleKind, email: string, ip: string | null) {
  const run = async () => {
    try {
      const { allowed } = await takeAttempt([{ key: "alert:login", max: MAX_ALERTS }]);
      if (!allowed) return;
      const admins = await prisma.user.findMany({
        where: { isAdmin: true },
        select: {
          email: true,
          pushSubscriptions: { select: { id: true, endpoint: true, p256dh: true, auth: true, userAgent: true } },
        },
      });
      const { title, body } = lockAlertText(kind, email, ip);
      for (const a of admins) {
        await sendToDevices(a.pushSubscriptions, { title, body, url: "/dashboard/admin/activity", tag: "login-alert" });
        await sendEmail({
          to: a.email,
          subject: `Rent Roll: ${title.toLowerCase()} on ${email}`,
          text: `${body}\n\nIf that was you or someone you know, nothing needs doing. If not, the pause is holding, and it's worth asking them to set a stronger password.`,
        });
      }
    } catch (err) {
      console.error("login alert failed:", err);
    }
  };
  after(run);
}
