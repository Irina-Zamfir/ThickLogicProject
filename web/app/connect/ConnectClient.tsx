"use client";
// /connect?app_id&redirect_uri&scope&state: the gateway's consent screen ("Sign in with ThickLogic").
// The app learns only what's listed here. Login is a demo picker until Irina's auth exists.
import { use, useEffect, useMemo, useState } from "react";
import styles from "./connect.module.css";

type AppInfo = { id: string; name: string; description: string };
type DemoAccount = { group: string; name: string; public_id: string; risk: number; risk_band: string; status: string };
export type SearchParams = { [key: string]: string | string[] | undefined };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function ConnectClient({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = use(searchParams);
  const q = useMemo(() => ({
    appId: one(sp.app_id), redirectUri: one(sp.redirect_uri), state: one(sp.state),
    wantsName: one(sp.scope).split(/[ ,]+/).includes("name"),
  }), [sp]);
  const [app, setApp] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<DemoAccount[]>([]);
  const [publicId, setPublicId] = useState("");
  const [shareName, setShareName] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/connect/app?app_id=${encodeURIComponent(q.appId)}&redirect_uri=${encodeURIComponent(q.redirectUri)}`)
      .then(async (r) => (r.ok ? setApp(await r.json()) : setError((await r.json()).error)))
      .catch(() => setError("Couldn't reach the gateway."));
    fetch("/api/connect/demo-accounts").then((r) => (r.ok ? r.json() : { accounts: [] })).then((d) => setAccounts(d.accounts ?? []));
  }, [q]);

  async function decide(allow: boolean) {
    if (!app) return;
    setBusy(true);
    setError(null);
    const res = await fetch(allow ? "/api/connect/approve" : "/api/connect/deny", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        appId: q.appId, redirectUri: q.redirectUri, state: q.state, publicId,
        scopes: q.wantsName && shareName ? "human name" : "human",
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Something went wrong.");
      setBusy(false);
      return;
    }
    location.assign(json.redirect);
  }

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brand}><span className={styles.mark}>✓</span> ThickLogic</div>

        {error && !app && (
          <>
            <h1 className={styles.h1}>This sign-in link isn&apos;t valid</h1>
            <p className={`${styles.error}`}>{error}</p>
            <p className={styles.muted}>For your safety we won&apos;t send you anywhere. Go back to the app and try again.</p>
          </>
        )}

        {app && (
          <>
            <div>
              <h1 className={styles.h1}>{app.name} wants to check that you&apos;re human</h1>
              <p className={styles.muted} style={{ margin: "6px 0 0" }}>{app.description}</p>
            </div>

            <div className={styles.section}>
              <span className={styles.label}>{app.name} will learn</span>
              <ul className={styles.list}>
                <li>Whether you&apos;re a verified human</li>
                <li>Your risk level (low, medium or high)</li>
                {q.wantsName && (
                  <li>
                    <label className={styles.check}>
                      <input type="checkbox" checked={shareName} onChange={(e) => setShareName(e.target.checked)} />
                      Your first name (optional)
                    </label>
                  </li>
                )}
              </ul>
              <span className={`${styles.muted} ${styles.small}`}>
                Never who vouched for you, your relationships or your answers. {app.name} gets an ID that only it uses.
              </span>
            </div>

            <div className={styles.section}>
              <span className={styles.label}>Demo login: who are you?</span>
              {accounts.length > 0 && (
                <div className={styles.accounts}>
                  {accounts.map((a) => (
                    <button
                      key={a.public_id}
                      type="button"
                      className={`${styles.account} ${publicId === a.public_id ? styles.active : ""}`}
                      onClick={() => setPublicId(a.public_id)}
                    >
                      <strong>{a.name}</strong>
                      <span className={`${styles.muted} ${styles.small}`}>{a.group} · {a.risk}</span>
                    </button>
                  ))}
                </div>
              )}
              <input className={styles.input} placeholder="Or type a public ID, e.g. ANA-1001" value={publicId}
                onChange={(e) => setPublicId(e.target.value)} />
            </div>

            {error && <p className={styles.error}>{error}</p>}

            <div className={styles.actions}>
              <button className={styles.secondary} disabled={busy} onClick={() => decide(false)}>Deny</button>
              <button className={styles.primary} disabled={busy || !publicId.trim()} onClick={() => decide(true)}>Allow</button>
            </div>
          </>
        )}

        {!app && !error && <p className={styles.muted}>Loading…</p>}
      </div>
    </main>
  );
}
