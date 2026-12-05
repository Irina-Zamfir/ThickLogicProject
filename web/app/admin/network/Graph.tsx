"use client";
// The relationship graph: SVG, pan (drag) and zoom (wheel), hover tooltip, click to select.
// Risk band = colour + shape (green circle / amber square / red triangle). Account state is a
// separate channel: root = solid outer ring, under review = dashed outer ring, pending = hollow,
// removed = small gray dot.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import styles from "./network.module.css";
import { BAND_LABEL, RELATION_LABEL, STATUS_LABEL, type NetEdge, type NetUser, type Point } from "./model";
import { Marker, MarkerIcon } from "./Marker";
import { TrustRiskBar } from "./TrustRiskBar";

type View = { k: number; tx: number; ty: number };
const BULK_EDGES = 2500; // above this many vouches, plain ones are drawn as one path (large test network)
const fmtSigned = (n: number) => (n > 0 ? `+${n}` : String(n));
type Lean = "human" | "ai" | "neutral";
const LEAN_WORD: Record<Lean, string> = { human: "human-like", ai: "AI-like", neutral: "no lean" };
export type OverlayCluster = {
  id: string; label: string; members: string[];
  state: "human" | "flagged" | "watch";   // proven human · under an active flag · neither yet
  lean: Lean; leanText: string; density: number;
  facts: { label: string; value: string; baseline: string; lean: Lean }[];
};
type Props = {
  users: NetUser[];
  edges: NetEdge[];
  positions: Map<string, Point>;
  layoutVersion: number;          // bumps when positions were recomputed -> refit the view
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Growth animation: only these accounts are drawn (the view still fits everyone, so it stays put). */
  reveal?: { shown: Set<string>; newest: string | null } | null;
  overlay?: ReactNode;
  /** Cluster overlay: an outline around each low-trust cluster, clickable. */
  clusters?: OverlayCluster[] | null;
  selectedCluster?: string | null;
  onSelectCluster?: (id: string | null) => void;
};

/** Convex hull (monotone chain), then pushed out from the centre by `pad`. */
function paddedHull(pts: Point[], pad: number): Point[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [], upper: Point[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  const cx = pts.reduce((s, q) => s + q.x, 0) / pts.length, cy = pts.reduce((s, q) => s + q.y, 0) / pts.length;
  if (hull.length < 3) { // a line or a point: a small diamond around the centre
    const r = pad + Math.max(...pts.map((q) => Math.hypot(q.x - cx, q.y - cy)));
    return [{ x: cx, y: cy - r }, { x: cx + r, y: cy }, { x: cx, y: cy + r }, { x: cx - r, y: cy }];
  }
  return hull.map((q) => {
    const d = Math.hypot(q.x - cx, q.y - cy) || 1;
    return { x: q.x + ((q.x - cx) / d) * pad, y: q.y + ((q.y - cy) / d) * pad };
  });
}

// roots are navy whatever their risk (always trust 100); their risk is in the tooltip and table
const fill = (u: NetUser) => (u.status === "removed" ? "var(--removed)" : u.is_root ? "var(--root)" : `var(--risk-${u.risk_band})`);
const bandOf = (u: NetUser) => (u.status === "removed" ? "removed" as const : u.risk_band);
/** Small arrow in the colour of a selected person's incoming / outgoing vouches (legend, side panel). */
export function VouchIcon({ dir }: { dir: "in" | "out" }) {
  const c = dir === "in" ? "var(--vouch-in)" : "var(--vouch-out)";
  return (
    <svg width="14" height="14" aria-hidden="true" style={{ display: "inline-block", verticalAlign: "-2px", flex: "none" }}>
      <line x1="1" y1="7" x2="8" y2="7" stroke={c} strokeWidth="2" /><polygon points="13,7 7,3.5 7,10.5" fill={c} />
    </svg>
  );
}
const markerRadius =(u: NetUser, scale: number) => (u.status === "removed" ? 3.5 : u.is_root ? 6.5 : 5) * scale;
/** Marker plus its root / under-review ring: where an edge should stop. */
const outerRadius = (u: NetUser, scale: number) =>
  markerRadius(u, scale) + (u.is_root || u.status === "flagged" ? 3.6 * scale : 0);

export default function Graph({
  users, edges, positions, layoutVersion, selectedId, onSelect, reveal, overlay, clusters, selectedCluster, onSelectCluster,
}: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  // null = auto-fit; becomes a real view once the user pans or zooms, back to null on re-layout
  const [userView, setUserView] = useState<View | null>(null);
  const [seenLayout, setSeenLayout] = useState(layoutVersion);
  if (seenLayout !== layoutVersion) {
    setSeenLayout(layoutVersion);
    setUserView(null);
  }
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const [hoverCluster, setHoverCluster] = useState<{ id: string; x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null);

  const byId = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const visibleEdges = useMemo(() => edges.filter((e) => byId.has(e.source) && byId.has(e.target)), [edges, byId]);
  const neighbours = useMemo(() => {
    if (!selectedId) return null;
    const s = new Set<string>([selectedId]);
    for (const e of visibleEdges) {
      if (e.source === selectedId) s.add(e.target);
      if (e.target === selectedId) s.add(e.source);
    }
    return s;
  }, [selectedId, visibleEdges]);

  // track the container size
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hasClusters = !!clusters?.length;
  // Cluster view (overlay on): a member stands for its cluster (hover and click), nobody shows person info.
  const clusterMode = !!clusters;
  const memberCluster = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of clusters ?? []) for (const id of c.members) m.set(id, c.id);
    return m;
  }, [clusters]);
  // the view that fits every visible node on the canvas
  const fitted = useMemo<View>(() => {
    const pts = users.map((u) => positions.get(u.id)).filter(Boolean) as Point[];
    if (pts.length === 0) return { k: 1, tx: size.w / 2, ty: size.h / 2 };
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // with the cluster overlay on, leave room above for the two-line cluster labels
    const top = hasClusters ? 70 : 0;
    const k = Math.min(size.w / (x1 - x0 + 80), (size.h - top) / (y1 - y0 + 80), 4);
    return { k, tx: size.w / 2 - k * (x0 + x1) / 2, ty: top + (size.h - top) / 2 - k * (y0 + y1) / 2 };
  }, [users, positions, size, layoutVersion, hasClusters]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = userView ?? fitted;
  const fittedRef = useRef(fitted);
  useEffect(() => { fittedRef.current = fitted; }, [fitted]);

  // wheel zoom around the cursor (non-passive so the page doesn't scroll)
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = ev.clientX - r.left, my = ev.clientY - r.top;
      setUserView((cur) => {
        const v = cur ?? fittedRef.current;
        const k = Math.min(8, Math.max(0.2, v.k * Math.exp(-ev.deltaY * 0.0015)));
        return { k, tx: mx - (mx - v.tx) * (k / v.k), ty: my - (my - v.ty) * (k / v.k) };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const scale = 1 / Math.sqrt(view.k); // keep marks readable at every zoom level
  const hovered = hover ? byId.get(hover.id) : null;
  const hoveredCluster = hoverCluster ? clusters?.find((c) => c.id === hoverCluster.id) ?? null : null;
  // growth animation: draw only who has joined so far; newcomers pop in and their vouches draw in
  const drawnUsers = useMemo(() => (reveal ? users.filter((u) => reveal.shown.has(u.id)) : users), [users, reveal]);
  const drawnEdges = useMemo(
    () => (reveal ? visibleEdges.filter((e) => reveal.shown.has(e.source) && reveal.shown.has(e.target)) : visibleEdges),
    [visibleEdges, reveal],
  );
  // Large networks (thousands of vouches): plain vouches become one path without arrowheads; the
  // ones that matter (the selected person's, bridges) keep their arrows. The layers below are
  // memoized, so panning and hovering don't re-render thousands of elements.
  const bulk = drawnEdges.length > BULK_EDGES;

  const edgeLayer = useMemo(() => {
    const plainSegments: string[] = [];
    const marks = drawnEdges.map((e) => {
      const a = positions.get(e.source), b = positions.get(e.target);
      const from = byId.get(e.source), to = byId.get(e.target);
      if (!a || !b || !from || !to) return null;
      const touches = neighbours && neighbours.has(e.source) && neighbours.has(e.target)
        && (e.source === selectedId || e.target === selectedId);
      const strong = e.bridge || touches;
      // a vouch points from the voucher to the person vouched for: stop at both markers' edges
      // and put the arrowhead just outside the vouchee's marker
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const head = (strong ? 7 : 4) * scale, half = head * (strong ? 0.45 : 0.5);
      const start = outerRadius(from, scale) + 1.5 * scale;
      const tipAt = len - outerRadius(to, scale) - 1.5 * scale;
      if (tipAt - head <= start) return null; // nodes overlap: nothing sensible to draw
      if (bulk && !strong) {
        plainSegments.push(`M${(a.x + ux * start).toFixed(1)} ${(a.y + uy * start).toFixed(1)}L${(a.x + ux * tipAt).toFixed(1)} ${(a.y + uy * tipAt).toFixed(1)}`);
        return null;
      }
      const tip = { x: a.x + ux * tipAt, y: a.y + uy * tipAt };
      const base = { x: tip.x - ux * head, y: tip.y - uy * head };
      // selected person: blue = vouched for them, magenta = they vouch for
      const colour = touches ? (e.target === selectedId ? "var(--vouch-in)" : "var(--vouch-out)")
        : e.bridge ? "var(--ink)" : "var(--edge)";
      return (
        <g key={`${e.source}>${e.target}`} opacity={neighbours && !touches && !e.bridge ? 0.25 : strong ? 1 : 0.7}
          className={reveal ? styles.growEdge : undefined}>
          <line
            className={reveal && !e.bridge ? styles.growLine : undefined}
            pathLength={reveal && !e.bridge ? 1 : undefined}
            x1={a.x + ux * start} y1={a.y + uy * start} x2={base.x} y2={base.y}
            stroke={colour}
            strokeWidth={(e.bridge ? 2.2 : touches ? 1.4 : 0.7) * scale}
            strokeDasharray={e.bridge ? `${5 * scale} ${3 * scale}` : undefined}
          />
          <polygon
            points={`${tip.x},${tip.y} ${base.x - uy * half},${base.y + ux * half} ${base.x + uy * half},${base.y - ux * half}`}
            fill={colour}
          />
        </g>
      );
    });
    const plain = plainSegments.join("");
    return (
      <>
        {plain && <path d={plain} stroke="var(--edge)" strokeWidth={0.6 * scale} fill="none" opacity={neighbours ? 0.18 : 0.55} />}
        {marks}
      </>
    );
  }, [drawnEdges, positions, byId, neighbours, selectedId, scale, reveal, bulk]);

  const nodeLayer = useMemo(() => drawnUsers.map((u) => {
    const p = positions.get(u.id);
    if (!p) return null;
    const r = markerRadius(u, scale);
    const dim = neighbours && !neighbours.has(u.id);
    const pending = u.status === "pending";
    const newest = reveal?.newest === u.id;
    return (
      <g
        key={u.id}
        data-id={u.id}
        transform={`translate(${p.x},${p.y})`}
        opacity={dim ? 0.3 : 1}
        style={{ cursor: !clusterMode || memberCluster.has(u.id) ? "pointer" : undefined }}
        onPointerEnter={clusterMode ? undefined : (ev) => {
          const box = wrap.current!.getBoundingClientRect();
          setHover({ id: u.id, x: ev.clientX - box.left, y: ev.clientY - box.top });
        }}
        onPointerMove={clusterMode && memberCluster.has(u.id) ? (ev) => {
          const box = wrap.current!.getBoundingClientRect();
          setHoverCluster({ id: memberCluster.get(u.id)!, x: ev.clientX - box.left, y: ev.clientY - box.top });
        } : undefined}
        onPointerLeave={() => {
          setHover((h) => (h?.id === u.id ? null : h));
          if (clusterMode) setHoverCluster((h) => (h?.id === memberCluster.get(u.id) ? null : h));
        }}
      >
        <g className={reveal ? styles.growNode : undefined}>
          <circle r={12 * scale} fill="transparent" />
          {newest && <circle className={styles.growPulse} r={r + 4 * scale} fill="none" stroke="var(--ink)" strokeWidth={1.5 * scale} />}
          {u.is_root && <circle r={r + 3 * scale} fill="none" stroke="var(--ink)" strokeWidth={1.2 * scale} />}
          {u.status === "flagged" && (
            <circle r={r + 3.2 * scale} fill="none" stroke="var(--ink)" strokeWidth={1.4 * scale}
              strokeDasharray={`${2 * scale} ${1.6 * scale}`} />
          )}
          <Marker
            band={bandOf(u)}
            r={r}
            fill={pending ? "var(--surface)" : fill(u)}
            stroke={pending ? fill(u) : "var(--surface)"}
            strokeWidth={(pending ? 2 : 1.2) * scale}
          />
          {selectedId === u.id && <circle r={r + 5.5 * scale} fill="none" stroke="var(--ink)" strokeWidth={2 * scale} />}
        </g>
      </g>
    );
  }), [drawnUsers, positions, neighbours, selectedId, scale, reveal, clusterMode, memberCluster]);

  // cluster overlay: under the nodes (so they stay clickable), over the vouches
  const clusterLayer = useMemo(() => (clusters ?? []).map((c) => {
    const pts = c.members.map((id) => positions.get(id)).filter(Boolean) as Point[];
    if (pts.length === 0) return null;
    const hull = paddedHull(pts, 16 * scale);
    const top = hull.reduce((a, q) => (q.y < a.y ? q : a));
    const selected = selectedCluster === c.id;
    const human = c.state === "human";
    return (
      <g
        key={c.id} data-cluster={c.id} style={{ cursor: "pointer" }}
        onPointerMove={(ev) => {
          const box = wrap.current!.getBoundingClientRect();
          setHoverCluster({ id: c.id, x: ev.clientX - box.left, y: ev.clientY - box.top });
        }}
        onPointerLeave={() => setHoverCluster((h) => (h?.id === c.id ? null : h))}
      >
        <path
          d={`M${hull.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join("L")}Z`}
          fill={human ? "var(--risk-low)" : "var(--ink)"} fillOpacity={(selected ? 0.1 : 0.05) * (human ? 1.6 : 1)}
          stroke={human ? "var(--risk-low)" : "var(--ink)"} strokeOpacity={selected ? 0.95 : human ? 0.85 : 0.5}
          strokeWidth={(selected ? 2.2 : human ? 1.8 : 1.3) * scale}
          strokeLinejoin="round" strokeDasharray={c.state === "watch" ? `${4 * scale} ${3 * scale}` : undefined}
        />
        <text x={top.x} y={top.y - 21 * scale} textAnchor="middle" fontSize={12 * scale} fontWeight={600}
          fill="var(--ink)" stroke="var(--surface)" strokeWidth={3 * scale} paintOrder="stroke">
          {c.label} · {c.members.length} accounts{c.state === "human" ? " · human" : c.state === "flagged" ? " · flagged" : ""}
        </text>
        <text x={top.x} y={top.y - 7 * scale} textAnchor="middle" fontSize={11 * scale}
          fill="var(--ink-2)" stroke="var(--surface)" strokeWidth={3 * scale} paintOrder="stroke">
          {c.leanText}
        </text>
      </g>
    );
  }), [clusters, positions, scale, selectedCluster]);

  // labels in their own layer, after every node, so no marker is drawn over a name
  const labelLayer = useMemo(() => {
    if (clusterMode) return null; // cluster view: cluster labels only
    const labelled = new Set<string>([
      ...(neighbours ?? []),
      ...drawnEdges.filter((e) => e.bridge).map((e) => e.source),
      ...(reveal?.newest ? [reveal.newest] : []),
    ]);
    return drawnUsers.map((u) => {
      const p = positions.get(u.id);
      if (!p || !labelled.has(u.id)) return null;
      const r = markerRadius(u, scale);
      const dim = neighbours && !neighbours.has(u.id);
      return (
        <text key={u.id} x={p.x} y={p.y - (r + 6 * scale)} textAnchor="middle" fontSize={11 * scale}
          fill="var(--ink)" stroke="var(--surface)" strokeWidth={3 * scale} paintOrder="stroke"
          opacity={dim ? 0.3 : 1} pointerEvents="none">
          {u.name}
        </text>
      );
    });
  }, [drawnUsers, drawnEdges, positions, neighbours, scale, reveal, clusterMode]);

  return (
    <div ref={wrap} className={styles.canvas}>
      <svg
        ref={svg}
        className={styles.svg}
        viewBox={`0 0 ${size.w} ${size.h}`}
        role="img"
        aria-label={`Relationship graph: ${users.length} accounts, ${visibleEdges.length} vouches. The table in the side panel lists the same data.`}
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture?.(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
          if (d.moved) setUserView({ k: view.k, tx: d.tx + dx, ty: d.ty + dy });
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d && !d.moved) {
            const target = e.target as Element;
            const id = target.closest("[data-id]")?.getAttribute("data-id") ?? null;
            const cluster = target.closest("[data-cluster]")?.getAttribute("data-cluster") ?? null;
            if (clusterMode) {
              // a member or outline picks its cluster; anyone else / empty canvas clears
              onSelectCluster?.((id && memberCluster.get(id)) || (id ? null : cluster));
            } else {
              onSelect(id);                         // a person, or empty canvas (clears)
            }
          }
        }}
      >
        <g transform={`translate(${view.tx},${view.ty}) scale(${view.k})`}>
          {edgeLayer}
          {clusterLayer}
          {nodeLayer}
          {labelLayer}
        </g>
      </svg>

      {!clusterMode && hovered && hover && (
        <div
          className={styles.tooltip}
          style={{
            left: Math.min(hover.x + 14, size.w - 210),
            top: Math.min(hover.y + 14, size.h - 150),
          }}
        >
          <strong>{hovered.name}</strong> <span className={styles.muted}>{hovered.public_id}</span>
          <div>{hovered.is_root ? "Root · " : ""}{STATUS_LABEL[hovered.gateway_status]}</div>
          <div className={styles.num}>
            Trust <strong>{hovered.trust}</strong> · <MarkerIcon band={hovered.risk_band} /> Risk <strong>{hovered.risk}</strong> {hovered.risk_band}
          </div>
          <TrustRiskBar user={hovered} compact />
          <div className={`${styles.num} ${styles.muted}`}>
            {hovered.is_root ? "root: vetted by known humans"
              : `vouches ${hovered.parts.vouches} + network ${hovered.parts.network} + activity ${fmtSigned(hovered.parts.activity)}`}
          </div>
          {selectedId && hovered.id !== selectedId && visibleEdges
            .filter((e) => (e.source === hovered.id && e.target === selectedId) || (e.source === selectedId && e.target === hovered.id))
            .map((e) => (
              <div key={`${e.source}>${e.target}`} className={styles.row}>
                <VouchIcon dir={e.target === selectedId ? "in" : "out"} />
                {e.target === selectedId
                  ? <span>vouches for {byId.get(selectedId)?.name} <span className={styles.muted}>({RELATION_LABEL(e.relation)}, counts {Math.round(e.weight * 100)}%)</span></span>
                  : <span>{byId.get(selectedId)?.name} vouches for them <span className={styles.muted}>({RELATION_LABEL(e.relation)})</span></span>}
              </div>
            ))}
          <div className={`${styles.num} ${styles.muted}`}>
            {hovered.vouch_count} vouches · {hovered.strikes} strikes
            {hovered.bonds ? ` · ${hovered.bonds} proven bond${hovered.bonds === 1 ? "" : "s"}` : ""}
          </div>
          {!hovered.can_vouch && hovered.status !== "removed" && <div className={styles.muted}>Can&apos;t vouch</div>}
        </div>
      )}

      {clusterMode && hoveredCluster && hoverCluster && (
        <div
          className={`${styles.tooltip} ${styles.clusterTip}`}
          style={{
            // right half: open to the left of the cursor so the card isn't cut off by the side panel
            ...(hoverCluster.x > size.w / 2 ? { right: size.w - hoverCluster.x + 14 } : { left: hoverCluster.x + 14 }),
            // lower half: open above the cursor so it doesn't cover the cluster
            ...(hoverCluster.y > size.h / 2 ? { bottom: size.h - hoverCluster.y + 14 } : { top: hoverCluster.y + 14 }),
          }}
        >
          <strong>Cluster {hoveredCluster.label}</strong>{" "}
          <span className={styles.muted}>
            {hoveredCluster.state === "human" ? "proven human" : hoveredCluster.state === "flagged" ? "flagged" : "not flagged yet"}
          </span>
          <div className={`${styles.num} ${styles.muted}`}>
            {hoveredCluster.members.length} accounts · {Math.round(hoveredCluster.density * 100)}% of pairs vouch for each other
          </div>
          <div><strong>{hoveredCluster.leanText}</strong></div>
          <table className={styles.tipTable}>
            <tbody>
              {hoveredCluster.facts.map((f) => (
                <tr key={f.label}>
                  <td>{f.label.replace(/ \(.*\)$/, "")}</td>
                  <td className={styles.num}>
                    {f.value}
                    {f.baseline && <span className={styles.muted}> vs {f.baseline}</span>}
                  </td>
                  <td className={styles.muted}>{LEAN_WORD[f.lean]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className={styles.muted}>Click for the reasoning. Proven bonds or re-verification decide.</div>
        </div>
      )}

      {overlay}

      <div className={styles.legend} aria-label="Legend">
        {(["low", "medium", "high"] as const).map((b) => (
          <div key={b} className={styles.legendRow}>
            <MarkerIcon band={b} size={14} />
            {BAND_LABEL[b]}
          </div>
        ))}
        <div className={styles.legendRow}>
          <svg width="14" height="14" viewBox="-7 -7 14 14"><Marker band="high" r={4} fill="var(--surface)" stroke="var(--risk-high)" strokeWidth={1.8} /></svg>
          Pending (not verified yet)
        </div>
        <div className={styles.legendRow}>
          <svg width="14" height="14" viewBox="-7 -7 14 14"><Marker band="high" r={3.2} /><circle r="6" fill="none" stroke="var(--ink)" strokeDasharray="2 1.6" /></svg>
          Under review (flagged)
        </div>
        <div className={styles.legendRow}>
          <svg width="14" height="14" viewBox="-7 -7 14 14"><Marker band="low" r={3.5} fill="var(--root)" /><circle r="6" fill="none" stroke="var(--ink)" /></svg>
          Root
        </div>
        <div className={styles.legendRow}>
          <svg width="14" height="14"><line x1="1" y1="7" x2="8" y2="7" stroke="var(--ink)" strokeWidth="1.4" /><polygon points="13,7 7,4 7,10" fill="var(--ink)" /></svg>
          Vouch: voucher → person vouched for
        </div>
        {selectedId && byId.has(selectedId) && (
          <>
            <div className={styles.legendRow}><VouchIcon dir="in" /> Vouched for {byId.get(selectedId)!.name}</div>
            <div className={styles.legendRow}><VouchIcon dir="out" /> {byId.get(selectedId)!.name} vouches for</div>
          </>
        )}
        <div className={styles.legendRow}>
          <svg width="14" height="14"><line x1="1" y1="7" x2="13" y2="7" stroke="var(--ink)" strokeWidth="2" strokeDasharray="4 2" /></svg>
          Bridge vouch into a flagged group
        </div>
        {clusters && (
          <>
            <div className={styles.legendRow}>
              <svg width="14" height="14"><rect x="1.5" y="2.5" width="11" height="9" rx="3" fill="var(--ink)" fillOpacity="0.08" stroke="var(--ink)" strokeOpacity="0.6" /></svg>
              Cluster: flagged, or isolated (dashed: not flagged yet)
            </div>
            <div className={styles.legendRow}>
              <svg width="14" height="14"><rect x="1.5" y="2.5" width="11" height="9" rx="3" fill="var(--risk-low)" fillOpacity="0.12" stroke="var(--risk-low)" strokeWidth="1.6" /></svg>
              Proven human (bonds or re-verification)
            </div>
          </>
        )}
      </div>
    </div>
  );
}
