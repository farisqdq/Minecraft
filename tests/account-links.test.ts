import test from "node:test";
import assert from "node:assert/strict";
import { CONFIRM_TTL_MS, UNDO_TTL_MS, makeSignupToken, makeUndoToken, readSignupToken, readUndoToken } from "../lib/account-links.ts";

const KEY = "k".repeat(40);
const pending = { email: "a@b.co", name: "A", passwordHash: "$2a$12$x", code: "" };
const undo = { userId: "u1", oldEmail: "old@b.co" };

test("a link opens with its own contents until it expires", () => {
  assert.deepEqual(readSignupToken(KEY, makeSignupToken(KEY, pending, 0), CONFIRM_TTL_MS - 1), pending);
  assert.equal(readSignupToken(KEY, makeSignupToken(KEY, pending, 0), CONFIRM_TTL_MS), null);
  assert.deepEqual(readUndoToken(KEY, makeUndoToken(KEY, undo, 0), UNDO_TTL_MS - 1), undo);
  assert.equal(readUndoToken(KEY, makeUndoToken(KEY, undo, 0), UNDO_TTL_MS), null);
});

test("one kind of link can't be used as the other, and neither can be edited", () => {
  assert.equal(readUndoToken(KEY, makeSignupToken(KEY, pending)), null);
  assert.equal(readSignupToken(KEY, makeUndoToken(KEY, undo)), null);
  const t = makeUndoToken(KEY, undo);
  assert.equal(readUndoToken(KEY, t.slice(0, -2) + (t.endsWith("AA") ? "BB" : "AA")), null);
  assert.equal(readUndoToken("z".repeat(40), t), null);
  for (const junk of [undefined, null, 5, "", "v1.a.b.c"]) assert.equal(readUndoToken(KEY, junk), null);
});
