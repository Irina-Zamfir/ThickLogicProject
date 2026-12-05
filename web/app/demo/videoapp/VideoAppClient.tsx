"use client";
// VideoApp: a pretend outside app that only works through the ThickLogic gateway.
// What you can do depends on the risk level the gateway reports:
//   low     -> watch everything, comment, upload
//   medium  -> watch up to 3 videos, read comments only, no uploads
//   high / under review -> can't watch
//   not human (pending, removed) -> can't watch
import { use, useCallback, useEffect, useState } from "react";
import styles from "./videoapp.module.css";

export type SearchParams = { [key: string]: string | string[] | undefined };

type Profile = {
  sub: string; human: boolean; status: "member" | "under_review" | "pending" | "removed";
  risk: number; risk_band: "low" | "medium" | "high"; name?: string; checked_at: string;
};
type Session = { signedIn: boolean; profile?: Profile; reason?: string; error?: string };
type Level = "full" | "limited" | "blocked";
type Policy = {
  level: Level; canWatch: boolean; watchLimit: number | null; canComment: boolean; canUpload: boolean;
  title: string; detail: string;
};

const VIDEOS = [
  { id: 1, title: "Grandma's plum dumplings, start to finish", mins: "12:04", hue: 18 },
  { id: 2, title: "Fixing an old bike with my dad", mins: "08:31", hue: 200 },
  { id: 3, title: "Dorm room tour, year one", mins: "05:47", hue: 280 },
  { id: 4, title: "Village fair: the brass band", mins: "15:20", hue: 45 },
  { id: 5, title: "Learning the family recipe for cozonac", mins: "21:09", hue: 340 },
  { id: 6, title: "Night walk through the old town", mins: "09:55", hue: 160 },
];

const BAND_WORD = { low: "Low risk", medium: "Medium risk", high: "High risk" } as const;

/** VideoApp's own rules. The gateway only says who you are; each app decides what that allows. */
function policyFor(p: Profile): Policy {
  const none = { canWatch: false, watchLimit: 0, canComment: false, canUpload: false };
  if (!p.human && p.status === "removed") {
    return { level: "blocked", ...none, title: "This account was removed from ThickLogic",
      detail: "It couldn't be re-verified as a real person, so VideoApp can't let it in." };
  }
  // Checked before !p.human: accounts under review are not human until re-verified.
  if (p.status === "under_review") {
    return { level: "blocked", ...none, title: "Your account is being re-verified",
      detail: "ThickLogic noticed unusual connections. You can watch again as soon as you're cleared." };
  }
  if (!p.human) {
    return { level: "blocked", ...none, title: "Finish verifying on ThickLogic first",
      detail: "VideoApp is for verified humans only. Get the vouches you need, then come back." };
  }
  if (p.risk_band === "high") {
    return { level: "blocked", ...none, title: "Your trust is too low to watch right now",
      detail: "Your trust grows as more people vouch for you and as you take part in apps without abuse." };
  }
  if (p.risk_band === "medium") {
    return { level: "limited", canWatch: true, watchLimit: 3, canComment: false, canUpload: false,
      title: "Limited mode", detail: "Up to 3 videos, comments are read-only and uploads are off until your trust grows." };
  }
  return { level: "full", canWatch: true, watchLimit: null, canComment: true, canUpload: true,
    title: "Full access", detail: "Watch, comment and upload as much as you like." };
}

const thumbStyle = (hue: number) => ({
  background: `linear-gradient(135deg, hsl(${hue} 55% 45%), hsl(${(hue + 40) % 360} 60% 28%))`,
});

export default function VideoAppClient({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = use(searchParams);
  const [error] = useState<string | null>(() => (typeof sp.error === "string" ? sp.error : null));
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState<number | null>(null);
  const [progress, setProgress] = useState(0);
  const [watched, setWatched] = useState<number[]>([]);
  const [comments, setComments] = useState<string[]>(["The brass band at 4:10 is exactly how I remember it.", "Same burnt edges my grandma made!"]);
  const [draft, setDraft] = useState("");
  const [showRaw, setShowRaw] = useState(false);
  const [lastReport, setLastReport] = useState<string | null>(null);

  /** Tell ThickLogic what happened here, then show the fresh verdict. */
  const report = useCallback(async (event: string, label: string, recheck = true) => {
    const res = await fetch("/demo/videoapp/api/activity", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event }),
    }).then((r) => r.json()).catch(() => null);
    if (res?.delta !== undefined) {
      setLastReport(res.accepted ? `${label}: reported to ThickLogic (${res.delta > 0 ? "+" : ""}${res.delta} trust)` : `${label}: ${res.note}`);
    }
    if (recheck) {
      const s: Session = await fetch("/demo/videoapp/api/session", { cache: "no-store" }).then((r) => r.json());
      setSession(s);
    }
  }, []);

  const refresh = useCallback(async () => {
    setLastReport(null);
    setLoading(true);
    try {
      const s: Session = await fetch("/demo/videoapp/api/session", { cache: "no-store" }).then((r) => r.json());
      setSession(s);
    } catch {
      setSession({ signedIn: false, reason: "Couldn't reach VideoApp's server." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (error) history.replaceState(null, "", location.pathname); // keep the message, clean the URL
    fetch("/demo/videoapp/api/session", { cache: "no-store" })
      .then((r) => r.json())
      .then((s: Session) => {
        setSession(s);
        // opening VideoApp counts as being active today (ThickLogic caps it at once a day)
        if (s.signedIn && s.profile?.human) report("active_day", "Active today", false);
      })
      .catch(() => setSession({ signedIn: false, reason: "Couldn't reach VideoApp's server." }));
  }, [error, report]);

  // fake playback
  useEffect(() => {
    if (playing === null) return;
    const t = setInterval(() => setProgress((x) => (x >= 100 ? 100 : x + 2)), 150);
    return () => clearInterval(t);
  }, [playing]);

  const profile = session?.profile;
  const policy = profile ? policyFor(profile) : null;
  const limitReached = !!policy?.watchLimit && watched.length >= policy.watchLimit;

  function play(id: number) {
    if (!policy?.canWatch) return;
    if (!watched.includes(id)) {
      if (limitReached) return;
      setWatched((w) => [...w, id]);
    }
    setPlaying(id);
    setProgress(0);
  }

  async function signOut() {
    await fetch("/demo/videoapp/api/logout", { method: "POST" });
    setPlaying(null);
    setWatched([]);
    refresh();
  }

  const current = VIDEOS.find((v) => v.id === playing) ?? null;

  return (
    <div className={styles.app}>
      <header className={styles.header}>
        <span className={styles.logo}><span className={styles.logoMark}>▶</span> VideoApp</span>
        <span className={styles.muted}>for humans only</span>
        <span className={styles.spacer} />
        {profile && policy && (
          <>
            <span className={styles.chip}>
              <strong>{profile.name ?? "Anonymous human"}</strong>
              <span className={styles.muted}>
                {profile.status === "under_review" ? `Under review · ${profile.risk}`
                  : !profile.human ? "Not verified"
                  : `${BAND_WORD[profile.risk_band]} · ${profile.risk}`}
              </span>
            </span>
            <button className={styles.btn} onClick={refresh} disabled={loading}>{loading ? "Checking…" : "Re-check with ThickLogic"}</button>
            <button className={styles.btn} disabled={!policy.canUpload} title={policy.canUpload ? "" : "Uploads need low risk"}>Upload</button>
            <button className={styles.btn} onClick={signOut}>Sign out</button>
          </>
        )}
      </header>

      <main className={styles.main}>
        {error && <div className={styles.error}>{error}</div>}
        {session?.error && <div className={styles.error}>{session.error}</div>}

        {session && !session.signedIn && (
          <section className={styles.hero}>
            <h1>Videos made by people, watched by people</h1>
            <p className={styles.muted} style={{ maxWidth: 520, margin: 0 }}>
              VideoApp has no bots and no fake accounts. We don&apos;t ask for your ID or your face: ThickLogic tells us
              you&apos;re a real person because real people vouched for you.
            </p>
            {session.reason && <p className={styles.muted} style={{ margin: 0 }}>{session.reason}</p>}
            <a className={`${styles.btn} ${styles.btnPrimary}`} href="/demo/videoapp/login">✓ Sign in with ThickLogic</a>
          </section>
        )}

        {!session && <p className={styles.muted}>Loading…</p>}

        {profile && policy && (
          <>
            <div className={`${styles.banner} ${styles[policy.level]}`} role="status">
              <span className={styles.bannerIcon} aria-hidden>{policy.level === "full" ? "✓" : policy.level === "limited" ? "◐" : "⛔"}</span>
              <div>
                <div className={styles.bannerTitle}>{policy.title}</div>
                <div className={styles.muted}>{policy.detail}</div>
              </div>
            </div>

            <div className={styles.layout}>
              <div style={{ display: "grid", gap: 20 }}>
                <div className={styles.player} style={thumbStyle(current?.hue ?? 230)}>
                  {current ? (
                    <>
                      <span className={styles.playerTitle}>{current.title}</span>
                      <div className={styles.progress}><div className={styles.progressBar} style={{ width: `${progress}%` }} /></div>
                    </>
                  ) : (
                    <div className={styles.playerOverlay}>
                      {policy.canWatch
                        ? limitReached ? <span>You&apos;ve watched your 3 videos. Your limit lifts as your trust grows.</span>
                          : <span>Pick a video below</span>
                        : <span>⛔ {policy.title}</span>}
                    </div>
                  )}
                </div>

                <div className={styles.grid}>
                  {VIDEOS.map((v) => {
                    const locked = !policy.canWatch || (limitReached && !watched.includes(v.id));
                    return (
                      <button key={v.id} className={styles.card} disabled={locked} onClick={() => play(v.id)}>
                        <div className={`${styles.thumb} ${locked ? styles.thumbLocked : ""}`} style={thumbStyle(v.hue)}>
                          {locked && <span className={styles.lock} aria-label="Locked">🔒</span>}
                          <span className={styles.duration}>{v.mins}</span>
                        </div>
                        <span>{v.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <aside className={styles.side}>
                <section className={styles.panel}>
                  <h2>What you can do</h2>
                  <ul className={styles.rules}>
                    <li>{policy.canWatch ? "✓" : "✕"} Watch videos{policy.watchLimit ? ` (${watched.length} of ${policy.watchLimit} used)` : ""}</li>
                    <li>{policy.canComment ? "✓" : "✕"} Write comments</li>
                    <li>{policy.canUpload ? "✓" : "✕"} Upload videos</li>
                  </ul>
                </section>

                <section className={styles.panel}>
                  <h2>Comments</h2>
                  {policy.level !== "blocked" && comments.map((c, i) => <div key={i} className={styles.comment}>{c}</div>)}
                  {policy.canComment ? (
                    <form onSubmit={(e) => {
                      e.preventDefault();
                      if (!draft.trim()) return;
                      setComments((c) => [...c, draft.trim()]);
                      setDraft("");
                      report("positive_contribution", "Posted a comment");
                    }}
                      style={{ display: "grid", gap: 6 }}>
                      <textarea className={styles.textarea} placeholder="Say something human…" value={draft} onChange={(e) => setDraft(e.target.value)} />
                      <button className={`${styles.btn} ${styles.btnPrimary}`} type="submit">Post</button>
                    </form>
                  ) : (
                    <span className={styles.muted}>{policy.level === "blocked" ? "Comments are hidden." : "Read-only in limited mode."}</span>
                  )}
                </section>

                {profile.human && (
                  <section className={styles.panel}>
                    <h2>Moderator tools (demo)</h2>
                    <span className={styles.muted}>VideoApp reports what you do back to ThickLogic. Good activity raises your trust, abuse lowers it everywhere.</span>
                    <button className={styles.btn} onClick={() => report("abuse_report_upheld", "Report upheld")}>A report against this user was upheld</button>
                    <button className={styles.btn} onClick={() => report("spam_detected", "Spam detected")}>This user posted spam</button>
                    {lastReport && <span className={styles.muted}>{lastReport}</span>}
                  </section>
                )}

                <section className={styles.panel}>
                  <h2>What ThickLogic told VideoApp</h2>
                  <span className={styles.muted}>This is everything we know about you. No vouchers, no relationships, no answers.</span>
                  <button className={styles.btn} onClick={() => setShowRaw((s) => !s)}>{showRaw ? "Hide" : "Show"} the response</button>
                  {showRaw && <pre className={styles.code}>{JSON.stringify(profile, null, 2)}</pre>}
                </section>
              </aside>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
