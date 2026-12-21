import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { MAX_PER_IP, clientIp, ipKey, isThrottled, pauseMessage, recordFailure } from "@/lib/throttle";
import { readUndoToken } from "@/lib/account-links";

/**
 * Put an account's old email back, from the link sent to that old address.
 * Everything that might be in the wrong hands goes with it: every session
 * ends and any reset link already sent stops working.
 */
export async function POST(req: Request) {
  const addressKey = ipKey(clientIp(req.headers));
  const paused = await isThrottled([addressKey]);
  if (paused) return NextResponse.json({ error: pauseMessage(paused) }, { status: 429 });

  const body = await req.json().catch(() => null);
  const undo = readUndoToken(process.env.NEXTAUTH_SECRET ?? "", body?.token);
  const user = undo ? await prisma.user.findUnique({ where: { id: undo.userId }, select: { id: true, email: true } }) : null;
  if (!undo || !user) {
    await recordFailure([{ key: addressKey, max: MAX_PER_IP }]);
    return NextResponse.json({ error: "That link has expired or isn't complete." }, { status: 400 });
  }
  if (user.email === undo.oldEmail) return NextResponse.json({ ok: true, email: undo.oldEmail });
  try {
    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { email: undo.oldEmail, sessionVersion: { increment: 1 } } }),
      prisma.passwordReset.deleteMany({ where: { userId: user.id, usedAt: null } }),
    ]);
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") {
      return NextResponse.json({ error: "Another account uses that email now. Ask the site's admin for help." }, { status: 409 });
    }
    throw e;
  }
  return NextResponse.json({ ok: true, email: undo.oldEmail });
}
