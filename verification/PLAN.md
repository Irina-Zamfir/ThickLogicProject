# Verification: build plan

## Status (2026-12-05)
- [x] **Phase A** (A1-A6): done, all tests pass.
- [x] **Phase B** (B1-B5): done, all tests pass. All 5 fixtures give the expected outcome with the fake AI.
- [ ] **Phase C**: in progress. No real AI call has been made yet.
  - [x] C1: Gemini client (`src/gemini.ts`, model `gemini-3.8-flash`, change with `GEMINI_MODEL`). Off by default: only used when the server sets `VERIFICATION_LLM=gemini`. Key from `GEMINI_API_KEY`, falling back to `api_key`. Tested with a stand-in, no network.
  - [x] C1b: Claude client (`src/claude.ts`, model `claude-opus-5-5`, effort `medium`, server-side refusal fallback). Key from `ANTHROPIC_API_KEY`, falling back to `api_key`. Gemini reads only `GEMINI_API_KEY`, so a Claude key can never be sent to Google. Switch: `VERIFICATION_LLM=claude|gemini`.
  - [x] C2 (Claude, 2026-12-05): guesses for ro-grandparent-history-01 = sarmale, ciorbă, mămăligă, in 2.1 s. Saved in `cache/live/c2.json`. (Gemini attempts failed on Google's side: 503 overload, then a timeout.)
  - [x] C3: Claude wrote a valid grandparent set on the first try (8.1 s): right level mix, both-sides phrasing, private details, predictable guesses. `cache/live/c3.json`.
  - [x] C4: Claude judged the human pair: passed, score 21 (hand-written key: 24). Only difference: it refused "fed the geese" = "chased the geese" (different events), which is the strictness we want. `cache/live/c4.json`.
  - [x] C5: 5 fixtures x 3 runs, same outcome every run (12 AI calls; copy-paste never reaches the AI). Scores: human pair 21/21/21, misremember 10/10/10, strangers 2/2/2, AI attempt 2/2/3 (one run also paired "Tatal nostru" = "prayer", a common match, so no effect). `cache/live/c5.json`.
  - [ ] C6: save Claude's guesses for all 119 bank questions (~13 calls).

Run the tests with `npm test` (inside `verification/`): 270 tests, fully offline. Live tests (real Gemini calls) run only with `npm run test:live -- <file>`.

### Changes to tell Irina (extensions to backend-contract.md, nothing removed)
- `Question` has an extra field `answerType` (what kind of answers it expects).
- `ScoreResult` can carry `error: "scoring_unavailable"`: the AI couldn't judge, the outcome is `failed`, and the pair should be allowed to retry right away (no 24h block).
- `generateQuestions` takes optional `names: { newcomer, member }`. Without them, question texts keep `[NEWCOMER]` / `[MEMBER]`; fill them with `fillPlaceholders`.
- Bank questions keep their database ids (`ro-grandparent-history-01`); AI questions get `gen-1` ... `gen-5`.

Raisa's part (see [raisa.md](../raisa.md)): the questions and the algorithm that decides whether two people really share a life.

## Ground rules
- **No real AI calls until phase C.** Phases A and B run fully offline: the AI is replaced by a fake that returns scripted replies.
- **Then the AI is switched on slowly, one call at a time,** each step approved before the next, and only when everything else passes its tests.
- **`.env` is never read, edited or committed by the code tools.** The code reads the Gemini key from the environment, on the server only, in one place.
- **Every step ends with passing tests.** Nothing moves on with a red test.

## Where the code lives
Irina's `/web` app doesn't exist yet, so the code is a **standalone TypeScript module in `/verification`**, with no dependency on Next.js or the database. It's pure logic in and results out, matching the shared contract in [backend-contract.md](../backend-contract.md). Once `/web` exists, it moves to `/web/lib/verification/` (or `/web` imports it from here; we decide with Irina then).

```
verification/
  PLAN.md                 this file
  question-bank.json      master copy of the questions
  build_seed.py           JSON -> supabase/seeds/question_bank.sql
  package.json, tsconfig.json
  src/
    constants.ts          relation types, timings, thresholds
    types.ts              Question, Match, ScoreResult... (as in the contract)
    bank.ts               load the bank, fill names, pick 5 questions
    normalize.ts          clean answers (lowercase, no diacritics...)
    copyCheck.ts          identical-answers check
    score.ts              arithmetic: weights, verdicts, pass/fail, reasons
    prompts.ts            the text sent to the AI (pure functions, no calls)
    schemas.ts            the shape the AI must reply in (zod)
    llm.ts                LLM interface + fake LLM (Gemini client added in phase C)
    generateQuestions.ts  questions + guesses, with fallback to the bank
    scoreChallenge.ts     the full scoring pipeline
    index.ts              the two public functions
  tests/                  one test file per src file
  fixtures/               the 5 test cases
  cache/                  saved AI guesses and demo results (phase C)
```

---

## Phase A: offline foundations

### A1. Project setup
- `package.json` with TypeScript, `vitest` (tests) and `zod` (checking AI replies). No Gemini package yet.
- `npm test` runs all tests.
- **Done when:** an empty test passes.

### A2. Types and constants
- `types.ts`: `Level`, `Question`, `Match`, `QuestionResult`, `ScoreResult` exactly as in the contract, plus `AnswerType`.
- `constants.ts`: relation types, 5 questions, 3 slots, and the scoring thresholds as named values (common = 1, rare = 3, pass needs 3 human questions, 1 rare match, score ≥ 8).
- **Done when:** it compiles, and a test checks the relation list matches the database's allowed values.

### A3. Answer types in the bank
- Each question becomes `{ "text": "...", "answerType": "thing" }`, with type one of `trait`, `person`, `place`, `thing`, `event`, `phrase`.
- Update `build_seed.py` and the migration (new `answer_type` column), then regenerate the seed.
- **Done when:** a bank-check test passes. It checks that every question has a type, asks for 3 items, is at most 120 characters, uses only known placeholders, and that every relation has enough questions for each level.

### A4. Picking questions from the bank
- `fillPlaceholders(text, { newcomer, member })` replaces `[NEWCOMER]` and `[MEMBER]`.
- `pickFromBank(relation, kind, seed?)` picks 5 questions with no repeats:
  - join: 1 culture, 2 history, 1 recent, 1 perspective
  - re-verify: 1 history, 2 recent, 2 perspective
  - Pulls from the relation's own questions plus the any-relation ones. The optional seed makes it repeatable for tests.
- **Done when:** tests pass for every relation, both kinds: right mix, no duplicates, no leftover `[...]`.

### A5. Cleaning answers and the copy check
- `normalize("  Sărmăluțe ")` gives `"sarmalute"`: lowercase, trim, Romanian diacritics removed, spaces collapsed. Empty answers are dropped.
- `copyCheck(a, b)`: a question is `suspicious` if both people's 3 answers are identical and in the same order. The whole challenge is `suspicious` if 3 or more questions are.
- **Done when:** tests pass for diacritics, empty slots, the same answers in a different order (not suspicious), and identical answers (suspicious).

### A6. The scoring arithmetic
- Input: for each question, the matched pairs, each marked common or rare (in phase B this comes from the AI's reply).
- Output: weights, overlap, per-question verdict (`fail` / `human` / `suspicious`), total score, outcome, and plain-language `reasons`.
- **Done when:** tests cover every rule. That includes the edge cases: only common matches (fails: "culture alone isn't enough"), exactly at the threshold, and all questions empty.

---

## Phase B: the AI logic, with a fake AI

### B1. The LLM interface and the fake
- `interface LLM { json<T>(prompt, schema): Promise<T> }`.
- `FakeLLM` returns scripted replies and can pretend to fail: broken JSON, wrong shape, timeout.
- **Done when:** a test uses `FakeLLM`, and the fake records which prompts it received.

### B2. Prompts and reply shapes
- `prompts.ts`:
  - `buildGeneratePrompt(relation, community, kind, bankExamples)`: asks for 5 questions plus the AI's 3 guesses each.
  - `buildJudgePrompt(questions, answersA, answersB, aiGuesses)`: asks the AI to pair answers by meaning and mark which pairs it also guessed. It includes the matching rule for each answer type.
- `schemas.ts`: the exact JSON shape each reply must have.
- **Done when:** tests check that the prompts contain the rules, the relation and the answer-type rules, and that the schemas accept a good reply and refuse bad ones. Prompt snapshots are saved so changes show up in review.

### B3. `generateQuestions()` with fallback
- Ask the AI. Check the reply: 5 questions, the right mix, 3 guesses each, each question under 120 characters.
- Retry once on a bad reply. If it fails again, **fall back to the bank** (A4). If the guesses also fail, use empty guesses, so every match counts as rare.
- **Done when:** tests pass for a good reply, one bad reply then a good one, two bad replies (bank used), and a timeout (bank used).

### B4. `scoreChallenge()`, the full pipeline
- Clean the answers (A5), then run the copy check. If the whole challenge is suspicious, stop there with no AI call. Otherwise ask the AI to judge, check its reply, and run the arithmetic (A6).
- If the AI fails twice, return `failed` with the reason "could not score, please retry", so a broken AI never lets anyone in.
- **Done when:** tests pass with `FakeLLM` replies.

### B5. The 5 fixtures, offline
For `human-pair`, `ai-attempt`, `strangers`, `copy-paste` and `misremember`: questions, both people's answers, the AI's guesses, **plus a hand-written judge reply** standing in for the AI.
- **Done when:** all 5 give the expected outcome through the full pipeline with `FakeLLM`.

**At the end of phase B, everything works except the real AI.** That's the checkpoint before any API call.

---

## Phase C: switching on Gemini, slowly (each step approved first)

| step | what | calls |
|---|---|---|
| C1 | Add the Gemini client behind the same `LLM` interface. It reads the key from `GEMINI_API_KEY` (falling back to `api_key`), server-only. Live tests run only with `RUN_LIVE=1`. | 0 |
| C2 | One tiny call: the AI's guesses for **one** question. Check the reply parses. | 1 |
| C3 | One `generateQuestions` for grandparent. Read the questions together and judge them. | 1–2 |
| C4 | Judge **one** fixture (human-pair) with the real AI. Compare with the hand-written reply. | 1 |
| C5 | All 5 fixtures, 3 times each: same outcome every time? Adjust the prompt or thresholds if not. | 15 |
| C6 | Save the AI's guesses for all 119 bank questions to `cache/bank-guesses.json`, so the bank works as a full fallback with no live call. | ~13 (batched per relation) |
| C7 | Demo data: score the real answers from the filmed people and save the results to `cache/`, so the video never depends on a live call. | 2 |

Each step's results are reviewed before the next one runs.

---

## Decisions still open
- ~~Language~~: decided, **English**.
- **Re-verify mix:** 1 history, 2 recent, 2 perspective (proposed above).
- **Thresholds:** starting values above. They'll be tuned in C5.
- **Moving into `/web`:** copy or import, once Irina's app exists.
