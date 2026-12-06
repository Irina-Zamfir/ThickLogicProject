// Which AI answers for each role, from twin/.env (git-ignored; see twin/.env.example).
// Roles: player (simulates the people answering), twin (guesses from phone data), judge (decides matches).
// Keys are read here and never printed or sent to the page.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const ENV_FILE = new URL("../.env", import.meta.url);
const ROOT_ENV = new URL("../../.env", import.meta.url); // the project's own .env: only the AI keys are taken from it
const ROOT_KEYS = ["GROQ_API_KEY", "OPENROUTER_API_KEY"];
const read = (f) => (existsSync(f) ? parseEnv(readFileSync(f, "utf8")) : {});
const filled = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => String(v ?? "").trim() !== ""));

/** twin/.env, read fresh each time (so edits apply without a restart), over the AI keys in the project's .env;
 *  real environment variables win. Empty values ("GROQ_API_KEY=") count as not set. */
export function currentEnv() {
  const root = filled(read(ROOT_ENV)), keys = Object.fromEntries(ROOT_KEYS.filter((k) => root[k]).map((k) => [k, root[k]]));
  return { ...keys, ...filled(read(ENV_FILE)), ...filled(process.env) };
}

export const PROVIDERS = {
  mock: { label: "Mock (no AI, for testing the plumbing)", needsKey: false, defaultModel: "mock" },
  ollama: { label: "Ollama (on this computer)", needsKey: false, defaultModel: "qwen3:4b-instruct", base: (env) => `${(env.OLLAMA_URL ||"http://localhost:11434").replace(/\/$/, "")}/v1` },
  groq: { label: "Groq", needsKey: true, keyVar: "GROQ_API_KEY", defaultModel: "openai/gpt-oss-120b", base: () => "https://api.groq.com/openai/v1" },
  openrouter: { label: "OpenRouter", needsKey: true, keyVar: "OPENROUTER_API_KEY", defaultModel: null, base: () => "https://openrouter.ai/api/v1" },
};

export const ROLES = ["player", "twin", "judge"];

/** The provider, model and key for one role. Per-role settings override the shared ones. */
export function roleConfig(role, env = currentEnv()) {
  const up = role.toUpperCase();
  const provider = (env[`TWIN_${up}_PROVIDER`] || env.TWIN_PROVIDER || "mock").toLowerCase();
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown provider "${provider}" for ${role}. Use one of: ${Object.keys(PROVIDERS).join(", ")}`);
  const model = env[`TWIN_${up}_MODEL`] || (env[`TWIN_${up}_PROVIDER`] ? null : env.TWIN_MODEL) || p.defaultModel;
  const key = p.keyVar ? env[p.keyVar] : undefined;
  return { role, provider, label: p.label, model, key, base: p.base?.(env), problem: problemWith(provider, p, model, key) };
}

function problemWith(provider, p, model, key) {
  if (!model) return `Set TWIN_MODEL (or the role's model) in twin/.env: ${provider} has no default model`;
  if (p.needsKey && !key) return `Set ${p.keyVar} in twin/.env (or the project's .env)`;
  return null;
}

/** What the page and the CLI may show: no keys, only whether one is set. */
export function publicConfig(env = currentEnv()) {
  return Object.fromEntries(ROLES.map((r) => {
    const c = roleConfig(r, env);
    return [r, { provider: c.provider, label: c.label, model: c.model, hasKey: Boolean(c.key), problem: c.problem }];
  }));
}
