import { openWith, sealWith } from "./sealed.ts";

/**
 * Two links that carry their own contents, encrypted, so neither needs a
 * table: confirming a new account's email address, and undoing an email
 * change from the old address. Each names its purpose, so one can never be
 * used as the other, and each expires.
 */

export const CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;
export const UNDO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type PendingSignup = { email: string; name: string; passwordHash: string; code: string };
export type EmailUndo = { userId: string; oldEmail: string };

function make(secret: string, purpose: string, data: object, ttl: number, now: number) {
  return sealWith(secret, JSON.stringify({ purpose, exp: now + ttl, data }));
}

function read<T>(secret: string, purpose: string, token: unknown, now: number): T | null {
  if (typeof token !== "string" || !secret || token.length > 4000) return null;
  const text = openWith(secret, token);
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v?.purpose === purpose && typeof v.exp === "number" && v.exp > now ? (v.data as T) : null;
  } catch {
    return null;
  }
}

export const makeSignupToken = (secret: string, d: PendingSignup, now = Date.now()) =>
  make(secret, "signup", d, CONFIRM_TTL_MS, now);
export const readSignupToken = (secret: string, token: unknown, now = Date.now()) =>
  read<PendingSignup>(secret, "signup", token, now);
export const makeUndoToken = (secret: string, d: EmailUndo, now = Date.now()) =>
  make(secret, "undo-email", d, UNDO_TTL_MS, now);
export const readUndoToken = (secret: string, token: unknown, now = Date.now()) =>
  read<EmailUndo>(secret, "undo-email", token, now);

export function confirmSignupEmail(link: string) {
  return {
    subject: "Confirm your Rent Roll account",
    text: [
      "Someone, hopefully you, asked to create a Rent Roll account with this email.",
      "",
      "Finish setting it up here (the link lasts a day):",
      link,
      "",
      "If it wasn't you, ignore this. No account is made until the link is used.",
    ].join("\n"),
  };
}

export function alreadyHaveAccountEmail(origin: string) {
  return {
    subject: "You already have a Rent Roll account",
    text: [
      "Someone, hopefully you, tried to create a Rent Roll account with this email. There already is one, so nothing was changed.",
      "",
      `Sign in: ${origin}/login`,
      `Forgot the password: ${origin}/forgot`,
    ].join("\n"),
  };
}

export function emailChangedEmail(newEmail: string, link: string) {
  return {
    subject: "Your Rent Roll email address was changed",
    text: [
      `The sign-in email on your Rent Roll account was changed to ${newEmail}.`,
      "",
      "If you didn't want that, undo it here (works for 7 days):",
      link,
      "",
      "Undoing puts this address back and signs the account out everywhere. If the change was expected, ignore this.",
    ].join("\n"),
  };
}
