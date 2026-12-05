# Project brief: proving humanity through lived experience (hackathon)

## 1. Context
Hackathon theme: explore the frontier between AI and human intelligence 50 years from now, when AI can think, create, communicate and imitate human behavior. The project must propose **what makes us human**.

## 2. Core thesis
- In 50 years, nothing a person *says or does on screen* will prove they're human. AI will pass every content-based test (writing, emotion, culture, voice, face).
- AI can know everything *about* a culture, but it hasn't *lived* in one, and **nobody remembers it**.
- **What makes us human = lived experience + community + culture.** The only proof that survives is **other humans who share your memories**.
- Pitch lines: "Being human means being known by others, not just knowing things." / "Messy enough to be human, similar enough to be connected." / "AI can imitate a Romanian, but nobody's grandma raised it."

## 3. Why content-only tests fail (research background)
- Grounding: AI learns symbols, not experience (Harnad 1990; Bender & Koller 2020).
- Hallucination is structurally inevitable (Xu et al. 2024, arXiv 2401.11817).
- LLMs skew WEIRD/Western on culture (Atari et al. "Which Humans?" 2023; Tao et al. 2024, PNAS Nexus). Prompting "answer as a Romanian" helps, but yields a stereotypical *average* person.
- AI-text detectors are unreliable and biased against non-native writers (OpenAI withdrew its detector in 2023; Liang et al. 2023).
- Conclusion: a future AI can fake diverse personas, emotional "leaks" and vagueness. So verification must rely on **relationships**, not content.

## 4. The system: a web of trust

### 4.1 Tiers
- **Roots:** people the developer verifies personally in real life. Always treated as human. They can add a person **on their own**.
- **Members:** everyone else. To join, they need **2 to 4 vouches** from existing members (exact number to be decided).
- Safeguard: roots stay permanently *human*, but lose the **right to add people** if their additions keep getting flagged.

### 4.2 Joining flow
1. The newcomer enters the ID of an existing member and the **relation** (mother, cousin, coworker, dorm roommate...).
2. The member gets a notification and accepts the challenge.
3. Both get the **same 5 questions**, answered **separately, at the same time, with a timer** (about 15 to 20 seconds per question), so they can't coordinate.
4. Questions are **generated fresh by an LLM** every time, based on the relation and the community, so nothing can be prepared.
5. Each question has **3 answer slots** per person.
6. The system scores the match (section 5). If it passes, the member confirms. Repeat with other members until the vouch count is reached.
7. After joining, the person can vouch for others.

### 4.3 Question design (mix 3 levels)
- **Culture (community):** "What's said at your family table before eating?" / local sayings, local words.
- **Shared history (relation):** "What does grandma cook?" / "What did the teacher call the class clown?"
- **Recent and private:** "What's the last thing you gossiped about together?" This is fresh and unposted, so no AI training data contains it.
- **Perspective questions:** "How would you describe X?" A mother and a coworker should answer very differently. The pattern should be consistent across all of a person's vouchers, and a fake identity is hard to keep consistent from many angles.
- Favor small, private, unposted details (smells, nicknames, mistakes) over things visible on social media.

## 5. Scoring: "similar but messy"
For each question, compare the 3 + 3 answers **by meaning** (LLM or embeddings; "sarmale" matches "the cabbage rolls"):
- **0 of 3 overlap:** no shared life. Fail.
- **1 or 2 of 3 overlap, different wording:** real people remembering different parts of the same thing. Pass (the human zone).
- **3 of 3, identical words and order:** too perfect, which suggests coordination or the same AI. Suspicious.

**Rarity weighting (key mechanic):**
- Before scoring, ask an LLM to *guess* the answers itself (e.g. "what does a Romanian grandma cook?").
- A match on a guessable answer ("sarmale") counts little. That's **culture**: it shows you belong to the community.
- A match on an unguessable answer ("the burnt plum dumplings she made every August") counts a lot. That's **lived experience**: it shows a shared life.
- Both count, rare ones much more. This puts the thesis into one score.

**Perspective score:** answers to "describe X" should differ by relation in a plausible way (a mother is warm and childhood-focused, a coworker is professional).

## 6. Removing suspicious accounts (Sybil defense)
- Insight: if an AI gets in and adds many more, they form a cluster with **many links to each other** but **few links to real humans** (a narrow bridge, or "attack edges").
- This is an established research area: **SybilGuard** (SIGCOMM 2006), **SybilRank** (NSDI 2012).
- **Don't use a hop-count check** ("can't reach someone in 10 hops"). A fake cluster reaches anyone through its bridge human, so the hop count looks normal.
- **Use random-walk trust (SybilRank-style):** start short random walks from the roots. Real people receive a lot of trust, while a cluster behind a narrow bridge receives very little. Rank everyone by trust, and the bottom group is suspicious. About 50 lines with NetworkX.
- **Flag and re-verify, don't auto-remove.** Real isolated communities (a remote village, a new immigrant group) also look like narrow bridges.
- **Punish the bridge:** members who vouched for a confirmed fake cluster lose vouching rights. That makes collusion costly.
- Other limits: cap invites per person, require multiple vouchers.

## 7. Known weak spots (name these in the pitch)
- **Privacy:** answers are personal (family, gossip). Delete answers after scoring and keep only the scores.
- **Exclusion:** lonely people, migrants and newcomers have weak networks. Is that "less human"? Address it openly; possible angle: loneliness as a loss of humanity, and the network as a reason to connect.
- **Real humans misremember:** accept partial matches. Disagreement is a human signal.
- **AI fed someone's social media:** counter with private, unposted, recent questions.
- **Collusion:** a timer, fresh questions and voucher penalties make it costly, not impossible.
- **Centralized roots:** fine for a demo. A real version needs several independent roots.
- **Small graph at the hackathon:** graph checks need scale, so use a pre-built demo network.

## 8. Suggested tech stack (MVP, a weekend)
- Frontend: web app (React/Next.js) or mobile web.
- Backend/DB: Supabase or Firebase (users, IDs, relations, vouches, invites).
- Real time: WebSockets/Supabase Realtime for the synced timer and paired questions.
- LLM calls: (1) generate questions from relation and community, (2) generate the "AI guess" baseline for rarity, (3) score semantic matches and perspective differences.
- Graph: NetworkX (Python) for random-walk trust scoring, and a graph visualization (e.g. vis.js, Cytoscape, D3).

## 9. Demo plan
1. Two people on stage, separate phones, facing away: a live paired challenge where they show "messy but similar" answers and pass.
2. An AI tries to join: it matches only the common, guessable answers, fails on the rare ones, and gets rejected.
3. Live network graph: a pre-built network (~100 humans) plus an "AI ring" (~20 accounts) attached through one human. Trust scoring lights up the narrow bridge in red and the cluster gets flagged.
4. Close: "In 50 years you won't prove you're human with a password or your face. You'll prove it by having people who remember you."

## 10. Open decisions
- What does membership **give** people (a human-only chat, voting, a forum, access)? Judges will ask why the network exists.
- Exact vouch count (2, 3 or 4) and pass thresholds.
- Live demo vs recorded flow.
- Which culture(s) to seed questions for (Romanian first; add more for an international audience).
- Project name.
