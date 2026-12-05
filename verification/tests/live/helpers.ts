// Shared bits for live tests (real AI calls). Results are saved before any assertion,
// so a failing test still leaves a record in cache/live/.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { ScoreInput } from "../../src/types";

const OUT = new URL("../../cache/live/", import.meta.url);

export function saveLive(name: string, data: unknown): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(new URL(`${name}.json`, OUT), JSON.stringify({ at: new Date().toISOString(), ...(data as object) }, null, 2) + "\n");
}

export type Fixture = ScoreInput & {
  description: string;
  judgeReply: unknown | null;
  expected: { outcome: string; score: number; verdicts: string[]; aiCalls?: number };
};

export function loadFixtures(): [string, Fixture][] {
  const dir = new URL("../../fixtures/", import.meta.url);
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => [f.replace(".json", ""), JSON.parse(readFileSync(new URL(f, dir), "utf8")) as Fixture]);
}
