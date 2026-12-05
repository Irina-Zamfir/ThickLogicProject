// Trust and risk on one bar (they are one calculation: risk = 100 - trust + penalties).
//   row 1  blue: what builds trust, from the left (network, vouches, activity)
//   row 2  stripes: what counts against you, pulling back from the end of the blue
//          (red = evidence: abuse reports, strikes, lost vouching; gray = state: under review, not verified)
//   strip  where you end up (the black marker) lands in the high / medium / low risk zone
import { RISK_BAND_HIGH_MIN, RISK_BAND_MEDIUM_MIN, RISK_FLAGGED_MIN } from "@/lib/risk";
import { BAND_LABEL, type NetUser } from "./model";
import styles from "./network.module.css";

type Seg = { key: string; from: number; to: number; cls: string; title: string };

const ZONES = [
  { band: "high", from: 0, to: 100 - RISK_BAND_HIGH_MIN, label: `high risk ${RISK_BAND_HIGH_MIN}+` },
  { band: "medium", from: 100 - RISK_BAND_HIGH_MIN, to: 100 - RISK_BAND_MEDIUM_MIN, label: "medium" },
  { band: "low", from: 100 - RISK_BAND_MEDIUM_MIN, to: 100, label: `low risk <${RISK_BAND_MEDIUM_MIN}` },
] as const;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function TrustRiskBar({ user, compact = false }: { user: NetUser; compact?: boolean }) {
  const { trust, risk, parts, adds } = user;
  const neg = Math.max(0, -parts.activity);

  // blue row: scaled so it ends exactly at trust + (activity taken back), whatever the rounding
  const end = clamp(trust + neg, 0, 100);
  const raw = [
    { key: "network", w: parts.network, title: `Network +${parts.network}: trust reaching them through real people (max 30)` },
    { key: "vouches", w: parts.vouches, title: `Vouches +${parts.vouches}: ${user.vouch_count} people vouch for them, each counted by the voucher's own standing (max 50)` },
    { key: "activity", w: Math.max(0, parts.activity), title: `Activity +${parts.activity}: good behaviour reported by apps (max 20)` },
    { key: "vetted", w: parts.vetted, title: `Root +${parts.vetted}: vetted by people we know are human, so trust is always 100` },
  ];
  const rawSum = raw.reduce((s, r) => s + r.w, 0);
  const k = rawSum > 0 ? end / rawSum : 0;
  const gains: Seg[] = [];
  let x = 0;
  for (const r of raw) {
    if (r.w <= 0) continue;
    gains.push({ key: r.key, from: x, to: x + r.w * k, cls: styles[`part_${r.key}`], title: r.title });
    x += r.w * k;
  }

  // stripes row: from the end of the blue back towards 0
  const removed = user.status === "removed";
  const lossList = [
    { key: "activity", w: neg, kind: "evidence", label: "abuse reports", title: `Activity −${neg}: abuse or spam reported by apps` },
    { key: "strikes", w: adds.strikes, kind: "evidence", label: "strikes", title: `Strikes +${adds.strikes} risk: ${user.strikes} people they vouched for were fake` },
    { key: "restricted", w: adds.restricted, kind: "evidence", label: "lost vouching", title: `Lost vouching rights +${adds.restricted} risk` },
    { key: "review", w: adds.review, kind: "state", label: "under review", title: `Under review: risk is at least ${RISK_FLAGGED_MIN} until re-verified` },
    { key: "unverified", w: adds.unverified, kind: "state", label: removed ? "removed" : "not verified", title: removed ? "Removed: not a human member any more" : "Not verified yet: needs 3 vouches" },
  ];
  const losses: Seg[] = [];
  let at = end;
  for (const l of lossList) {
    if (l.w <= 0 || at <= 0) continue;
    const from = Math.max(0, at - l.w);
    losses.push({ key: l.key, from, to: at, cls: styles[`loss_${l.kind}`], title: l.title });
    at = from;
  }

  const landed = 100 - risk; // where the marker sits
  const pct = (n: number) => `${n}%`;

  const plot = (
    <div className={styles.trbPlot}>
      <div className={styles.trbRow}>
        {gains.map((s) => (
          <div key={s.key} className={`${styles.trbSeg} ${s.cls}`} title={s.title}
            style={{ left: pct(s.from), width: pct(s.to - s.from) }} />
        ))}
      </div>
      <div className={`${styles.trbRow} ${styles.trbLossRow}`}>
        {losses.map((s) => (
          <div key={s.key} className={`${styles.trbSeg} ${s.cls}`} title={s.title}
            style={{ left: pct(s.from), width: pct(s.to - s.from) }} />
        ))}
      </div>
      <div className={styles.trbZones}>
        {ZONES.map((z) => (
          <div key={z.band} className={styles[`zone_${z.band}`]} title={z.label}
            style={{ left: pct(z.from), width: pct(z.to - z.from) }} />
        ))}
      </div>
      <div className={styles.trbMarker} style={{ left: pct(landed) }} title={`Ends up at risk ${risk}`} />
    </div>
  );

  const aria = `Trust ${trust}, risk ${risk} (${BAND_LABEL[user.risk_band]})`;
  if (compact) return <div className={styles.trbCompact} role="img" aria-label={aria}>{plot}</div>;

  const evidence = lossList.filter((l) => l.key !== "activity" && l.w > 0);
  const sum = 100 - trust + evidence.reduce((s, l) => s + l.w, 0);
  return (
    <div className={styles.trb} role="img" aria-label={aria}>
      <div className={styles.trbHead}>
        <span>Trust <strong>{trust}</strong></span>
        <span className={styles.spacer} />
        <span>Risk <strong>{risk}</strong> · {user.risk_band}</span>
      </div>
      {plot}
      <div className={styles.trbZoneLabels}>
        {ZONES.map((z) => (
          <span key={z.band} style={{ left: pct((z.from + z.to) / 2) }}>{z.label}</span>
        ))}
      </div>
      <div className={`${styles.trbEq} ${styles.num}`}>
        {user.is_root ? (
          <><span><Key cls={styles.part_vetted} /> root, vetted by known humans</span>{" = "}<strong>trust 100</strong></>
        ) : (
          <>
            <span><Key cls={styles.part_vouches} /> vouches {parts.vouches}</span>
            {" + "}<span><Key cls={styles.part_network} /> network {parts.network}</span>
            {" + "}<span>{neg > 0 ? <Key cls={styles.loss_evidence} /> : <Key cls={styles.part_activity} />} activity {parts.activity >= 0 ? `+${parts.activity}` : `−${neg}`}</span>
            {" = "}<strong>trust {trust}</strong>
          </>
        )}
      </div>
      <div className={`${styles.trbEq} ${styles.num}`}>
        {adds.unverified > 0 ? (
          <><Key cls={styles.loss_state} /> {removed ? "removed" : "not verified yet"}, so <strong>risk 100</strong> whatever the trust</>
        ) : (
          <>
            100 − {trust}
            {evidence.map((l) => (
              <span key={l.key}>{" + "}<Key cls={styles[`loss_${l.kind}`]} /> {l.label} {l.w}</span>
            ))}
            {" = "}<strong>risk {risk}</strong>{sum > 100 ? " (max 100)" : ""}
          </>
        )}
      </div>
    </div>
  );
}

function Key({ cls }: { cls: string }) {
  return <span className={`${styles.trbKey} ${cls}`} aria-hidden="true" />;
}
