"use client";

import { Suspense, useState, type FormEvent } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { safeCallbackUrl } from "@/lib/safe-redirect";

function SignupForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Only ever a path on this site — see lib/safe-redirect.ts.
  const callbackUrl = safeCallbackUrl(searchParams.get("callbackUrl"));
  const inviteToken = searchParams.get("invite") || "";
  const invitedEmail = searchParams.get("email") || "";

  const [name, setName] = useState("");
  const [email, setEmail] = useState(invitedEmail);
  const [password, setPassword] = useState("");
  // An invite link carries the code; it fills the box rather than hiding it.
  const [code, setCode] = useState(inviteToken);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    const res = await fetch("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password, code }),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      setLoading(false);
      setError(data?.error || "Something went wrong. Please try again.");
      return;
    }

    if (data?.checkEmail) {
      setLoading(false);
      setCheckEmail(true);
      return;
    }

    const result = await signIn("credentials", { email, password, redirect: false });
    setLoading(false);
    if (result?.error) {
      router.push(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
      return;
    }
    router.push(callbackUrl);
    router.refresh();
  }

  return (
    <div className="authPage">
      <div className="authBrand">
        <span className="authMark" aria-hidden="true">
          R
        </span>
        <h1>Rent Roll</h1>
        <p>
          {inviteToken
            ? "Create an account to join the LLC that invited you."
            : "Create an account, set up your LLC, and start tracking your properties."}
        </p>
      </div>
      {checkEmail ? (
        <div className="authCard">
          <p className="authNote">
            Check <strong>{email}</strong>. We sent a link to finish setting up; it lasts a day. Look in spam if it
            isn&apos;t there in a minute or two.
          </p>
        </div>
      ) : (
      <form className="authCard" onSubmit={onSubmit}>
        {error && <div className="authError">{error}</div>}
        <div className="field">
          <label htmlFor="name">Name (optional)</label>
          <input
            id="name"
            type="text"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="code">Join code (optional)</label>
          <input
            id="code"
            type="text"
            autoComplete="off"
            placeholder="e.g. K7P2-M9X4"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <span className="fieldHint">
            Only if an LLC&apos;s owner invited you onto their team. Setting up your own LLC? Leave it blank.
          </span>
        </div>
        <button type="submit" className="btn primary" disabled={loading}>
          {loading ? "Creating account…" : "Create account"}
        </button>
      </form>
      )}
      <div className="authFoot">
        Already have an account?{" "}
        <Link href={`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`}>Sign in</Link>
      </div>
    </div>
  );
}

export default function SignupPage() {
  return (
    <Suspense>
      <SignupForm />
    </Suspense>
  );
}
