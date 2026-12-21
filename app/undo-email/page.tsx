"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

/** A button rather than acting on load: mail scanners open links, and an opened link must not do anything. */
function Undo() {
  const token = useSearchParams().get("token") ?? "";
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function go() {
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/undo-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data?.error || "Something went wrong. Please try again.");
      else setDone(true);
    } catch {
      setError("Couldn't reach the site. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="authCard">
      {error && <div className="authError">{error}</div>}
      {done ? (
        <p className="authNote">Your old email is back and the account is signed out everywhere. <Link href="/forgot">Set a new password</Link> now, in case someone else has the old one.</p>
      ) : !token ? (
        <p className="authNote">This page needs the link from your email.</p>
      ) : (
        <button type="button" className="btn primary" disabled={loading} onClick={go}>
          {loading ? "Undoing…" : "Undo the email change"}
        </button>
      )}
    </div>
  );
}

export default function Page() {
  return (
    <div className="authPage">
      <div className="authBrand">
        <span className="authMark" aria-hidden="true">
          R
        </span>
        <h1>Rent Roll</h1>
        <p>Put your old email address back.</p>
      </div>
      <Suspense>
        <Undo />
      </Suspense>
      <div className="authFoot">
        <Link href="/login">Back to sign in</Link>
      </div>
    </div>
  );
}
