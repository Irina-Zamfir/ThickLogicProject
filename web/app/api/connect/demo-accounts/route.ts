// GET /api/connect/demo-accounts: DEV ONLY. A few demo accounts per risk level, so the consent
// page can offer "sign in as..." shortcuts while there is no real login.
import { computeRisk } from "@/lib/risk";
import { activitySums } from "@/lib/activity";
import { displayName } from "@/lib/notifications";
import { supabaseAdmin } from "@/lib/supabase";
import { errorResponse } from "@/lib/admin";
import type { UserWithTrust } from "@/lib/types";

export async function GET() {
  if (process.env.NODE_ENV === "production") return Response.json({ error: "Not available" }, { status: 404 });
  try {
    const { data, error } = await supabaseAdmin().from("users_with_trust").select("*").like("name", "demo_%");
    if (error) throw error;
    const activity = await activitySums();
    const rows = (data as UserWithTrust[]).filter((u) => !u.is_root)
      .map((u) => ({ u, r: computeRisk(u, activity.get(u.id) ?? 0) }));
    const pick = (label: string, list: typeof rows, n = 2) => list.slice(0, n).map(({ u, r }) => ({
      group: label, name: displayName(u.name), public_id: u.public_id, risk: r.risk, risk_band: r.riskBand, status: r.status,
    }));
    const by = (f: (x: (typeof rows)[number]) => boolean) => rows.filter(f).sort((a, b) => a.r.risk - b.r.risk);
    return Response.json({
      accounts: [
        ...pick("Low risk", by((x) => x.r.status === "member" && x.r.riskBand === "low")),
        ...pick("Medium risk", by((x) => x.r.status === "member" && x.r.riskBand === "medium").reverse()),
        ...pick("High risk", by((x) => x.r.status === "member" && x.r.riskBand === "high").reverse()),
        ...pick("Under review", by((x) => x.r.status === "under_review")),
        ...pick("Pending", by((x) => x.r.status === "pending"), 1),
        ...pick("Removed", by((x) => x.r.status === "removed"), 1),
      ],
    });
  } catch (e) {
    return errorResponse(e);
  }
}
