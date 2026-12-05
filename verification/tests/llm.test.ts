import { describe, expect, test } from "vitest";
import { z } from "zod";
import { getDefaultLLM } from "../src/defaultLLM";
import { askJSON, extractJson, FakeLLM, LLMError } from "../src/llm";

const schema = z.object({ ok: z.boolean() });
const req = { system: "sys", prompt: "give me ok" };

describe("FakeLLM (B1)", () => {
  test("returns scripted replies in order and records the prompts", async () => {
    const llm = new FakeLLM(["one", "two"]);
    expect(await llm.complete(req)).toBe("one");
    expect(await llm.complete({ ...req, prompt: "again" })).toBe("two");
    expect(llm.calls.map((c) => c.prompt)).toEqual(["give me ok", "again"]);
    await expect(llm.complete(req)).rejects.toThrow(/no scripted reply/);
  });
});

describe("the AI is off by default", () => {
  test("tests never run with the switch on", () => {
    expect(process.env.VERIFICATION_LLM).toBeUndefined();
    expect(getDefaultLLM()).toBeNull();
  });
});

describe("extractJson", () => {
  test.each([
    ['{"ok": true}', { ok: true }],
    ['```json\n{"ok": true}\n```', { ok: true }],
    ['Sure! Here it is: {"ok": false} Hope this helps.', { ok: false }],
  ])("%j", (text, expected) => {
    expect(extractJson(text)).toEqual(expected);
  });
  test("throws when there is no JSON", () => {
    expect(() => extractJson("no json here")).toThrow();
  });
});

describe("askJSON", () => {
  test("good reply on the first try: one call", async () => {
    const llm = new FakeLLM(['{"ok": true}']);
    expect(await askJSON(llm, req, schema)).toEqual({ ok: true });
    expect(llm.calls).toHaveLength(1);
  });

  test("bad reply, then good: retries once with the problem explained", async () => {
    const llm = new FakeLLM(['{"ok": "yes"}', '{"ok": true}']);
    expect(await askJSON(llm, req, schema)).toEqual({ ok: true });
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]!.prompt).toMatch(/last reply was rejected: ok:/);
  });

  test("two bad replies: gives up with invalid_reply", async () => {
    const llm = new FakeLLM(["not json", "still not json"]);
    await expect(askJSON(llm, req, schema)).rejects.toMatchObject({ kind: "invalid_reply" });
  });

  test("timeout: no retry", async () => {
    const llm = new FakeLLM([{ delayMs: 200, reply: '{"ok": true}' }]);
    const err = await askJSON(llm, { ...req, timeoutMs: 20 }, schema).catch((e) => e);
    expect(err).toBeInstanceOf(LLMError);
    expect(err.kind).toBe("timeout");
    expect(llm.calls).toHaveLength(1);
  });

  test("call error (e.g. network): no retry", async () => {
    const llm = new FakeLLM([new Error("network down")]);
    await expect(askJSON(llm, req, schema)).rejects.toMatchObject({ kind: "call_failed" });
    expect(llm.calls).toHaveLength(1);
  });
});
