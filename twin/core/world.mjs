// A test world: towns of real people, a remote hamlet, an AI farm, and a few special people.
// Every link has a type that decides how the two people's answers behave:
//   real   two real people who know each other
//   script two farm accounts run by the same operator (a shared script)
//   story  a paid accomplice and a farm account (a made-up shared story)
//   fake   a real person tricked into linking to a farm account (the account knows nothing about them)
import { makeRng } from "./rng.mjs";

export const WORLD_DEFAULTS = {
  seed: 1,
  towns: 4,
  townSize: 25,
  townDegree: 6,
  rootsPerTown: 3,
  crossTown: 0.15,   // chance a town person also knows someone in another town
  hamletSize: 12,
  hamletDegree: 5,
  farmSize: 30,
  farmDegree: 6,
  accomplice: true,  // a real person in good standing, paid to vouch for the farm
  accompliceLinks: 8,
  victims: 2,        // real people tricked into linking to a farm account
  griefer: true,     // a real person who answers wrong on purpose
  aiForHuman: true,  // a real person's account answered by an AI, on an honest phone
  growth: true,      // people join over time (week numbers below); off: everyone is there from week 0
  townJoin: [0, 10], // ordinary town people join in these weeks (roots are there from week 0)
  hamletJoin: [4, 12],
  farmJoin: [8, 16],
};

export const KIND_LABEL = {
  human: "Real person", bot: "Farm account", accomplice: "Paid accomplice",
  griefer: "Griefer", aiForHuman: "AI answering for a real person", victim: "Tricked into linking",
};

export function pairKey(a, b) { return a < b ? `${a}|${b}` : `${b}|${a}`; }

export function buildWorld(options = {}) {
  const o = { ...WORLD_DEFAULTS, ...options };
  const rng = makeRng(o.seed);
  const people = [];
  const byId = new Map();
  const adj = new Map();
  const linkType = new Map();

  const add = (group, kind, extra = {}) => {
    const p = { id: `${group}-${people.filter((x) => x.group === group).length + 1}`, group, kind, root: false, ...extra };
    people.push(p); byId.set(p.id, p); adj.set(p.id, new Set());
    return p;
  };
  const link = (a, b, type) => {
    if (a === b || adj.get(a).has(b)) return;
    adj.get(a).add(b); adj.get(b).add(a); linkType.set(pairKey(a, b), type);
  };
  // a connected group: a ring (so nobody is cut off) plus random links up to about `degree` each
  const community = (ids, degree, type) => {
    for (let i = 0; i < ids.length; i++) link(ids[i], ids[(i + 1) % ids.length], type);
    const p = Math.max(0, (degree - 2) / Math.max(1, ids.length - 1));
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (rng.chance(p)) link(ids[i], ids[j], type);
  };

  const towns = [];
  for (let t = 1; t <= o.towns; t++) {
    const ids = [];
    for (let i = 0; i < o.townSize; i++) ids.push(add(`town${t}`, "human", { root: i < o.rootsPerTown }).id);
    community(ids, o.townDegree, "real");
    towns.push(ids);
  }
  for (let t = 0; t < towns.length; t++) for (const id of towns[t]) {
    if (!rng.chance(o.crossTown)) continue;
    const other = towns[(t + 1 + rng.int(towns.length - 1)) % towns.length];
    link(id, rng.pick(other), "real");
  }

  // pick an ordinary (non-root, not yet special) person from a town
  const ordinary = (t) => {
    const pool = towns[t % towns.length].map((id) => byId.get(id)).filter((p) => !p.root && p.kind === "human" && !p.anchor);
    return rng.pick(pool);
  };

  const hamlet = [];
  for (let i = 0; i < o.hamletSize; i++) hamlet.push(add("hamlet", "human").id);
  community(hamlet, o.hamletDegree, "real");
  const outside = ordinary(0);
  outside.anchor = true;
  link(hamlet[0], outside.id, "real"); // the hamlet's single link out

  const farm = [];
  for (let i = 0; i < o.farmSize; i++) farm.push(add("farm", "bot").id);
  community(farm, o.farmDegree, "script");

  if (o.accomplice) {
    const a = ordinary(0);
    a.kind = "accomplice";
    const bots = [...farm].sort(() => rng() - 0.5).slice(0, o.accompliceLinks);
    for (const b of bots) link(a.id, b, "story");
  }
  for (let v = 0; v < o.victims; v++) {
    const p = ordinary(1);
    p.kind = "victim";
    link(p.id, rng.pick(farm), "fake");
  }
  if (o.griefer) ordinary(2).kind = "griefer";
  if (o.aiForHuman) ordinary(3).kind = "aiForHuman";

  // Join weeks, from their own random numbers so the network itself is the same with growth on or off.
  // A group's first member joins at the start of its range, so the hamlet's link out and the farm's
  // accomplice links appear with them.
  const jr = makeRng(o.seed * 31 + 7);
  const between = ([lo, hi]) => lo + jr.int(hi - lo + 1);
  for (const p of people) {
    if (!o.growth || p.root) { p.joined = 0; continue; }
    p.joined = between(p.group === "hamlet" ? o.hamletJoin : p.group === "farm" ? o.farmJoin : o.townJoin);
  }
  if (o.growth) { byId.get(hamlet[0]).joined = o.hamletJoin[0]; byId.get(farm[0]).joined = o.farmJoin[0]; }

  return { options: o, people, byId, adj, linkType };
}
