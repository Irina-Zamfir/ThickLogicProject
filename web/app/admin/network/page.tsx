"use client";
// /admin/network: see the trust network, everyone's risk, and drive the defense step by step.
// Dev/admin tool: every call carries the admin token, which stays in this browser's localStorage.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Graph, { VouchIcon } from "./Graph";
import { growthOrder } from "./growth";
import { findClusters, type Cluster, type Signals } from "./clusters";
import { MarkerIcon } from "./Marker";
import { TrustRiskBar } from "./TrustRiskBar";
import styles from "./network.module.css";
import {
  BAND_LABEL, RELATION_LABEL, STATUS_LABEL, layout,
  type NetFlag, type NetUser, type Network, type Point,
} from "./model";

const TOKEN_KEY = "thicklogic.adminToken";
const THEME_KEY = "thicklogic.networkTheme";
const DB_KEY = "thicklogic.networkDb";
/** Test networks: the live demo in Supabase, or the generated large one (read-only, no names). */
type Db = "demo" | "large";
const DB_LABEL: Record<Db, string> = { demo: "Demo (Supabase, ~150)", large: "Large (generated, 3000)" };
type Step = { title: string; detail?: string; done: boolean };

export default function NetworkPage() {
  const [token, setToken] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [data, setData] = useState<Network | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [lastSteps, setLastSteps] = useState<{ label: string; stamp: string; steps: Step[] } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [search, setSearch] = useState("");
  const positions = useRef(new Map<string, Point>());
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [growth, setGrowth] = useState<Growth | null>(null);
  const [showClusters, setShowClusters] = useState(false);
  const [selectedCluster, setSelectedCluster] = useState<string | null>(null);
  const [db, setDb] = useState<Db>("demo");
  const dbRef = useRef<Db>("demo");
  const switchDb = (next: Db) => {
    if (next === db) return;
    localStorage.setItem(DB_KEY, next);
    dbRef.current = next;
    positions.current.clear();
    setData(null);
    setSelectedId(null);
    setSelectedCluster(null);
    setGrowth(null);
    setLastSteps(null);
    setSearch("");
    setDb(next);
  };
  // theme: follows the system until the toolbar toggle is used, then remembered in this browser
  const [themeChoice, setThemeChoice] = useState<"light" | "dark" | null>(null);
  const [systemDark, setSystemDark] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") setThemeChoice(saved);
    const mq = matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const theme = themeChoice ?? (systemDark ? "dark" : "light");
  const setTheme = (t: "light" | "dark") => {
    localStorage.setItem(THEME_KEY, t);
    setThemeChoice(t);
  };
  const growthPlaying = growth?.playing ?? false;
  const growthSize = growth?.order.length ?? 0;

  // growth animation: ~14 s for the whole network; one account per tick, or a batch when it's large
  useEffect(() => {
    if (!growthPlaying) return;
    // large networks: ~120 bigger batches, since every tick re-renders thousands of nodes
    const large = growthSize > 1000;
    const tick = large ? 110 : Math.max(45, Math.min(160, 14000 / Math.max(1, growthSize)));
    const step = large ? Math.ceil(growthSize / 120) : 1;
    const t = setInterval(() => setGrowth((g) => {
      if (!g || !g.playing) return g;
      const count = Math.min(g.order.length, g.count + step);
      return { ...g, count, playing: count < g.order.length };
    }), tick);
    return () => clearInterval(t);
  }, [growthPlaying, growthSize]);

  useEffect(() => {
    // /admin/network#token=... signs in once; the fragment never reaches the server and is removed here
    const fromHash = new URLSearchParams(location.hash.slice(1)).get("token");
    if (fromHash) {
      localStorage.setItem(TOKEN_KEY, fromHash);
      history.replaceState(null, "", location.pathname + location.search);
    }
    const saved = localStorage.getItem(TOKEN_KEY) ?? "";
    setToken(saved);
    setTokenInput(saved);
    const savedDb = localStorage.getItem(DB_KEY);
    if (savedDb === "large") {
      dbRef.current = "large";
      setDb("large");
    }
  }, []);

  const call = useCallback(async (method: "GET" | "POST", url: string, body?: unknown) => {
    const res = await fetch(url, {
      method,
      headers: { "x-admin-token": token, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error ?? `${res.status} ${res.statusText}`);
    return json;
  }, [token]);

  const load = useCallback(async (relayout = false) => {
    if (!token) return;
    try {
      const net: Network = await call("GET", db === "large" ? "/api/admin/network?db=large" : "/api/admin/network");
      if (dbRef.current !== db) return; // switched networks while this was loading
      if (relayout) positions.current.clear();
      const before = positions.current.size;
      // the large network comes laid out by the server; the demo is laid out here
      for (const u of net.users) if (u.x !== undefined && u.y !== undefined && !positions.current.has(u.id)) positions.current.set(u.id, { x: u.x, y: u.y });
      layout(net.users, net.edges, positions.current);
      if (relayout || before === 0) setLayoutVersion((v) => v + 1);
      setData(net);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [call, token, db]);

  useEffect(() => { load(); }, [load]);

  const act = useCallback(async (label: string, method: "POST", url: string, body?: unknown) => {
    setBusy(label);
    const stamp = new Date().toLocaleTimeString("en-GB");
    try {
      const res = await call(method, url, body);
      const detail = res.log ?? (res.removed ? `removed ${res.removed.length}, flag ${res.status}` : res.status ?? "ok");
      setLog((l) => [`${stamp}  ${label}\n${String(detail).trim()}`, ...l].slice(0, 30));
      if (Array.isArray(res.steps)) setLastSteps({ label, stamp, steps: res.steps });
      await load();
    } catch (e) {
      setLog((l) => [`${stamp}  ${label} FAILED: ${e instanceof Error ? e.message : e}`, ...l]);
    } finally {
      setBusy(null);
    }
  }, [call, load]);

  const users = useMemo(
    () => (data?.users ?? []).filter((u) => showRemoved || u.status !== "removed"),
    [data, showRemoved],
  );
  const byId = useMemo(() => new Map((data?.users ?? []).map((u) => [u.id, u])), [data]);
  // "Everyone by risk": capped so 3000 rows don't slow the panel
  const matching = useMemo(() => users
    .filter((u) => !search || `${u.name} ${u.public_id}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => b.risk - a.risk || a.trust - b.trust), [users, search]);
  const tableRows = matching.slice(0, 200);
  const clusterInfo = useMemo(
    () => (showClusters && data ? findClusters(data.users, data.edges, data.flags) : null),
    [showClusters, data],
  );
  const overlayClusters = useMemo(
    () => clusterInfo?.clusters.map((c) => ({
      id: c.id, label: c.label, members: c.members, state: c.state,
      lean: c.lean, leanText: c.leanText, density: c.signals.density,
      facts: c.hints.map((h) => ({ label: h.label, value: h.value, baseline: h.baseline, lean: h.lean })),
    })) ?? null,
    [clusterInfo],
  );
  const activeCluster = clusterInfo?.clusters.find((c) => c.id === selectedCluster) ?? null;
  // Clusters on = cluster view: no person info. Picking a person from the side panel leaves it.
  const pickUser = (id: string | null) => {
    if (id && showClusters) { setShowClusters(false); setSelectedCluster(null); }
    setSelectedId(id);
  };
  const selected = selectedId ? byId.get(selectedId) ?? null : null;
  const reveal = useMemo(() => growth && {
    shown: new Set(growth.order.slice(0, growth.count)),
    newest: growth.count > 0 && growth.count < growth.order.length ? growth.order[growth.count - 1] : null,
  }, [growth]);

  if (!token) {
    return (
      <div className={styles.root} data-theme={theme} style={{ display: "grid", placeItems: "center", gridTemplateColumns: "1fr" }}>
        <form
          className={styles.card}
          style={{ display: "grid", gap: 8, width: 360 }}
          onSubmit={(e) => {
            e.preventDefault();
            localStorage.setItem(TOKEN_KEY, tokenInput.trim());
            setToken(tokenInput.trim());
          }}
        >
          <strong>Network admin</strong>
          <span className={styles.muted}>Paste ADMIN_TOKEN from web/.env.local. It stays in this browser only.</span>
          <input className={styles.input} type="password" value={tokenInput} onChange={(e) => setTokenInput(e.target.value)} autoFocus />
          <button className={`${styles.button} ${styles.primary}`} type="submit">Open</button>
        </form>
      </div>
    );
  }

  const readonly = db === "large";
  const live = (data?.users ?? []).filter((u) => u.status !== "removed");
  const count = (f: (u: NetUser) => boolean) => live.filter(f).length;
  const activeFlags = (data?.flags ?? []).filter((f) => f.status === "open" || f.status === "reverifying");
  const pastFlags = (data?.flags ?? []).filter((f) => f.status === "confirmed_fake" || f.status === "cleared").slice(0, 5);

  return (
    <div className={styles.root} data-theme={theme}>
      <div className={styles.toolbar}>
        <span className={styles.title}>Trust network</span>
        <label className={styles.check}>
          Test network{" "}
          <select className={styles.input} value={db} disabled={!!busy} onChange={(e) => switchDb(e.target.value as Db)}>
            {(Object.keys(DB_LABEL) as Db[]).map((k) => <option key={k} value={k}>{DB_LABEL[k]}</option>)}
          </select>
        </label>
        {readonly ? (
          <button className={styles.button} disabled={!!busy} onClick={() => act("Rebuild large network", "POST", "/api/admin/network/large")}>
            Rebuild
          </button>
        ) : (
          <>
            <button className={styles.button} disabled={!!busy} onClick={() => act("Reset demo network", "POST", "/api/admin/demo/reset")}>
              Reset demo
            </button>
            <button className={`${styles.button} ${styles.primary}`} disabled={!!busy} onClick={() => act("Run trust (SybilRank)", "POST", "/api/admin/trust/run")}>
              Run trust
            </button>
          </>
        )}
        <button className={styles.button} disabled={!!busy} onClick={() => load()}>Refresh</button>
        <button className={styles.button} disabled={!!busy} onClick={() => load(true)}>Re-layout</button>
        <button
          className={styles.button}
          disabled={!data}
          onClick={() => {
            if (!data) return;
            setSelectedId(null);
            setGrowth({ order: growthOrder(users, data.edges), count: 0, playing: true });
          }}
        >
          Play growth
        </button>
        <label className={styles.check}>
          <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} /> Show removed
        </label>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={showClusters}
            onChange={(e) => { setShowClusters(e.target.checked); setSelectedCluster(null); setSelectedId(null); }}
          /> Clusters
        </label>
        <span className={styles.spacer} />
        {busy && <span className={styles.muted}>{busy}…</span>}
        <label className={styles.check}>
          <input
            type="checkbox"
            role="switch"
            aria-checked={theme === "light"}
            checked={theme === "light"}
            onChange={(e) => setTheme(e.target.checked ? "light" : "dark")}
          />
          {" "}Light mode
        </label>
        <button className={styles.button} onClick={() => { localStorage.removeItem(TOKEN_KEY); setToken(""); }}>Sign out</button>
      </div>

      {data ? (
        <Graph
          users={users}
          edges={data.edges}
          positions={positions.current}
          layoutVersion={layoutVersion}
          selectedId={selectedId}
          onSelect={setSelectedId}
          clusters={overlayClusters}
          selectedCluster={selectedCluster}
          onSelectCluster={setSelectedCluster}
          reveal={reveal}
          overlay={growth && reveal && (
            <GrowthPlayer
              growth={growth}
              newest={reveal.newest ? byId.get(reveal.newest) ?? null : null}
              vouchedBy={reveal.newest
                ? data.edges.filter((e) => e.target === reveal.newest && reveal.shown.has(e.source)).map((e) => byId.get(e.source)?.name ?? "?")
                : []}
              vouches={data.edges.filter((e) => reveal.shown.has(e.source) && reveal.shown.has(e.target)).length}
              onChange={setGrowth}
            />
          )}
        />
      ) : (
        <div className={styles.canvas}>
          <div className={styles.empty}>
            {error ?? (db === "large" ? "Loading the large network… the first time it's built and laid out (a few seconds)." : "Loading the network…")}
          </div>
        </div>
      )}

      <aside className={styles.panel}>
        {error && data && <div className={`${styles.card} ${styles.error}`}>{error}</div>}
        {readonly && data && (
          <div className={styles.card}>
            <strong>Large test network</strong>
            <div className={styles.muted}>
              Generated, not in the database: {data.users.length} accounts, {data.edges.length} vouches, no names.
              Scored with the same SybilRank and risk rules; read-only, so actions are hidden. “Rebuild” makes a fresh one.
            </div>
          </div>
        )}

        <section className={styles.card}>
          <h2>Accounts</h2>
          <div className={styles.stats}>
            <Stat label={BAND_LABEL.low} value={count((u) => u.risk_band === "low")} band="low" />
            <Stat label={BAND_LABEL.medium} value={count((u) => u.risk_band === "medium")} band="medium" />
            <Stat label={BAND_LABEL.high} value={count((u) => u.risk_band === "high")} band="high" />
            <Stat label="Under review" value={count((u) => u.status === "flagged")} />
            <Stat label="Pending" value={count((u) => u.status === "pending")} />
            <Stat label="Removed" value={(data?.users ?? []).length - live.length} />
          </div>
        </section>

        {clusterInfo && (
          <section className={styles.card}>
            <h2>Clusters</h2>
            <div className={styles.muted} style={{ marginBottom: 4 }}>Flagged groups, and groups trust from the roots can&apos;t reach.</div>
            {clusterInfo.clusters.length === 0 && <div className={styles.muted}>None: nobody sits behind a narrow way in.</div>}
            {clusterInfo.clusters.map((c) => (
              <button
                key={c.id}
                className={`${styles.clusterRow} ${c.id === selectedCluster ? styles.clusterRowActive : ""}`}
                onClick={() => setSelectedCluster(c.id === selectedCluster ? null : c.id)}
              >
                <strong>{c.label}</strong>
                <span>{c.members.length} accounts{STATE_SUFFIX[c.state]}</span>
                <span className={styles.spacer} />
                <span className={c.state === "human" ? styles.provenText : styles.muted}>{c.leanText.replace(/ \(.*\)/, "")}</span>
              </button>
            ))}
          </section>
        )}

        {activeCluster && clusterInfo && (
          <ClusterCard
            cluster={activeCluster}
            baseline={clusterInfo.baseline}
            onClose={() => setSelectedCluster(null)}
          />
        )}

        {selected && !showClusters && (
          <UserCard
            key={selected.id}
            user={selected}
            data={data!}
            busy={!!busy}
            readonly={readonly}
            onSelect={setSelectedId}
            onPass={() => act(`Pass re-verification: ${selected.name}`, "POST", "/api/admin/reverify/pass", { userId: selected.id })}
            onMarkAI={(ids, confirm) => act(
              `${confirm ? "Confirm AI and remove" : "Flag as AI"}: ${selected.name}${ids.length > 1 ? ` + ${ids.length - 1}` : ""}`,
              "POST", "/api/admin/mark-ai", { userIds: ids, confirm },
            )}
          />
        )}

        {lastSteps && (
          <section className={styles.card}>
            <div className={styles.row} style={{ marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>What happened</h2>
              <span className={styles.spacer} />
              <button className={styles.link} onClick={() => setLastSteps(null)}>Close</button>
            </div>
            <div className={styles.muted} style={{ marginBottom: 6 }}>{lastSteps.stamp} · {lastSteps.label}</div>
            <ol className={styles.steps}>
              {lastSteps.steps.map((s) => (
                <li key={s.title} className={s.done ? styles.stepDone : styles.stepWaiting}>
                  <span className={styles.stepMark} aria-hidden="true">{s.done ? "✓" : "…"}</span>
                  <span><strong>{s.title.replace(/^\d+\.\s*/, "")}</strong>{s.detail && <span className={styles.muted}>: {s.detail}</span>}</span>
                </li>
              ))}
            </ol>
          </section>
        )}

        <section className={styles.card}>
          <h2>Flags</h2>
          {activeFlags.length === 0 && <div className={styles.muted}>No open flags. Press “Run trust”.</div>}
          {activeFlags.map((f) => (
            <FlagRow key={f.id} flag={f} byId={byId} onSelect={pickUser}>
              {!readonly && f.status === "open" && (
                <button className={styles.button} disabled={!!busy} onClick={() => act("Open flag", "POST", `/api/admin/flags/${f.id}/open`)}>
                  Open (ask to re-verify)
                </button>
              )}
              {!readonly && (
                <button className={styles.button} disabled={!!busy} onClick={() => act("Force resolve flag", "POST", `/api/admin/flags/${f.id}/resolve?force=1`)}>
                  Force resolve
                </button>
              )}
            </FlagRow>
          ))}
          {pastFlags.length > 0 && <div className={styles.muted} style={{ marginTop: 10 }}>Resolved</div>}
          {pastFlags.map((f) => <FlagRow key={f.id} flag={f} byId={byId} onSelect={pickUser} />)}
        </section>

        <section className={styles.card}>
          <h2>Everyone by risk</h2>
          <input className={styles.input} style={{ width: "100%", marginBottom: 6 }} placeholder="Search name or ID"
            value={search} onChange={(e) => setSearch(e.target.value)} />
          <table className={styles.table}>
            <thead><tr><th>Name</th><th>Status</th><th>Risk</th><th>Trust</th></tr></thead>
            <tbody>
              {tableRows.map((u) => (
                  <tr key={u.id} className={u.id === selectedId ? styles.selectedRow : undefined} onClick={() => pickUser(u.id)}>
                    <td>{u.name}{u.is_root ? " (root)" : ""}</td>
                    <td className={styles.muted}>{STATUS_LABEL[u.gateway_status]}</td>
                    <td className={styles.num}><Swatch band={u.risk_band} /> {u.risk}</td>
                    <td className={styles.num}>{u.trust}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          {matching.length > tableRows.length && (
            <div className={styles.muted} style={{ marginTop: 6 }}>
              Showing the {tableRows.length} riskiest of {matching.length}. Search to find anyone else.
            </div>
          )}
        </section>

        <section className={styles.card}>
          <h2>Activity</h2>
          {log.length === 0 ? <div className={styles.muted}>Actions you run show up here.</div> : <pre className={styles.log}>{log.join("\n\n")}</pre>}
        </section>
      </aside>
    </div>
  );
}

function Swatch({ band }: { band: NetUser["risk_band"] }) {
  return <MarkerIcon band={band} size={11} />;
}


function Stat({ label, value, band }: { label: string; value: number; band?: NetUser["risk_band"] }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statValue}>{value}</span>
      <span className={styles.muted}>{band && <Swatch band={band} />} {label}</span>
    </div>
  );
}

function FlagRow({ flag, byId, onSelect, children }: {
  flag: NetFlag; byId: Map<string, NetUser>; onSelect: (id: string) => void; children?: React.ReactNode;
}) {
  const members = flag.member_ids.map((id) => byId.get(id)).filter(Boolean) as NetUser[];
  const removed = members.filter((m) => m.status === "removed").length;
  const passed = members.filter((m) => m.status === "member" || m.status === "pending").length;
  const statusText = {
    open: "Flagged, not opened yet", reverifying: "Re-verifying",
    confirmed_fake: "Confirmed fake", cleared: "Cleared",
  }[flag.status];
  return (
    <div className={styles.flag}>
      <div className={styles.row}>
        <strong>{flag.member_ids.length} accounts</strong>
        <span className={styles.muted}>· {statusText}</span>
      </div>
      <div className={styles.muted}>
        {flag.status === "reverifying" && <>Passed {passed} · still flagged {members.length - passed - removed}</>}
        {flag.status === "confirmed_fake" && <>Removed {removed} · passed {members.length - removed}</>}
        {flag.deadline && flag.status === "reverifying" && <> · deadline {new Date(flag.deadline).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</>}
      </div>
      <div>
        <span className={styles.muted}>Bridge: </span>
        {flag.bridge_ids.length === 0 ? <span className={styles.muted}>none</span> : flag.bridge_ids.map((b, i) => (
          <span key={b}>{i > 0 && ", "}<button className={styles.link} onClick={() => onSelect(b)}>{byId.get(b)?.name ?? "unknown"}</button></span>
        ))}
      </div>
      <div>
        <button className={styles.link} onClick={() => members[0] && onSelect(members[0].id)}>Show a member</button>
      </div>
      {children && <div className={styles.row}>{children}</div>}
    </div>
  );
}

const STATE_SUFFIX: Record<Cluster["state"], string> = { human: " · human", flagged: " · flagged", watch: "" };

/** One cluster's signals next to everyone else's, with which way each leans and why. */
function ClusterCard({ cluster, baseline, onClose }: {
  cluster: Cluster; baseline: Signals | null; onClose: () => void;
}) {
  const s = cluster.signals;
  const flagText = !cluster.flag ? (cluster.state === "human" ? "not flagged: proven human" : "not flagged yet")
    : { open: "flagged, not opened yet", reverifying: "re-verifying", confirmed_fake: "confirmed fake", cleared: "cleared" }[cluster.flag.status];
  const leanMark = (l: string) => (l === "ai" ? "AI-like" : l === "human" ? "human-like" : "no lean");
  return (
    <section className={styles.card}>
      <div className={styles.row} style={{ marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>Cluster {cluster.label}</h2>
        <span className={styles.spacer} />
        <button className={styles.link} onClick={onClose}>Close</button>
      </div>
      <div style={{ marginBottom: 4 }}>
        <strong>{s.size} accounts</strong> <span className={styles.muted}>· {flagText} · {Math.round(s.density * 100)}% of pairs vouch for each other</span>
      </div>
      <div style={{ marginBottom: 8 }}><strong>{cluster.leanText}</strong></div>
      <div className={styles.hints}>
        {cluster.hints.map((h) => (
          <div key={h.label} className={styles.hint}>
            <div className={styles.row}>
              <strong>{h.label}</strong>
              <span className={styles.spacer} />
              <span className={styles.hintLean}>{leanMark(h.lean)}</span>
            </div>
            <div className={styles.num}>
              {h.value}
              {h.baseline && <span className={styles.muted}> · everyone else {h.baseline}</span>}
            </div>
            <div className={styles.hintWhy}>{h.why}</div>
          </div>
        ))}
      </div>
      <p className={styles.hintWhy} style={{ marginTop: 8 }}>
        SybilRank only finds groups that sit behind a narrow way in; a remote village and an AI ring both do.
        What decides is proof that the people are human: bonds proven by checks over time, or a passed re-verification.
        The other signals are hints for deciding what to look at first.
        {baseline ? "" : " (No baseline: everyone is in a cluster.)"} In the demo networks the generator built villages and
        AI rings differently on exactly these traits, so they separate cleanly here; real ones won&apos;t always.
      </p>
    </section>
  );
}

type Growth = { order: string[]; count: number; playing: boolean };

/** Controls and caption for the growth animation, floating over the bottom of the graph. */
function GrowthPlayer({ growth, newest, vouchedBy, vouches, onChange }: {
  growth: Growth; newest: NetUser | null; vouchedBy: string[]; vouches: number;
  onChange: (g: Growth | null) => void;
}) {
  const total = growth.order.length;
  const done = growth.count >= total;
  const by = vouchedBy.length > 3 ? `${vouchedBy.slice(0, 3).join(", ")} and ${vouchedBy.length - 3} more` : vouchedBy.join(", ");
  return (
    <div className={styles.player} role="group" aria-label="Network growth animation">
      <div className={styles.row}>
        <button
          className={`${styles.button} ${styles.primary}`}
          style={{ minWidth: 72 }}
          onClick={() => onChange(done ? { ...growth, count: 0, playing: true } : { ...growth, playing: !growth.playing })}
        >
          {done ? "Replay" : growth.playing ? "Pause" : "Play"}
        </button>
        <input
          type="range" min={0} max={total} value={growth.count}
          aria-label="Accounts joined"
          onChange={(e) => onChange({ ...growth, count: Number(e.target.value), playing: false })}
        />
        <span className={styles.num} style={{ minWidth: 150, textAlign: "right" }}>
          <strong>{growth.count}</strong> / {total} joined · {vouches} vouches
        </span>
        <button className={styles.link} onClick={() => onChange(null)}>Close</button>
      </div>
      <div className={styles.playerCaption} aria-live="polite">
        {done
          ? <>Everyone is in. The groups that joined last came in through only a few vouches. That narrow way in is what SybilRank flags.</>
          : !newest ? <>The network starts with the roots, people vetted in person.</>
          : newest.is_root ? <><strong>{newest.name}</strong> joined as a root (vetted in person)</>
          : <><strong>{newest.name}</strong> joined{by ? <>, vouched by {by}</> : ""}</>}
      </div>
    </div>
  );
}

function UserCard({ user, data, busy, readonly, onSelect, onPass, onMarkAI }: {
  user: NetUser; data: Network; busy: boolean; readonly: boolean; onSelect: (id: string | null) => void; onPass: () => void;
  onMarkAI: (ids: string[], confirm: boolean) => void;
}) {
  const [withVouchees, setWithVouchees] = useState(false);
  const byId = new Map(data.users.map((u) => [u.id, u]));
  const vouchedBy = data.edges.filter((e) => e.target === user.id);
  const vouchedFor = data.edges.filter((e) => e.source === user.id);
  // Roots, removed accounts and anyone already under review can't be (re)flagged: flagAsAI skips them.
  const markableUser = (u?: NetUser) => !!u && !u.is_root && u.status !== "removed" && u.status !== "flagged";
  const canMark = !readonly && markableUser(user);
  const markable = vouchedFor.map((e) => e.target).filter((id) => markableUser(byId.get(id)));
  const ids = withVouchees ? [user.id, ...markable] : [user.id];
  const people =(list: typeof vouchedBy, key: "source" | "target") => list.length === 0
    ? <span className={styles.muted}>nobody</span>
    : list.map((e, i) => {
      const other = byId.get(e[key]);
      return (
        <span key={e[key]}>
          {i > 0 && ", "}
          <button className={styles.link} onClick={() => onSelect(e[key])}>{other?.name ?? "unknown"}</button>
          {e.bridge && <span className={styles.muted}> (bridge)</span>}
          <span className={styles.muted}> {RELATION_LABEL(e.relation)}</span>
          {key === "source" && (
            <span className={styles.muted} title="How much this vouch counts: the voucher's own network standing">
              {" "}· counts {Math.round(e.weight * 100)}%
            </span>
          )}
        </span>
      );
    });

  return (
    <section className={styles.card}>
      <h2>Selected</h2>
      <div className={styles.row} style={{ marginBottom: 6 }}>
        <Swatch band={user.risk_band} />
        <strong>{user.name}</strong>
        <span className={styles.muted}>{user.public_id}</span>
        <span className={styles.spacer} />
        <button className={styles.link} onClick={() => onSelect(null)}>Close</button>
      </div>
      <TrustRiskBar user={user} />
      <dl className={styles.kv}>
        <dt>Status</dt><dd>{user.is_root ? "Root · " : ""}{STATUS_LABEL[user.gateway_status]}{user.human ? "" : " (not verified human)"}</dd>
        <dt>SybilRank</dt>
        <dd className={styles.num}>
          score {user.trust_score.toFixed(2)}{user.trust_penalty ? `, penalty −${user.trust_penalty.toFixed(1)}` : ""}
          <span className={styles.muted}> (1.00 = typical member)</span>
        </dd>
        <dt>Vouches</dt><dd className={styles.num}>{user.vouch_count} received · {vouchedFor.length} given</dd>
        <dt>Strikes</dt><dd className={styles.num}>{user.strikes}</dd>
        <dt>Can vouch</dt><dd>{user.can_vouch ? "Yes" : "No"}{user.is_root ? ` · direct adds ${user.can_add_directly ? "on" : "revoked"}` : ""}</dd>
        <dt><VouchIcon dir="in" /> Vouched by</dt><dd>{people(vouchedBy, "source")}</dd>
        <dt><VouchIcon dir="out" /> Vouched for</dt><dd>{people(vouchedFor, "target")}</dd>
      </dl>
      {!readonly && user.status === "flagged" && (
        <div className={styles.row} style={{ marginTop: 8 }}>
          <button className={styles.button} disabled={busy} onClick={onPass}>Pass re-verification (demo)</button>
        </div>
      )}
      {canMark && (
        <div className={styles.markAI}>
          <strong>Mark as AI</strong>
          <span className={styles.muted}>
            Runs the same defense as a SybilRank flag. “Flag” freezes them and asks them to re-verify;
            “Confirm” skips re-verification and removes them now, with every step after it.
          </span>
          {markable.length > 0 && (
            <label className={styles.check}>
              <input type="checkbox" checked={withVouchees} onChange={(e) => setWithVouchees(e.target.checked)} />
              {" "}also the {markable.length} they vouched for
            </label>
          )}
          <div className={styles.row}>
            <button className={styles.button} disabled={busy} onClick={() => onMarkAI(ids, false)}>
              Flag as AI (re-verify)
            </button>
            <button
              className={`${styles.button} ${styles.danger}`}
              disabled={busy}
              onClick={() => {
                if (confirm(`Remove ${ids.length === 1 ? user.name : `${ids.length} accounts`} as AI now? This revokes their vouches and penalizes whoever vouched for them.`)) {
                  onMarkAI(ids, true);
                }
              }}
            >
              Confirm AI &amp; remove now
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
