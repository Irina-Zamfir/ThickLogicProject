// Turns a flag (and, once resolved, its RemovalReport) into numbered steps with names, for the
// admin page: what happened to whom, in the order the defense does it.
import "server-only";
import { getUsers, type RemovalReport } from "./defense";
import { displayName } from "./notifications";
import { REVERIFY_DEADLINE_HOURS, VOUCHES_REQUIRED } from "./constants";

export type Step = { title: string; detail?: string; done: boolean };

export async function describeSteps(
  flag: { member_ids: string[]; bridge_ids: string[] },
  outcome: { report: RemovalReport | null; byAdmin: boolean } | null,
): Promise<Step[]> {
  const report = outcome?.report ?? null;
  const ids = new Set([...flag.member_ids, ...flag.bridge_ids]);
  if (report) {
    [...report.lostVouch, ...report.penalized.map((p) => p.id), ...report.restricted, ...report.rootsLostDirectAdd]
      .forEach((id) => ids.add(id));
  }
  const users = await getUsers([...ids]);
  const name = new Map(users.map((u) => [u.id, displayName(u.name)]));
  const names = (list: string[], max = 6) => {
    if (list.length === 0) return "nobody";
    const shown = list.slice(0, max).map((id) => name.get(id) ?? "unknown").join(", ");
    return list.length > max ? `${shown} and ${list.length - max} more` : shown;
  };

  const steps: Step[] = [
    { title: "1. Flagged and frozen", detail: `${names(flag.member_ids)} (can't vouch, apps see "under review")`, done: true },
    { title: "2. Asked to re-verify", detail: `notified; ${REVERIFY_DEADLINE_HOURS}h to pass a challenge${flag.bridge_ids.length ? `. Bridge: ${names(flag.bridge_ids)}` : ""}`, done: true },
  ];
  if (!outcome) {
    steps.push({ title: "3. Waiting", detail: "whoever passes is cleared; at the deadline (or Force resolve) the rest are removed", done: false });
    return steps;
  }
  if (!report || report.removed.length === 0) {
    steps.push({ title: "3. Everyone passed re-verification: flag cleared", done: true });
    return steps;
  }
  const penalized = report.penalized.map((p) => `${name.get(p.id) ?? "unknown"} (+${p.strikes} strike${p.strikes > 1 ? "s" : ""})`);
  steps.push(
    { title: outcome.byAdmin ? "3. Confirmed AI by admin, re-verification skipped" : "3. Re-verification closed", done: true },
    { title: "4. Removed", detail: `${names(report.removed)}; ${report.vouchesRevoked} vouches revoked`, done: true },
    { title: "5. People they vouched for lost that vouch", detail: names(report.lostVouch), done: true },
    { title: `6. Dropped to pending (below ${VOUCHES_REQUIRED} vouches)`, detail: names(report.droppedToPending), done: true },
    { title: "7. People who vouched for them penalized", detail: penalized.length ? penalized.slice(0, 6).join(", ") + (penalized.length > 6 ? ` and ${penalized.length - 6} more` : "") : "nobody", done: true },
    { title: "8. Lost vouching rights", detail: names(report.restricted), done: true },
    { title: "9. Roots who lost direct adding", detail: names(report.rootsLostDirectAdd), done: true },
    { title: "10. Trust recomputed (SybilRank re-run)", done: report.trustRerun },
  );
  return steps;
}

export const stepsToLog = (steps: Step[]) =>
  steps.map((s) => `${s.done ? "✓" : "…"} ${s.title}${s.detail ? `: ${s.detail}` : ""}`).join("\n");
