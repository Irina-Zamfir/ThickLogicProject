"use client";
// The relationship graph: SVG, pan (drag) and zoom (wheel), hover tooltip, click to select.
// Risk band = colour + shape (green circle / amber square / red triangle). Account state is a
// separate channel: root = solid outer ring, under review = dashed outer ring, pending = hollow,
// removed = small gray dot.
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./network.module.css";
import { BAND_LABEL, STATUS_LABEL, type NetEdge, type NetUser, type Point } from "./model";
import { Marker, MarkerIcon } from "./Marker";
import { TrustRiskBar } from "./TrustRiskBar";

type View = { k: number; tx: number; ty: number };
const fmtSigned = (n: number) => (n > 0 ? `+${n}` : String(n));
type Props = {
  users: NetUser[];
  edges: NetEdge[];
  positions: Map<string, Point>;
  layoutVersion: number;          // bumps when positions were recomputed -> refit the view
  selectedId: string | null;
  onSelect: (id: string | null) => void;
};

const fill = (u: NetUser) => (u.status === "removed" ? "var(--removed)" : `var(--risk-${u.risk_band})`);
const bandOf = (u: NetUser) => (u.status === "removed" ? "removed" as const : u.risk_band);

export default function Graph({ users, edges, positions, layoutVersion, selectedId, onSelect }: Props) {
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

  // the view that fits every visible node on the canvas
  const fitted = useMemo<View>(() => {
    const pts = users.map((u) => positions.get(u.id)).filter(Boolean) as Point[];
    if (pts.length === 0) return { k: 1, tx: size.w / 2, ty: size.h / 2 };
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.min(size.w / (x1 - x0 + 80), size.h / (y1 - y0 + 80), 4);
    return { k, tx: size.w / 2 - k * (x0 + x1) / 2, ty: size.h / 2 - k * (y0 + y1) / 2 };
  }, [users, positions, size, layoutVersion]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const labelled = new Set<string>([
    ...(neighbours ?? []),
    ...visibleEdges.filter((e) => e.bridge).map((e) => e.source),
  ]);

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
            const id = (e.target as Element).closest("[data-id]")?.getAttribute("data-id") ?? null;
            onSelect(id);
          }
        }}
      >
        <g transform={`translate(${view.tx},${view.ty}) scale(${view.k})`}>
          {visibleEdges.map((e, i) => {
            const a = positions.get(e.source), b = positions.get(e.target);
            if (!a || !b) return null;
            const touches = neighbours && neighbours.has(e.source) && neighbours.has(e.target)
              && (e.source === selectedId || e.target === selectedId);
            return (
              <line
                key={i}
                x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                stroke={e.bridge || touches ? "var(--ink)" : "var(--edge)"}
                strokeWidth={(e.bridge ? 2.2 : touches ? 1.4 : 0.7) * scale}
                strokeDasharray={e.bridge ? `${5 * scale} ${3 * scale}` : undefined}
                opacity={neighbours && !touches && !e.bridge ? 0.25 : e.bridge || touches ? 1 : 0.7}
              />
            );
          })}
          {users.map((u) => {
            const p = positions.get(u.id);
            if (!p) return null;
            const r = (u.status === "removed" ? 3.5 : u.is_root ? 6.5 : 5) * scale;
            const dim = neighbours && !neighbours.has(u.id);
            const pending = u.status === "pending";
            return (
              <g
                key={u.id}
                data-id={u.id}
                transform={`translate(${p.x},${p.y})`}
                opacity={dim ? 0.3 : 1}
                style={{ cursor: "pointer" }}
                onPointerEnter={(ev) => {
                  const box = wrap.current!.getBoundingClientRect();
                  setHover({ id: u.id, x: ev.clientX - box.left, y: ev.clientY - box.top });
                }}
                onPointerLeave={() => setHover((h) => (h?.id === u.id ? null : h))}
              >
                <circle r={12 * scale} fill="transparent" />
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
            );
          })}
          {/* labels in their own layer, after every node, so no marker is drawn over a name */}
          {users.map((u) => {
            const p = positions.get(u.id);
            if (!p || !labelled.has(u.id)) return null;
            const r = (u.status === "removed" ? 3.5 : u.is_root ? 6.5 : 5) * scale;
            const dim = neighbours && !neighbours.has(u.id);
            return (
              <text key={u.id} x={p.x} y={p.y - (r + 6 * scale)} textAnchor="middle" fontSize={11 * scale}
                fill="var(--ink)" stroke="var(--surface)" strokeWidth={3 * scale} paintOrder="stroke"
                opacity={dim ? 0.3 : 1} pointerEvents="none">
                {u.name}
              </text>
            );
          })}
        </g>
      </svg>

      {hovered && hover && (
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
            network {hovered.parts.network} + vouches {hovered.parts.vouches} + activity {fmtSigned(hovered.parts.activity)}
          </div>
          <div className={`${styles.num} ${styles.muted}`}>{hovered.vouch_count} vouches · {hovered.strikes} strikes</div>
          {!hovered.can_vouch && hovered.status !== "removed" && <div className={styles.muted}>Can&apos;t vouch</div>}
        </div>
      )}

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
          <svg width="14" height="14" viewBox="-7 -7 14 14"><Marker band="low" r={3.5} /><circle r="6" fill="none" stroke="var(--ink)" /></svg>
          Root
        </div>
        <div className={styles.legendRow}>
          <svg width="14" height="14"><line x1="1" y1="7" x2="13" y2="7" stroke="var(--ink)" strokeWidth="2" strokeDasharray="4 2" /></svg>
          Bridge vouch into a flagged group
        </div>
      </div>
    </div>
  );
}
