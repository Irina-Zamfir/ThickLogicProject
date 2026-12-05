// Risk marker: colour AND shape carry the band, so it never depends on colour alone.
//   low = circle, medium = square, high = triangle (pointing up, like a warning sign)
import type { RiskBand } from "./model";

type Props = {
  band: RiskBand | "removed";
  r: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  strokeDasharray?: string;
};

export function Marker({ band, r, fill, stroke, strokeWidth, strokeDasharray }: Props) {
  const paint = { fill: fill ?? (band === "removed" ? "var(--removed)" : `var(--risk-${band})`), stroke, strokeWidth, strokeDasharray };
  if (band === "medium") {
    const s = r * 0.9;
    return <rect x={-s} y={-s} width={2 * s} height={2 * s} rx={r * 0.18} {...paint} />;
  }
  if (band === "high") {
    const h = r * 1.25;
    return <polygon points={`0,${-h} ${h * 0.95},${h * 0.72} ${-h * 0.95},${h * 0.72}`} strokeLinejoin="round" {...paint} />;
  }
  return <circle r={r} {...paint} />;
}

/** Small inline marker for text (legend, table, stats). */
export function MarkerIcon({ band, size = 12 }: { band: RiskBand; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-7 -7 14 14" aria-hidden style={{ display: "inline-block", verticalAlign: "-1px", flex: "none" }}>
      <Marker band={band} r={5} />
    </svg>
  );
}
