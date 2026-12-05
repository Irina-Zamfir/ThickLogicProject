// Claude client tests. No network: the SDK call is replaced by a stand-in.
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createClaudeLLM, DEFAULT_CLAUDE_EFFORT, DEFAULT_CLAUDE_MODEL, readClaudeKey, type CreateFn } from "../src/claude";
import { getDefaultLLM } from "../src/defaultLLM";
import { askJSON } from "../src/llm";

const FAKE_KEY = "test-claude-key-not-real-456";
type Reply = Awaited<ReturnType<CreateFn>>;
const text = (t: string, stop = "end_turn"): Reply => ({ content: [{ type: "thinking" }, { type: "text", text: t }], stop_reason: stop });

function standIn(reply: Reply | Error, delayMs = 0) {
  const calls: { params: Parameters<CreateFn>[0]; signal: AbortSignal }[] = [];
  const create: CreateFn = async (params, { signal }) => {
    calls.push({ params, signal });
    if (delayMs) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); });
      });
    }
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { create, calls };
}

describe("reading the Claude key", () => {
  test("ANTHROPIC_API_KEY first, then api_key", () => {
    expect(readClaudeKey({ ANTHROPIC_API_KEY: "a", api_key: "b" })).toBe("a");
    expect(readClaudeKey({ api_key: "b" })).toBe("b");
    expect(readClaudeKey({})).toBeUndefined();
  });
  test("no key: a clear error, before any call", () => {
    expect(() => createClaudeLLM({ env: {} })).toThrow(/No Claude key/);
  });
});

describe("Claude client", () => {
  test("sends model, system, prompt, effort and the refusal fallback; returns only the text", async () => {
    const { create, calls } = standIn(text('{"ok": true}'));
    const llm = createClaudeLLM({ create, env: {} });
    expect(await llm.complete({ system: "be strict", prompt: "judge this" })).toBe('{"ok": true}');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.params).toMatchObject({
      model: DEFAULT_CLAUDE_MODEL,
      system: "be strict",
      messages: [{ role: "user", content: "judge this" }],
      output_config: { effort: DEFAULT_CLAUDE_EFFORT },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    expect(calls[0]!.params).not.toHaveProperty("thinking"); // Opus 5.5 always thinks; sending "disabled" is a 400
  });

  test("model and effort can be changed with CLAUDE_MODEL / CLAUDE_EFFORT", async () => {
    const { create, calls } = standIn(text("x"));
    const llm = createClaudeLLM({ create, env: { CLAUDE_MODEL: "claude-haiku-5-5", CLAUDE_EFFORT: "low" } });
    await llm.complete({ system: "s", prompt: "p" });
    expect(llm.model).toBe("claude-haiku-5-5");
    expect(calls[0]!.params).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "low" } });
  });

  test("a refusal is an error, not an answer", async () => {
    const llm = createClaudeLLM({ create: standIn({ content: [], stop_reason: "refusal", stop_details: { category: "cyber" } }).create, env: {} });
    await expect(llm.complete({ system: "s", prompt: "p" })).rejects.toThrow(/declined.*cyber/);
  });

  test("a cut-off reply is an error", async () => {
    const llm = createClaudeLLM({ create: standIn(text('{"ok": tr', "max_tokens")).create, env: {} });
    await expect(llm.complete({ system: "s", prompt: "p" })).rejects.toThrow(/cut off/);
  });

  test("an empty reply is an error", async () => {
    const llm = createClaudeLLM({ create: standIn(text("  ")).create, env: {} });
    await expect(llm.complete({ system: "s", prompt: "p" })).rejects.toThrow(/empty reply/);
  });

  test("the key never appears in an error message", async () => {
    const llm = createClaudeLLM({ apiKey: FAKE_KEY, create: standIn(new Error(`401 invalid key ${FAKE_KEY}`)).create });
    const err = (await llm.complete({ system: "s", prompt: "p" }).then(() => null, (e: Error) => e))!;
    expect(err.message).toContain("[redacted]");
    expect(err.message).not.toContain(FAKE_KEY);
  });

  test("a slow call is cancelled at the timeout", async () => {
    const { create, calls } = standIn(text("late"), 500);
    const llm = createClaudeLLM({ create, env: {} });
    const started = Date.now();
    await expect(llm.complete({ system: "s", prompt: "p", timeoutMs: 30 })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(400);
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  test("works with askJSON end to end", async () => {
    const llm = createClaudeLLM({ create: standIn(text('{"ok": true}')).create, env: {} });
    expect(await askJSON(llm, { system: "s", prompt: "p" }, z.object({ ok: z.boolean() }))).toEqual({ ok: true });
  });
});

describe("the default AI switch with Claude", () => {
  test("VERIFICATION_LLM=claude picks Claude (no call when created)", () => {
    expect(getDefaultLLM({ VERIFICATION_LLM: "claude", ANTHROPIC_API_KEY: FAKE_KEY })).not.toBeNull();
  });
  test("a key in api_key alone doesn't switch anything on", () => {
    expect(getDefaultLLM({ api_key: FAKE_KEY })).toBeNull();
  });
});
