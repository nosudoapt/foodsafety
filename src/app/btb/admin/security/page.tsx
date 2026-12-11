"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Alert, AuthShell, Field } from "@/components/auth/AuthShell";
import "@/app/auth.css";

type Status = { required: boolean; enabled: boolean; setup: boolean };

export default function AdminSecurityPage() {
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  const [qr, setQr] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/mfa", { cache: "no-store" }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Sign in to continue.");
      if (cancelled) return;
      setStatus(data);
      if (!data.enabled) {
        const enrollment = await fetch("/api/auth/mfa", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "begin" }) });
        const setup = await enrollment.json();
        if (!enrollment.ok) throw new Error(setup.error || "Setup could not start.");
        const image = await QRCode.toDataURL(setup.uri, { width: 220, margin: 2, errorCorrectionLevel: "M" });
        if (!cancelled) { setSecret(setup.secret); setQr(image); }
      }
    }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Setup could not load."); });
    return () => { cancelled = true; };
  }, []);

  async function confirm(event: React.FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth/mfa", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "confirm", code }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "That code could not be verified.");
      setCodes(result.recoveryCodes);
      setStatus({ required: true, enabled: true, setup: false });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That code could not be verified."); }
    finally { setBusy(false); }
  }

  return <AuthShell title="Protect your workspace." description="Authenticator sign-in and recovery codes keep administrator access under your control." points={["A code is required for each administrator sign-in", "Ten single-use recovery codes", "Your secret stays encrypted on the server"]}>
    <p className="ax__eyebrow"><ShieldCheck size={14} aria-hidden="true" /> Administrator security</p>
    <h1 className="ax__title">Two-step verification</h1>
    <p className="ax__sub">Scan the QR code with an authenticator app, then enter its current six-digit code.</p>
    <div className="ax__form">
      {error && <Alert kind="error">{error} <Link href="/auth/sign-in">Return to sign in</Link></Alert>}
      {!status && !error && <p role="status">Loading security setup…</p>}
      {status?.enabled && !codes.length && <Alert kind="ok">Two-step verification is on for this account. Recovery codes are shown only once when it is first enabled.</Alert>}
      {qr && !codes.length && <>
        {/* The QR is generated locally from the provisioning URI; it is not sent to a QR service. */}
        <img src={qr} width="220" height="220" alt="Authenticator app setup QR code" />
        <details><summary>Can’t scan the code?</summary><p>Enter this setup key manually: <code>{secret}</code></p></details>
        <form className="ax__form" onSubmit={confirm}>
          <Field label="6-digit test code">{props => <input {...props} className="input" value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} autoComplete="one-time-code" inputMode="numeric" />}</Field>
          <button className="btn btn--primary" type="submit" disabled={busy || code.length !== 6}>{busy ? "Verifying…" : "Verify and enable"}</button>
        </form>
      </>}
      {codes.length > 0 && <>
        <Alert kind="ok">Two-step verification is enabled. Save these recovery codes now; each code works once.</Alert>
        <ol aria-label="Recovery codes">{codes.map(value => <li key={value}><code>{value}</code></li>)}</ol>
        <button className="btn btn--primary" onClick={() => router.replace("/auth/sign-in")}>I saved my codes — sign in</button>
      </>}
      {status?.enabled && !codes.length && <Link className="link" href="/btb/admin">Return to console</Link>}
      <Link className="link" href="/auth/sign-in"><ArrowLeft size={14} aria-hidden="true" /> Back to sign in</Link>
    </div>
  </AuthShell>;
}
