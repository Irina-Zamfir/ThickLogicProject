// Gemini client tests. No network: the SDK call is replaced by a stand-in.
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { getDefaultLLM } from "../src/defaultLLM";
import { createGeminiLLM, DEFAULT_GEMINI_MODEL, readGeminiKey, type GenerateFn } from "../src/gemini";
import { askJSON } from "../src/llm";

const FAKE_KEY = "test-key-not-real-123";

function standIn(reply: { text?: string } | Error, delayMs = 0) {
  const calls: Parameters<GenerateFn>[0][] = [];
  const generate: GenerateFn = async (params) => {
    calls.push(params);
    if (delayMs) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        params.config.abortSignal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); });
      });
    }
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { generate, calls };
}

describe("reading the key (C1)", () => {
  test("only GEMINI_API_KEY: never the generic api_key (it may be another provider's key)", () => {
    expect(readGeminiKey({ GEMINI_API_KEY: "a", api_key: "b" })).toBe("a");
    expect(readGeminiKey({ api_key: "b" })).toBeUndefined();
    expect(readGeminiKey({ GEMINI_API_KEY: "  " })).toBeUndefined();
    expect(() => createGeminiLLM({ env: { api_key: "claude-key" } })).toThrow(/No Gemini key/);
  });

  test("no key: a clear error, before any call", () => {
    expect(() => createGeminiLLM({ env: {} })).toThrow(/No Gemini key/);
  });
});

describe("Gemini client (C1)", () => {
  test("sends the system prompt, the prompt, JSON mode and the model; returns the text", async () => {
    const { generate, calls } = standIn({ text: '{"ok": true}' });
    const llm = createGeminiLLM({ generate, env: {} });
    expect(await llm.complete({ system: "be strict", prompt: "judge this" })).toBe('{"ok": true}');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      model: DEFAULT_GEMINI_MODEL,
      contents: "judge this",
      config: { systemInstruction: "be strict", responseMimeType: "application/json" },
    });
  });

  test("model can be changed with GEMINI_MODEL", () => {
    expect(createGeminiLLM({ generate: standIn({ text: "x" }).generate, env: { GEMINI_MODEL: "gemini-other" } }).model).toBe("gemini-other");
  });

  test("empty reply is an error", async () => {
    const llm = createGeminiLLM({ generate: standIn({ text: "" }).generate, env: {} });
    await expect(llm.complete({ system: "s", prompt: "p" })).rejects.toThrow(/empty reply/);
  });

  test("the key never appears in an error message", async () => {
    const leaky = new Error(`403 for request with key ${FAKE_KEY}`);
    const llm = createGeminiLLM({ apiKey: FAKE_KEY, generate: standIn(leaky).generate });
    const err = (await llm.complete({ system: "s", prompt: "p" }).then(() => null, (e: Error) => e))!;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("[redacted]");
    expect(err.message).not.toContain(FAKE_KEY);
  });

  test("a slow call is cancelled at the timeout", async () => {
    const { generate, calls } = standIn({ text: "late" }, 500);
    const llm = createGeminiLLM({ generate, env: {} });
    const started = Date.now();
    await expect(llm.complete({ system: "s", prompt: "p", timeoutMs: 30 })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(400);
    expect(calls[0]!.config.abortSignal.aborted).toBe(true);
  });

  test("works with askJSON end to end", async () => {
    const llm = createGeminiLLM({ generate: standIn({ text: '```json\n{"ok": true}\n```' }).generate, env: {} });
    expect(await askJSON(llm, { system: "s", prompt: "p" }, z.object({ ok: z.boolean() }))).toEqual({ ok: true });
  });
});

describe("the default AI switch (C1)", () => {
  test("off unless VERIFICATION_LLM is set", () => {
    expect(getDefaultLLM({})).toBeNull();
    expect(getDefaultLLM({ VERIFICATION_LLM: "off", GEMINI_API_KEY: FAKE_KEY })).toBeNull();
  });
  test("on with the switch and a key (creating the client makes no call)", () => {
    const llm = getDefaultLLM({ VERIFICATION_LLM: "gemini", GEMINI_API_KEY: FAKE_KEY });
    expect(llm).not.toBeNull();
  });
  test("switch on but no key: clear error", () => {
    expect(() => getDefaultLLM({ VERIFICATION_LLM: "gemini" })).toThrow(/No Gemini key/);
  });
});
