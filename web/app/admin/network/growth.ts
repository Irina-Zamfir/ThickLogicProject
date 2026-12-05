// The order the network "grows" in, for the growth animation on /admin/network.
// The demo network is seeded all at once, so there is no real join date to replay. Instead it's
// rebuilt the way joining works: the roots first, then at every step the person with the most
// vouchers already inside (ties: closest to fully vouched, then name). Dense human groups fill in
// early; a cluster behind a narrow bridge (the AI ring, the remote village) can only trickle in
// through it, so it arrives last: the same thing SybilRank measures, shown as a story.
import type { NetEdge, NetUser } from "./model";

export function growthOrder(users: NetUser[], edges: NetEdge[]): string[] {
  const ids = new Set(users.map((u) => u.id));
  const name = new Map(users.map((u) => [u.id, u.name]));
  const vouchees = new Map<string, string[]>();
  const vouchers = new Map<string, number>();     // total vouchers per person (inside the set)
  const neighbours = new Map<string, Set<string>>();
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    vouchees.set(e.source, [...(vouchees.get(e.source) ?? []), e.target]);
    vouchers.set(e.target, (vouchers.get(e.target) ?? 0) + 1);
    for (const [a, b] of [[e.source, e.target], [e.target, e.source]]) {
      if (!neighbours.has(a)) neighbours.set(a, new Set());
      neighbours.get(a)!.add(b);
    }
  }

  const order: string[] = [];
  const joined = new Set<string>();
  const inside = new Map<string, number>();       // vouchers already joined, per person
  const admit = (id: string) => {
    joined.add(id);
    order.push(id);
    for (const t of vouchees.get(id) ?? []) inside.set(t, (inside.get(t) ?? 0) + 1);
  };

  users.filter((u) => u.is_root).sort((a, b) => a.name.localeCompare(b.name)).forEach((u) => admit(u.id));
  const rest = users.filter((u) => !joined.has(u.id)).map((u) => u.id)
    .sort((a, b) => (name.get(a) ?? "").localeCompare(name.get(b) ?? ""));

  while (order.length < ids.size) {
    let best: string | null = null;
    let bestKey: [number, number] = [-1, -1];
    for (const id of rest) {
      if (joined.has(id)) continue;
      const n = inside.get(id) ?? 0;
      const key: [number, number] = [n, n / Math.max(1, vouchers.get(id) ?? 1)];
      if (key[0] > bestKey[0] || (key[0] === bestKey[0] && key[1] > bestKey[1])) {
        best = id;
        bestKey = key;
      }
    }
    // nobody has a voucher inside yet: take someone connected to the network, else anyone
    if (best && bestKey[0] === 0) {
      best = rest.find((id) => !joined.has(id) && [...(neighbours.get(id) ?? [])].some((x) => joined.has(x))) ?? best;
    }
    admit(best!);
  }
  return order;
}
