// One small client for Ollama, Groq and OpenRouter: all three speak the OpenAI chat format.
// Asks for JSON, pulls the JSON out of the reply, checks it, and retries once if it doesn't parse.
// The "mock" provider calls the given mock function instead, so tests need no AI and no network.
import { currentEnv, roleConfig } from "./config.mjs";

export class LlmError extends Error {
  constructor(message, { status, retryAfter } = {}) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

/** The first {...} block in a reply (models sometimes wrap JSON in prose or ``` fences). */
export function extractJson(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{"), end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in the reply");
  return JSON.parse(s.slice(start, end + 1));
}

/**
 * Ask one role for JSON.
 *   role: "player" | "twin" | "judge"
 *   system, prompt: the messages
 *   validate(data): returns the cleaned data, or throws if it's wrong
 *   mock(): what the mock provider answers
 */
export async function chatJSON({ role, system, prompt, validate, mock, temperature = 0.7, timeoutMs, env, reasoning }) {
  const cfg = roleConfig(role, env);
  // local models on a CPU are slow, and Ollama may queue parallel calls: give them longer
  timeoutMs ??= Number((env ?? currentEnv()).TWIN_TIMEOUT) * 1000 || (cfg.provider === "ollama" ? 600_000 : 90_000);
  const started = Date.now();
  if (cfg.provider === "mock") return { data: validate(await mock()), ms: Date.now() - started, model: "mock" };
  if (cfg.problem) throw new LlmError(cfg.problem);

  const messages = [{ role: "system", content: system }, { role: "user", content: prompt }];
  let lastError, jsonMode = true;
  const opts = { temperature, timeoutMs, reasoning };
  for (let attempt = 0; attempt < 3; attempt++) {
    let content;
    try {
      content = await postWithWaits(cfg, messages, { ...opts, jsonMode });
    } catch (e) {
      // Groq checks JSON mode itself and answers 400 when the model's JSON was broken: try again without
      // JSON mode and pull the JSON out of the reply ourselves
      if (e.status === 400 && /(validate|generate) JSON|json_validate/i.test(e.message) && attempt < 2) { lastError = e; jsonMode = false; continue; }
      throw e;
    }
    try {
      return { data: validate(extractJson(content)), ms: Date.now() - started, model: cfg.model };
    } catch (e) {
      lastError = e;
      messages.push({ role: "assistant", content }, { role: "user", content: `That reply couldn't be used (${e.message}). Reply again with the JSON object only, exactly in the requested shape.` });
    }
  }
  throw new LlmError(`${role}: ${cfg.provider} gave an unusable reply 3 times (${lastError.message})`);
}

/** The models a provider offers with this key (GET /models). */
export async function listModels(role = "judge", env) {
  const cfg = roleConfig(role, env);
  if (cfg.provider === "mock") return ["mock"];
  const res = await fetch(`${cfg.base}/models`, { headers: cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new LlmError(`${cfg.provider}: couldn't list models (HTTP ${res.status})`, { status: res.status });
  return ((await res.json()).data ?? []).map((m) => m.id).sort();
}

// Free tiers limit requests and tokens per minute: on a 429 that asks for a short wait, wait and try again.
async function postWithWaits(cfg, messages, opts) {
  for (let tries = 0; ; tries++) {
    try {
      return await post(cfg, messages, opts);
    } catch (e) {
      const wait = Number(e.retryAfter) || (e.status === 429 ? 10 : 0);
      if (e.status !== 429 || tries >= 6 || wait > 65) throw e;
      await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
    }
  }
}

async function post(cfg, messages, { temperature, timeoutMs, reasoning, jsonMode = true }) {
  const headers = { "content-type": "application/json" };
  if (cfg.key) headers.authorization = `Bearer ${cfg.key}`;
  if (cfg.provider === "openrouter") headers["x-title"] = "Twin check (local test)";
  const body = { model: cfg.model, messages, temperature };
  if (jsonMode) body.response_format = { type: "json_object" };
  // gpt-oss models think before answering: little for the people and twins, more for the judge
  if (/gpt-oss/.test(cfg.model) && cfg.provider !== "ollama") body.reasoning_effort = reasoning ?? (cfg.role === "judge" ? "medium" : "low");
  // Qwen 3 thinks out loud: keep the thinking out of the reply on Groq
  if (/qwen3/.test(cfg.model) && cfg.provider === "groq") body.reasoning_format = "hidden";
  let res;
  try {
    res = await fetch(`${cfg.base}/chat/completions`, {
      method: "POST", headers, signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(body),
    });
  } catch (e) {
    const hint = cfg.provider === "ollama" ? " Is Ollama running (ollama serve) and the model pulled?" : "";
    throw new LlmError(`${cfg.provider}: couldn't reach ${cfg.base} (${e.name === "TimeoutError" ? "timed out" : e.message}).${hint}`);
  }
  if (!res.ok) {
    let detail = "";
    try { detail = String((await res.json())?.error?.message ?? "").replace(/\s*in organization `?org_[A-Za-z0-9]+`?/g, "").replace(/org_[A-Za-z0-9]+/g, "your organization"); } catch {}
    const retryAfter = res.headers.get("retry-after");
    const what = res.status === 429 ? "rate limit reached" : res.status === 401 ? "the key was refused" : res.status === 404 ? `model "${cfg.model}" not found` : `HTTP ${res.status}`;
    throw new LlmError(`${cfg.provider}: ${what}${detail ? ` (${detail.slice(0, 200)})` : ""}${retryAfter ? `, retry after ${retryAfter}s` : ""}`, { status: res.status, retryAfter });
  }
  const reply = await res.json();
  const content = reply?.choices?.[0]?.message?.content;
  if (!content) throw new LlmError(`${cfg.provider}: empty reply`);
  return content;
}
