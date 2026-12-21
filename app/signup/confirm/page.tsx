"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

/** A button rather than acting on load: mail scanners open links, and an opened link must not do anything. */
function Confirm() {
  const token = useSearchParams().get("token") ?? "";
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function go() {
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/signup/confirm", {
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
        <p className="authNote">Your account is ready. <Link href="/login">Sign in</Link> with the password you chose.</p>
      ) : !token ? (
        <p className="authNote">This page needs the link from your email. <Link href="/signup">Sign up again</Link> to get one.</p>
      ) : (
        <button type="button" className="btn primary" disabled={loading} onClick={go}>
          {loading ? "Creating…" : "Create my account"}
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
        <p>One tap and your account is ready.</p>
      </div>
      <Suspense>
        <Confirm />
      </Suspense>
      <div className="authFoot">
        <Link href="/login">Back to sign in</Link>
      </div>
    </div>
  );
}
