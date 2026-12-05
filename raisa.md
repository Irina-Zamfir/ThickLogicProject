# Raisa: questions and the verification algorithm

**Read [backend-contract.md](backend-contract.md) first.** It holds the tables, constants and the functions the three of us call in each other's code. Background: [project-brief.md](project-brief.md), sections 3, 4.3 and 5.

## The goal
We're proving **what makes us human**: AI can fake anything on a screen, but not other people who remember you. You build the **test itself**: the questions two people answer together, and the algorithm that decides whether they really share a life.

The whole thesis lives in your score:
- **Culture** (answers the AI could guess, like "sarmale") counts a little: it shows you belong to a community.
- **Lived experience** (answers the AI could *not* guess, like "the burnt plum dumplings every August") counts a lot: it shows a shared life.
- Real people **remember differently**: some overlap with different words is the human zone. A perfect identical match is suspicious.

Your code is pure logic: it takes questions and answers in and returns results. You don't touch the database. Irina's code calls yours.

After the backend, you'll do the frontend. Your results screen (matches, common vs rare) will be the key shot of the demo video, so keep `reasons` and `matches` easy to show.

## What you own
- The question bank for each relation (`/web/lib/verification/question-bank.json`)
- `generateQuestions()`: fresh LLM questions plus the AI's guesses
- `scoreChallenge()`: semantic matching, rarity weighting, verdicts, pass/fail
- `callLLM()` in `/web/lib/llm.ts`, the one place that talks to the LLM API
- Test fixtures and the demo answers

---

## Step 1: `callLLM()` (small, do it first)
`/web/lib/llm.ts`:
```ts
callLLM<T>(opts: { system: string; prompt: string; json: true; schemaHint: string;
                   temperature?: number; timeoutMs?: number }): Promise<T>
```
- One provider, one API key from `.env.local`. Keeping every call behind this one function means we can switch providers in one place.
- Ask for **JSON only**, parse it, and validate it (zod is easiest). If parsing fails, retry once with "Your last reply was not valid JSON", then throw.
- Default timeout 15s. Log the prompt and response in dev only.

## Step 2: Question bank (the fallback, and what the demo uses)
`/web/lib/verification/question-bank.json` (for now in `/verification/question-bank.json` at the repo root, until Irina has created `/web`):
```json
{
  "romanian": {
    "_any": {
      "culture": ["Name 3 things your family says or does before eating.", "..."]
    },
    "grandparent": {
      "history": ["Name 3 dishes your grandparent always made.", "..."],
      "recent": ["Name 3 things you talked about the last time you visited.", "..."],
      "perspective": ["Describe [NEWCOMER] as a child in 3 words.", "..."]
    },
    "roommate": { "...": [] }
  }
}
```
Rules for every question:
- It asks for **3 short items** ("Name 3…", "List 3…", "3 words that…"), because each person has 3 answer slots.
- Answerable in **20 seconds**, with each answer 1–4 words.
- Not yes/no, not about facts that are on social media (birthdays, schools, cities), not hurtful.
- Favour **small, private, unposted** details: smells, nicknames, inside jokes, mistakes, objects in a room, what someone always says.
- `[NEWCOMER]` is replaced with the newcomer's name and `[MEMBER]` with the member's name. Both people answer the same question, so phrase it about the shared life and make it work from both sides ("Name 3 dishes always on the table at [MEMBER]'s house", not "your grandmother's dishes").

Write **at least 2 per level** for each relation type in the contract, plus 5 `_any` culture questions. Start with: grandparent, mother, father, sibling, friend, roommate, coworker. Those cover the demo.

## Step 3: `generateQuestions()`
Pick a mix of **1 culture + 2 history + 1 recent + 1 perspective**.

**LLM prompt (one call):**
- System: you write verification questions for a human-only network. Explain why we want private, unposted, specific details.
- Input: relation, community, the bank questions for that relation as style examples, the rules from step 2, and the required level mix.
- **In the same call**, ask for the AI's own 3 most likely answers to each question, as if it were a typical person of that community. These are the `aiGuesses` and must be your honest best guesses, the most predictable answers.
- Output JSON:
  ```json
  { "questions": [{ "id": "q1", "text": "...", "level": "history" }],
    "aiGuesses": [["sarmale", "ciorbă", "cozonac"], ...] }
  ```

**Validate the output:** exactly 5 questions, the level mix is right, each text is under 120 characters and asks for 3 items, and each question has exactly 3 guesses. If it fails twice or times out, **fall back to the bank**: pick random bank questions with the right mix, then make one small LLM call just for the guesses. If that fails too, return empty guesses `["","",""]`, which means every match will count as rare (acceptable).

`kind = "reverify"`: same function, but lean harder on `recent` and `perspective` (2 each). A fake that slipped in once would have to fake fresh, private details again.

## Step 4: `scoreChallenge()` (the core)
Score all 5 questions in **one LLM call** (fast and cheap), then do the arithmetic in code.

### 4a. Normalize (in code)
Lowercase, trim, strip Romanian diacritics (ă→a, â/î→i, ș→s, ț→t), collapse spaces, and drop empty answers.

### 4b. Exact-copy check (in code, before any LLM)
- If for a question both people's 3 normalized answers are **identical and in the same order**, that question's verdict is `suspicious`.
- If **3 or more of the 5 questions** are suspicious, the outcome is `suspicious` (coordination, or both are the same AI). Skip the LLM.

### 4c. Semantic matching + rarity (one LLM call)
Input per question: question text, A's answers, B's answers, the AI's guesses. Ask the LLM to:
1. Pair answers from A and B that refer to **the same thing** ("sarmale" = "cabbage rolls"; "the green bike" = "Andrei's old bike"). Each answer can be used in at most one pair. Answers that are only loosely related don't pair ("food" ≠ "sarmale").
2. For each pair, say whether it also matches any AI guess. If it does, rarity is `common`; if not, `rare`.

Output JSON per question: `{ "pairs": [{ "a": "...", "b": "...", "matchesAiGuess": true }] }`.
Set temperature to 0 so the same answers always score the same.

### 4d. Arithmetic (in code)
- weight: `common = 1`, `rare = 3`.
- overlap = number of pairs (0–3).
- Per question verdict: `overlap === 0` → `fail`; `1–3` with different wording → `human`; already `suspicious` from 4b stays suspicious.
- `score` = sum of weights over all questions (max 45).
- **Outcome `passed` when all of these hold:**
  - at least **3 of 5** questions are `human`
  - at least **1 rare match** in total (culture alone is not enough: an AI knows the culture)
  - `score >= 8`
- Otherwise `failed`. `reasons[]` explains in plain words, e.g. `"Only common answers matched: no shared memories found"`. Alin's notifications show these to users, and you will show them in the frontend later.

These thresholds are starting values: **tune them on the fixtures in step 5** and keep them as named constants at the top of the file.

### 4e. Perspective check (bonus, only if there's time)
For the `perspective` question, ask the LLM whether B's description of A is plausible for the relation (a mother is warm and remembers childhood; a coworker is professional). Score 0–1 and add it to `reasons`. Don't let it decide pass/fail yet.

## Step 5: Fixtures and tests
`/web/lib/verification/fixtures/`, each file holding questions, aiGuesses, answersA, answersB and the expected outcome:

| file | what it is | expected |
|---|---|---|
| `human-pair.json` | two real people who know each other (ask friends or family to really answer) | `passed`, with ≥1 rare match |
| `ai-attempt.json` | B's answers are the LLM's own guesses | `failed`: only common matches |
| `strangers.json` | two people who don't know each other, same culture | `failed` |
| `copy-paste.json` | identical answers, same order | `suspicious` |
| `misremember.json` | real pair with only 1 overlap on some questions | `passed` (disagreement is human) |

`npm run test:verify` runs every fixture through `scoreChallenge` **3 times** and checks that the outcome matches every time. LLM randomness must not flip the result. If it does, tighten the prompt or the thresholds.

## Step 6: Demo data
You are filming two real people answering. Once you have their real answers:
- Make `/web/demo/human-pair.json` and `/web/demo/ai-attempt.json` from them.
- Run them through scoring and **save the results** (`*.result.json`), so the recorded demo never depends on a live LLM call.
- The human pair must show a visible **rare** match (the money shot), and the AI must visibly match only the common ones.

---

## Done means
- `generateQuestions` returns valid questions plus guesses for every relation type, and falls back to the bank when the LLM fails.
- `scoreChallenge` returns the contract shape, and all 5 fixtures give the expected outcome 3 runs out of 3.
- Each call takes under about 8s.

## Don't spend time on
Embeddings infrastructure (the LLM judge is enough), cultures other than Romanian (one more only if everything else works), perfect prompts for every relation type.
