// The end-of-year gateway answers over many random worlds. Used as a module worker by stage.html, so the
// slide can count all of them without freezing the animation, and by test.mjs.
import { buildWorld } from "./world.mjs";
import { simulate } from "./sim.mjs";
import { band, endOfYear } from "./trust.mjs";

/** Counts, per side (real / cheat / fake): accounts, each risk band, under review, removed. */
export function tallyWorld(seed, into = {}) {
  const world = buildWorld({ seed });
  for (const x of endOfYear(world, simulate(world))) {
    const t = (into[x.side] ??= { n: 0, low: 0, medium: 0, high: 0, review: 0, removed: 0 });
    t.n++; t[band(x.v.risk)]++;
    if (x.v.review) t.review++;
    if (x.v.removed) t.removed++;
  }
  return into;
}

// As a worker: {seeds: [..]} in, a {done, total, tally} message after each world.
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    const tally = {};
    data.seeds.forEach((seed, i) => { tallyWorld(seed, tally); self.postMessage({ done: i + 1, total: data.seeds.length, tally }); });
  };
}
