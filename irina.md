# Irina: the challenge app (frontend + real-time flow)

## The goal, in one line
We're proving **what makes us human**: in 50 years AI can fake anything you say or do on a screen, but it can't fake **other people who remember you**. Our app lets a newcomer join a human-only network by answering questions together with someone who knows them in real life.

Full context is in [project-brief.md](project-brief.md). Read sections 2, 4 and 5 at least.

**Keep in mind:** the final product is a **demo video** (Raisa is making it). Everything you build is judged by how it looks on screen. A polished, reliable flow beats extra features.

## What you own
The whole user-facing flow of the **paired challenge**: the screens people tap through on their phones.
Alin owns the "brain" (LLM questions, scoring, trust graph). You call his endpoints; until they're ready, use the mock data below so you're never blocked.

## Stack
- Next.js (React) + TypeScript, mobile-first (the video shows phones).
- Supabase: database + Realtime (for the synced timer and pairing).
- Put the app in `/web`. Alin adds his API routes in `/web/app/api/...` and his Python in `/graph`.

## Screens to build (in this order)
1. **Landing:** project name, one-line pitch, "Join" and "I'm a member" buttons.
2. **Join request:** newcomer enters an existing member's ID + picks a relation (mother, father, sibling, cousin, friend, coworker, roommate, teacher, other).
3. **Member notification:** member sees "Ana wants you to vouch for her as your *daughter*" → Accept.
4. **Waiting room:** both connected, short countdown "3, 2, 1", then both start at the same moment.
5. **Question screen** (×5):
   - Question text, big and readable.
   - **3 answer slots** per question.
   - **Timer ~20s** per question, visible (progress bar/ring). Auto-advances when time runs out.
   - Both phones must show the same question at the same time (Supabase Realtime channel per challenge).
6. **Results screen:** the most important screen in the video.
   - Per question: your 3 answers next to their 3 answers, with **matches connected/highlighted**.
   - Colour by rarity: **common match** (e.g. "sarmale", grey/low weight) vs **rare match** (e.g. "burnt plum dumplings", gold/high weight).
   - Verdict per question: *no shared life* / *human zone* / *too perfect*.
   - Overall: **PASS** ("Vouch confirmed: 1 of 3") or **REJECTED**.
7. **Profile/status:** "Vouches: 1/3", list of who vouched for you.

## Demo mode (must have)
Raisa needs to record this reliably. Add a `?demo=1` mode (or a toggle) that:
- Uses **fixed questions** and **pre-filled answers** loaded from `/web/demo/*.json` (Raisa will give you the real answers from the people she films).
- Has two scripted runs: **human pair → PASS** and **AI tries to join → REJECTED** (matches only the common answers, misses the rare ones).
- Still shows the timer and animations so it looks live.

## Contract with Alin (agree on this, don't change it silently)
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
Until Alin's endpoints exist, return hard-coded responses of this exact shape.

## Database (Supabase), minimum
- `users` (id, name, is_root, vouch_count, can_vouch)
- `challenges` (id, newcomer_id, member_id, relation, status, questions json, created_at)
- `answers` (challenge_id, user_id, question_id, answers text[])
- `vouches` (from_id, to_id, challenge_id)

Privacy point for the pitch: after scoring, **delete the answers** and keep only the score.

## Defaults (unless the team decides otherwise)
- 3 vouches to become a member. Roots can add people directly.
- 5 questions, 3 slots each, 20 seconds per question.
- Community: Romanian.

## Done means
- Two phones (or two browser windows) can run a full challenge in sync and see the results.
- Demo mode plays both scripted runs without errors.
- Looks good on a phone screen: big text, clear colours, smooth transitions.

## Don't spend time on
Real auth, password reset, settings, desktop layouts, edge cases nobody will see in the video.
