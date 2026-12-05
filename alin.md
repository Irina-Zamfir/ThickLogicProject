# Alin: the brain (LLM questions, scoring, trust graph)

## The goal, in one line
We're proving **what makes us human**: in 50 years AI can fake anything you say or do on a screen, but it can't fake **other people who remember you**. Our app lets a newcomer join a human-only network by answering questions together with someone who knows them in real life.

Full context is in [project-brief.md](project-brief.md). Read sections 2, 5 and 6 at least.

**Keep in mind:** the final product is a **demo video** (Raisa is making it). Your logic has to produce results that are *visibly* convincing on screen: a clear PASS for humans, a clear REJECT for the AI, and a graph where the fake cluster obviously lights up red.

## What you own
1. The **LLM endpoints**: generating questions and scoring answers.
2. The **trust graph**: SybilRank scoring + the network visualization.
3. The **demo data** that makes the video work.

Irina owns the screens and the real-time flow. She calls your endpoints; agree on the contract below first so she can mock it.

## Stack
- LLM endpoints as Next.js API routes in `/web/app/api/...` (TypeScript), using whichever LLM API key the team has.
- Graph scoring in Python + NetworkX in `/graph`, outputting a JSON file the web app reads.
- Graph visualization: a page in the web app (`/web/app/graph`) using vis.js, Cytoscape or D3.

## Part 1: Question generation, `POST /api/questions`
Input: relation (mother, coworker, roommate...) + community (Romanian).
Output: **5 fresh questions** mixing these levels:
- **culture:** "What's said at your family table before eating?"
- **history:** "What does grandma cook on Sundays?"
- **recent:** "What's the last thing you gossiped about together?"
- **perspective:** "Describe [newcomer] in 3 words." (a mother and a coworker should answer very differently)

Prompt rules: favour small, private, **unposted** details (smells, nicknames, mistakes, inside jokes) over things visible on social media. Questions must make sense for the given relation and be answerable in about 20 seconds.

## Part 2: Scoring, `POST /api/score` (the core idea)
For each question, both people gave 3 answers.
1. **AI baseline:** ask the LLM to *guess* the 3 most likely answers itself ("what does a Romanian grandma cook?").
2. **Semantic matching:** match A's answers to B's **by meaning**, not exact words ("sarmale" = "the cabbage rolls"). Use the LLM or embeddings.
3. **Rarity weighting:** a match the AI also guessed is **common** (low weight, it shows culture). A match the AI did *not* guess is **rare** (high weight, it shows a shared life).
4. **Verdict per question:**
   - 0 of 3 overlap → `fail` (no shared life)
   - 1–2 of 3 overlap, different wording → `human` (the human zone)
   - 3 of 3 identical words and order → `suspicious` (too perfect, coordination or the same AI)
5. **Overall pass:** start with a simple threshold (e.g. at least one rare match plus most questions in the human zone) and tune it on the demo data.

Bonus (only if there's time): **perspective score**. Check that "describe X" answers fit the relation (a mother is warm, a coworker is professional).

## Contract with Irina (agree on this, don't change it silently)
```ts
// POST /api/questions  { relation: string, community: string }
type Question = { id: string; text: string; level: "culture" | "history" | "recent" | "perspective" };
// → { questions: Question[] }   (5 questions)

// POST /api/score  { questions: Question[], relation: string,
//                    answersA: string[][], answersB: string[][] }   // [5][3]
type Match = { a: string; b: string; rarity: "common" | "rare"; weight: number };
type QuestionResult = { questionId: string; matches: Match[]; overlap: number;
                        verdict: "fail" | "human" | "suspicious" };
// → { results: QuestionResult[]; score: number; pass: boolean }
```

## Part 3: Trust graph (Sybil defense)
- **Build a demo network:** ~100 humans (a few roots, realistic clusters like families, friend groups and coworkers, many links between them) plus an **AI ring of ~20 accounts**: densely connected to each other but attached to the real network through **one bridge human**.
- **SybilRank** (`/graph/sybilrank.py`, ~50 lines): start trust at the roots, spread it with short random walks (about log(n) steps), normalize by node degree, rank everyone. The AI ring should land at the bottom.
- **Don't** use a hop-count check: the fake cluster reaches everyone through its bridge, so hop counts look normal.
- Output `graph.json`:
  ```json
  { "nodes": [{ "id": "u1", "label": "Ana", "type": "root|human|ai", "trust": 0.42, "flagged": false }],
    "edges": [{ "source": "u1", "target": "u2", "bridge": false }] }
  ```
- **Visualization page:** nodes coloured by trust (green = high, red = low), roots marked, **bridge edge highlighted in red**, flagged cluster circled. Add a button "Run trust scoring" that animates from the normal view to the flagged view. This is a key shot in the video.
- Message to show on screen: flagged accounts are **re-verified, not deleted** (real isolated communities can look like this too), and the bridge human **loses vouching rights**.

## Part 4: Demo data (in `/web/demo/`)
Raisa is filming two real people answering the questions. She'll give you their answers. Use them to make:
- `human-pair.json`: questions + both people's answers → must score **PASS** with at least one visible rare match.
- `ai-attempt.json`: same questions; the "AI" answers are the LLM's own guesses → matches only common answers → **REJECTED**.
- Cache the scoring results for these two files so the video never depends on a live LLM call.

## Defaults (unless the team decides otherwise)
- 3 vouches to become a member. 5 questions, 3 slots each. Community: Romanian.

## Done means
- `/api/questions` and `/api/score` return the agreed shapes.
- Human pair passes and the AI attempt fails, every time, in demo mode.
- The graph page clearly shows the AI ring flagged behind a red bridge.

## Don't spend time on
Scaling, real-time graph updates, perfect prompt tuning for every culture, any edge case that won't be in the video.
