import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { bootstrapsAdmin } from "@/lib/admin";
import type { PendingSignup } from "@/lib/account-links";

/**
 * Make the account and, with a join code, its place on that LLC's team, all
 * together. The code is claimed only while still unused and unexpired, so
 * two people redeeming it at once can't both get in.
 */
export async function createAccount(p: PendingSignup): Promise<{ ok: true; joined: string | null } | { ok: false }> {
  const invite = p.code ? await prisma.invite.findUnique({ where: { token: p.code } }) : null;
  try {
    const joined = await prisma.$transaction(async (tx) => {
      // A fresh site's owner is its first admin. Only while there is none:
      // after that, admin comes from another admin, never from an address.
      const admins = await tx.user.count({ where: { isAdmin: true } });
      const user = await tx.user.create({
        data: { email: p.email, passwordHash: p.passwordHash, name: p.name || null, isAdmin: bootstrapsAdmin(p.email, admins) },
      });
      if (!invite) return null;
      const claim = await tx.invite.updateMany({
        where: { id: invite.id, acceptedAt: null, expiresAt: { gt: new Date() } },
        data: { acceptedAt: new Date() },
      });
      if (claim.count !== 1) return null;
      await tx.companyMember.create({ data: { companyId: invite.companyId, userId: user.id, role: invite.role } });
      return invite.companyId;
    });
    return { ok: true, joined };
  } catch (e) {
    // The email already has an account.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: false };
    throw e;
  }
}
