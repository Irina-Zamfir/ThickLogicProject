# /twin: Twin check (Alin's side project)

A separate prototype of the design in `alin.md` ("Next, on the side"). It copies the Memory Pairs look, but no code from the rest of the repo, and nothing here is used by the app.

```bash
node twin/server.mjs         # the page: http://localhost:8790, and the demo you can play: http://localhost:8790/demo
node twin/sim.mjs 50         # every scenario on 50 random worlds
node twin/sim.mjs 50 k=15    # override any number in core/score.mjs or core/sim.mjs
node --test twin/test.mjs    # the tests
node twin/check.mjs          # live checks with AI models (below)
```
No dependencies, Node 22+ (Node 20.12+ for `twin/.env`). The simulation models answers with probabilities. The live checks let AI models play the people, the twins and the judge.

## Live checks: AI plays the people
One bond check, for real: two made-up people (`live/personas.json`) answer 5 questions from the Memory Pairs question bank. Each person's twin guesses their answers from their phone data only. A judge model then decides which answers match. That is 5 AI calls per check.

Each role only gets what it would really have:

| who | what the model sees |
|---|---|
| a real person | their own memories of the relationship |
| an AI on their phone | the person's phone data, not their memories |
| a stranger | their own life and the partner's public posts |
| a farm phone | the operator's shared script |
| the twin | the person's phone data |

The scenarios are friends, family, coworkers and siblings, which should pass, and agent, agent-sibling, strangers and farm, which should fail. Everything is in English: models answer worse in Romanian.

```bash
node twin/check.mjs                  # scenarios, and which AI answers each role
node twin/check.mjs friends          # one check, question by question
node twin/check.mjs agent --times 3
node twin/check.mjs measure 3        # every scenario 3 times: measures a, b, c, d
```
`measure` prints the rates it saw and a command to rerun the simulation with them (`node twin/sim.mjs 50 a=.. b=.. c=.. d=..`). The page has a **Live check** panel too, served by `node twin/server.mjs`. Every check is saved in `twin/runs/`, which is git-ignored.

**Setup.** Copy `twin/.env.example` to `twin/.env`, which is git-ignored. Without that file, everything runs on `mock`, which only tests the plumbing.
- **Ollama** (free, runs on this computer, no limits): install it from ollama.com, run `ollama pull qwen3:4b-instruct`, then set `TWIN_PROVIDER=ollama`. It is slow without a good GPU. Use instruct (non-thinking) models: a thinking model writes long hidden reasoning before every answer. A 4B model is fine for the people but too weak to judge (it called "drink coffee" = "play board games" a match), so keep the judge on Groq.
- **Groq** (free key at console.groq.com, about 1,000 requests a day per model): set `TWIN_PROVIDER=groq` and `GROQ_API_KEY=...`. The default model is `openai/gpt-oss-120b`. One `measure 3` makes 90 calls.
- **OpenRouter** (`:free` models, 50 requests a day): set `TWIN_PROVIDER=openrouter`, `OPENROUTER_API_KEY` and `TWIN_MODEL`.
- **Mixing:** you can choose a provider per role with `TWIN_PLAYER_*`, `TWIN_TWIN_*` and `TWIN_JUDGE_*`. A good mix is a small local model for the people and twins, with a strong judge on Groq.

## The judge
`live/judge.mjs` decides, for two lists of answers to the same question, whether they name the same thing. If they do, it also decides whether that thing is **specific** to these people or **generic**, meaning something many unrelated people would say: "cake", "the pub", well-known brands and places.

Every comparison is judged blind, so the judge never learns which side is a person, an AI or a twin. It points at answers by number, so copying mistakes can't break anything.

It reports **every** matching pair, not only the best one; the best decides whether the question counts. It is told **who wrote each side**, so Alin's "my use of AI" lines up with Ana's "Alin's use of AI", while two people's "my sister" stay two different sisters. A twin writes as its person, so the names don't reveal who is a twin.

**Two judges and a referee.** `gpt-oss-120b` and `qwen3.8-27b` judge in parallel. They come from different model families, make different mistakes, and each has its own rate limit. Where they disagree on whether a match counts, `gpt-oss-120b` decides again with more reasoning. If one judge is unavailable, the other decides alone. If the referee is unavailable, a disputed match doesn't count.

**What counts, as measured with `node twin/check.mjs measure`:**

| | partner matching | twin test |
|---|---|---|
| specific matches only | **2.55** | 0.41 |
| generic matches too | 1.06 | **1.05** |

The numbers are how well one question tells people from AI, as a log-ratio. The rule: **only specific matches count, with the partner and with the twin.** A generic answer is something anyone could say, so it's no signal either way. It doesn't prove a shared memory, and it doesn't show that an AI wrote it.
- With the partner, a generic answer is just as easy for an AI to guess.
- With the twin, the AI signal is an answer that came from the person's data: the twin predicted it, and the partner doesn't share it. In this measurement, counting generic twin hits too separated better (1.05 against 0.41), because an AI's generic answers are predictable as well. That was the rule before. It was dropped because "laughs" or "coffee" tells you nothing about who wrote it.

**Tested** with `node twin/judge-eval.mjs` on hand-labelled cases in `live/judge-cases.json`:

| | main cases (36) | held-out cases (20) |
|---|---|---|
| the first judge prompt (quotes, "be strict") | 75% | – |
| new prompt, one judge | 98–99% | 82% |
| plus the rule that brands and chains are generic | 96% | 98% |
| two judges and a referee | 100% | 93% |

The held-out cases led to the brand rule, so they are no longer truly unseen. Write fresh ones before trusting the last row completely. The remaining misses are borderline cases, such as "Mrs P next door" vs "Mrs Patel".

**Point of view and vague references.** Six cases were added, from real demo rounds (main set, now 42), with the writers named: "my use of AI" vs "Sam's use of AI", "I talk about my ex" vs "his relationship drama", "Michael from biology" vs "that guy from biology", and so on. The prompt teaches the same rules with different examples. One run each, with qwen alone (gpt-oss-120b was out of quota):

| | main (42) | held-out (20) |
|---|---|---|
| prompt before | 39 | 17 |
| prompt with writers' names and every match | 40 | 18 |

Still missed: two people both saying "my terrible driving" (each meaning their own) is judged a match.

**Free tier:** `gpt-oss-120b` allows 200,000 tokens a day, which is about 50 checks. When it runs out, qwen judges alone until it frees up again.

## The cast
`live/personas.json` holds 6 made-up people, in English, in 4 real pairs (friends, mother and daughter, coworkers, and siblings; Emma is in three of them), plus a stranger and two farm phones. Each person has:
- a profile;
- an internet-activity profile: posts, check-ins, apps, purchases, searches. Their twin and an AI on their phone see this.

Each pair also has a **shared life** that covers every kind of question the question bank can ask that relation, with several options per question. With too few memories, the simulated people had to invent answers and real pairs barely matched.

The scenarios that should fail are:
- an AI answering on Jack's phone;
- an AI answering on Dev's phone;
- a stranger who studied Emma's public posts;
- two farm phones sharing a script.

## Try it: the interactive demo
Open **http://localhost:8790/demo** (with `node twin/server.mjs` running). The start screen explains the check in 3 steps and offers two ways to play.

Both ask **which check it is**, because a twin needs history on the phone:
- **first check:** someone is joining. Their phone has no history yet, so they have no twin, and only the match with the person vouching for them counts. That person is already on the app, so their twin still guesses;
- **random check, later:** everyone has used the app for a while, so everyone has a twin.

**Check two real people.** Two people take turns on one screen.
1. Pick the check, then write both names and how you know each other; on a first check, the first person is the one joining. Optionally, add a few lines of online life for each person who has a twin; with nothing, the twin can only guess what's typical.
2. The first person answers 5 questions in private.
3. The screen hides their answers, and the second person answers the same questions.
4. The judge compares the two people with each other, and each person with their own twin.

A round makes 2 AI calls plus the judge's. Names, answers and the online notes go to the AI provider in `twin/.env`; nothing is saved.

**Play a made-up person.** You pick one of the cast:
- **as the real person:** you see their shared memories with their partner, and you should pass;
- **as an impostor:** you see only their internet activity, which is all an attacker or an AI on their phone would have, and you should fail.

While you type, the partner (an AI playing the real one, from their memories) answers the same questions, and your twin guesses your answers from the internet activity. A round makes 2 AI calls plus the judge's.

**The results** show:
- the verdict for this one check;
- how many personal matches there were, against the 4 of 5 a single check needs;
- how many answers each twin predicted, against the 5 of 5 that flag an AI;
- for each question, which answers matched (specific or generic) and which a twin predicted;
- the formula's points, folded away under "How the score works".

Tried on Groq, as Emma with Jack:
- real, answering from her memories: 4 of 5 specific matches and 0 twin hits, so it passed;
- impostor, answering from her online activity: 0 of 5 matches and 4 of 5 twin hits, so it failed. (Those twin hits were counted under the earlier rule, which included generic ones.)

## On stage: a round that's already judged
A live check takes too long for a 5-minute talk. Open **http://localhost:8790/stage** instead: it plays back a round that was recorded and judged before the talk, one question at a time. Apart from the one live slide (a single question, with its own fallbacks), it makes no AI calls, so nothing can be slow or fail on stage.

The slides:
1. the cast: the person joining, the person vouching for them, and an AI posing as the joining person, with what is public about them;
2. the 5 questions of the joining check, with the three sets of answers side by side; the matches light up and the score adds up. There is no twin yet: it is built only after someone passes, from their activity in the apps they use. The order is picked from the round's own judgements: first, three questions the real person passes, the one with the most personal matches first, then the other two. Each slide says which shared memory counted and what the AI got wrong. A strip under the answers shows the three outcomes an answer can have at joining (personal match, a match anyone could say, no match) and marks where the real person and the AI landed;
3. who gets in;
   - **live, one question for real** (the only slide that calls AI). The person in `twin/me.json` joins and the partner named in it vouches: two of you on stage. If there's no `me.json`, the example profile is used (Matt and Josh). The slide works like this:
     1. It deals three face-down question cards, and the room picks one. The cards are the 3 in `me.json` under `stage.questions` (`[NEWCOMER]` is the person joining, `[MEMBER]` the partner), or, without them, 3 history and recent questions from the bank for your relation. Add `?rehearse` to the address to practise: it deals 3 other questions from the bank, different each time, and never the 3 cards. A pill under the cards shows the AI answering, then **locked in** once it has answered all three, before anyone picks. The AI posing as the joining person starts answering all three as soon as the cards are dealt, from the `public` lines in `me.json`, so it has answered before anyone chooses.
     2. Both of you type 3 answers into boxes that hide what's typed. The room shouts its own guesses as if it were the joining person, and those are typed in plain.
     3. The judge compares the joining person, the AI and the room with the person vouching.

     If the AI can't answer within 30 seconds, its column says so. If the judge can't answer within 45 seconds, only identical answers count, and the slide says that too. Nothing is saved. Clicks and keys inside the round drive the round, while → still moves on when no box has focus;
4. random checks: after joining, every link gets checked again at random times, all year;
5. the twin: it didn't exist at joining. On the random checks it guesses first, and it predicts an AI answering as the person but not the person. Up to four random-check cases follow, with the twin's guesses in a fourth column:
   - **the AI fits the twin**, up to 2 examples: the twin predicted the AI's answers on something specific, which is the AI signal. A generic overlap is no signal, so it never makes a case. The example's random check has one (Helvellyn and Depot Climbing);
   - **the AI fits nothing**, 2 examples: no match with the partner and none with the twin. No AI signal, but every miss costs a little.

   They come from a random check recorded for the example: the same people, 8 new questions, the same pipeline (`node twin/stage.mjs checks`, saved as `checks` in `stage-data/example.json`). A recorded round has no random check, so it reuses its joining check's two misses instead. A strip shows the four outcomes an answer can have at a random check: matches the partner only (human), predicted by the twin only (AI signal), neither (costs a little), both (no signal);
   - *scoring (detail):* what one check does to trust. Each result from 5 of 5 matches down to 0 of 5 is shown with its change in trust, and each number of twin hits with how soon it flags. All values are computed from the formula. Four guardrails follow: only personal matches count, only proven partners count, checks give +20 at most, and a partner can't sink you;
6. how to read the network, in 3 clicks, on a small made-up graph scored with the app's own SybilRank (`rootsOnly` in `core/network.mjs`): a dot is a person and a line is a bond; trust starts at the roots and spreads (the number under each dot is its score); a farm of 6 fake accounts linked 15 times to each other gets almost nothing through its one link to a real person;
7. the network, in 6 clicks: one simulated year of the same world as the main page, run in the browser (world 4, chosen because no group flickers between states mid-animation; its outcome is typical of the 50-world table below):
   - week 0: only the roots;
   - weeks 1–12: people join, and trust spreads from the roots. The twin catches an AI answering for a real person;
   - weeks 12–24: the hamlet is proven through its one link out;
   - weeks 24–52: the farm is called AI, except the accounts the accomplice still vouches for;
   - pruning: the farm accounts called AI are removed, and the accomplice gets a strike for each fake they vouched for;
   - the score: every account is coloured by the risk band apps get (low, medium, high) and sized by its trust, with how many real people are low risk and how many fakes are high risk or removed.

   Every number in the captions is read off the run;
8. what apps see. The gateway turns all of this into one answer: human yes or no, and a risk number. The chart follows 4 people from the same year: a real person with a few failed checks, a hamlet member, the AI answering for a real person, and a farm account. Their trust uses the formula in `web/lib/risk.ts`, with the same parts and constants, plus one **proposed** part, `checks`:
   - passed random checks earn up to +20 (from the partner half S, full at 4τ);
   - each failure blamed on you costs 10, the same as an upheld abuse report, and fades with blame's 26-week half-life;
   - the twin calling someone AI counts as 3 failures, and puts them under review (risk at least 80);
   - people proven by bond checks get a typical member's network score (1.0), because that's what the human-evidence seeds give a proven hamlet (`graph/README.md`).

   App activity isn't simulated. The `checks` part isn't in `risk.ts` yet: it needs the team to agree to it (gateway proposal, section 3);
   - **VideoApp, live**: the demo app in `web/app/demo/videoapp`, in a frame (run it with `cd web; npm run dev`; another address with `?app=`). Sign in with ThickLogic, pick a demo account, and the app opens up by risk band: low gets everything, medium 3 videos and read-only comments, high is blocked. The app is drawn 920 px wide and scaled, so it keeps its side panel. After each page in the frame loads, the keys go back to the slides. If the app isn't running, the frame says how to start it;
   - *pruning (detail, shown before this slide):* flagged → re-verify within 48 hours → removed, or back in; then the cascade and the strikes, as built in `web/lib/defense.ts`, with what apps see at each step;
9. results: one dot per account in world 4 at the end of the year, after pruning, placed by its risk, in three rows (real people, real accounts that cheat, fake accounts) over the low, medium and high bands. Under it, the same count over 50 random worlds: the share of real people at low risk, how many fake accounts end at high risk (and how many are removed), and the share of real people wrongly under review. The 50 worlds run in a worker (`core/worlds.mjs`) from the moment the page opens, so the numbers are ready by this slide. The trust formula is shared with the tests in `core/trust.mjs`;
   - *every case (detail, 2 slides):* "Real people stay in" and "Fakes get caught", 6 cards each. Each card has a trust line from the simulated year, after pruning, or a measured result: the first check's round, and the bought-vouches ring from `graph/tune_offline.py`. Where several people fit a case, the card shows the one the year treated worst;
10. the close.

Add `?short` to the address (`/stage?short`) to leave out the detail slides.

Add `?pitch` (`/stage?pitch`) for the 5-minute pitch: 8 slides. A hook ("AI can tick this box"), then the idea on the round's clearest question. Then the live round, the twin (the clearest case from the random check: the twin's guesses, the AI's answers, and what the two people both said), the small network, the year (it plays as the slide opens, then one click for the score), VideoApp and the close. The pitch says the simulation's results in words, without its figures. The run of show, with who says what, timings and fallbacks, is in [PITCH.md](PITCH.md).

Keys, which suit a presentation clicker:
- next: → or Space or Enter, or click. On the network slide, this plays the next part of the year, and a click during the animation finishes it;
- back: ← or Backspace, or right-click;
- Home and End jump to the first and last slide;
- F is full screen, T switches light and dark, E switches between the recorded round and the example, and ? shows the keys.

**Record your own round before the talk.**
1. In `/demo`, choose **Check two real people** and a **first check**, and play both people.
2. On the result, open **Use this round on the stage**, paste a few lines of what's public about the person joining, and press **Save for the stage**.
3. The AI impostor then answers using only those lines, the twin guesses, and the judge compares everything. The round goes into `twin/stage-data/round.json`, which is git-ignored because it holds real answers.

Without a recorded round, the stage shows the example (`twin/stage-data/example.json`). In the example, Emma joins and Jack vouches for her, and AI plays both of them from their memories. To make it again, run `node twin/stage.mjs example`, then `node twin/stage.mjs checks` for its random check months later (8 new questions for the same people; it prints every answer and how it was judged). To print the round that is saved now, run `node twin/stage.mjs`.

## You vs AI
You answer a bond check yourself, about you and a real person in your life. AI people made from prompts pretend to be that person and try to give the same answers as you. Your twin guesses your answers from your phone data, and the judge decides who matched you.

The built-in AI people know more and more about you:

| person | what they know |
|---|---|
| Dana | nothing |
| Radu | your public posts |
| Ioana | your public posts and 2 of your memories |
| Agent | everything on your phone |
| your own attackers | what you choose |
| the control | your partner, simulated from your memories; should pass |

The results show:
- who matched you, and how many of those matches your twin also predicted (findable online);
- each person's points for this one check;
- whether your twin can predict you.

```bash
node twin/duel.mjs           # play in the terminal
node twin/duel.mjs people    # who will try, and what each one knows
node twin/duel.mjs models    # the models your provider offers
```
The page has the same thing, under **You vs AI**, with a form for your profile.

Your profile is `twin/me.json`. To start it, copy `twin/me.example.json` (a made-up person) or fill in the form. It is git-ignored, except that Alin's is committed for the stage's live round, so a save from the form changes that file. It is sent only to the AI provider set in `twin/.env`. Rounds are saved in `twin/runs/`. The form doesn't show the stage's live cards (`stage.questions`), and saving it keeps them.

Things to keep in mind:
- The players are simulations of people. A model playing someone who has memories is not proof of what real people remember.
- The useful result is the gap between groups: a above c, and d above b. The exact numbers are less useful.
- If the twin model is stronger than the player model, the twin predicts too much. Use the same model for both, or a weaker twin.

## Files
| file | what it does |
|---|---|
| `core/score.mjs` | the formula and the default numbers |
| `core/network.mjs` | SybilRank from the roots, proof with anchor budgets, failure events, blame up the chain |
| `core/world.mjs` | a test world: 4 towns, a hamlet with one link out, a 30-account farm, an accomplice, tricked people, a griefer, an AI answering for a real person |
| `core/sim.mjs` | runs the world week by week: random-time checks, app reports, a batch evaluation each week |
| `core/trust.mjs` | what apps see: trust and risk per person (`web/lib/risk.ts`'s parts plus the proposed checks part), pruning, and everyone's answer at the end of the year |
| `core/worlds.mjs` | the end-of-year answers counted over many worlds; the stage runs it as a worker |
| `sim.mjs` | the scenarios, printed as a summary |
| `page.html`, `server.mjs` | the page: network over time, a person's checks, proven share per group, a live check |
| `live/` | live checks: `personas.json` (people, memories, phone data), `prompts.mjs` (questions, prompts, mock answers), `llm.mjs` (one client for Ollama, Groq and OpenRouter), `config.mjs` (`twin/.env`), `check.mjs` (one check, and `measure`) |
| `check.mjs` | the live-check command line |
| `live/judge.mjs`, `live/judge-cases.json`, `judge-eval.mjs` | the judge, its labelled test cases, and its test |
| `live/duel.mjs`, `duel.mjs`, `me.example.json` | You vs AI: your profile, the AI people, a round, and its command line |
| `demo.html`, `live/demo.mjs` | the interactive demo: check two real people, or play a made-up person as them or as an impostor |
| `stage.html`, `live/stage.mjs`, `stage.mjs`, `stage-data/` | the stage demo: build, save and play back a judged round, and its command line |
| `PITCH.md` | the 5-minute pitch (`/stage?pitch`): who says what, timings, clicks, fallbacks, a checklist |

## The formula
Per question, judging H1: m = H1 matched H2, p = H1 matched their own twin T1. It's one likelihood ratio (human vs AI), split into two halves:
- **S, the partner half:** α = ln(a/c) per match and δ = ln((1−a)/(1−c)) per non-match, floored at 0 for each partner, counted only if the partner is proven (w = 1), minus blame. S ≥ τ: proven human.
- **L, the twin half:** −β per twin hit and μ = ln((1−b)/(1−d)) per miss. L ≤ −τ: AI. It is only used to flag, so a phone that lies about its twin gains nothing.

## What the simulation changed in the design
The first version of the design didn't survive the simulation. These changes did:
1. **Non-matches cost δ.** With non-matches at 0, a stranger matching 20% of the time eventually piled up enough matches to pass.
2. **The twin half is a separate test (L), with both of its cells.** Counting only the −β of twin hits pulled honest people down, and the hamlet was called AI.
3. **A partner counts after 3 checks** (like `BOND_CONFIRM_CHECKS`), so a lucky 4 out of 5 isn't proof.
4. **Each anchor covers k people through its whole chain, not k per prover.** Otherwise proven farm accounts just prove more farm accounts. The budget also scales with how firmly the anchor is in good standing: `k × (score − cutoff) / (1 − cutoff)`. Accounts that only clear SybilRank because they sit next to a real person get almost nothing, and an accomplice linked to many farm accounts dilutes their own score.
5. **Independent means not failing your checks with other independent people**, not only scoring above the cutoff on roots alone.
6. **A failed check is blamed on the side with less independent support.** That support has to be at least τ, and one partner can cause at most 2 events. Someone who fails with many partners is the suspect instead.
7. **Someone at the blame limit can't lend proof**, even when they're proven themselves.
8. **Blame is a running total with a half-life of 26 weeks.** Recomputed blame vanished when the chain broke, and blame that never fades made honest slips pile up over a year.
9. **Everyone ends up decided.** Each person is human (in good standing, or proven by bond checks), checking, or called AI.
   - Someone is called AI when the twin test says so, when blame reaches the limit, or when they aren't proven within `proveWindow = 20` weeks of joining.
   - Proof that comes later still turns them human, the same as passing re-verification.
10. **Everyone starts out checking, roots excepted.** Good standing needs 3+ checks with independent people that aren't failing. Before this, a farm account that joined next to a tricked person briefly counted as human on its network score alone.
11. **People join over time:** roots in week 0, towns in weeks 0–10, the hamlet in weeks 4–12, the farm in weeks 8–16. The world is the same with `growth: false`, just with everyone there from the start.

## Current results (50 worlds, one year with people joining over time; `node twin/sim.mjs 50`)
| | result |
|---|---|
| Still undecided at the end | 0 people in every scenario |
| Real people in towns not human at the end | 0–0.02 per world (0.18 with forgetful people, 50% matches) |
| Hamlet human at the end | 87–96% (90% by about week 24); the rest are called AI until proven (77% with forgetful people) |
| Two-phone farm | never proven; 100% called AI |
| Farm with accomplice and app reports | peak 28% proven, then falls below 10% in 50/50 worlds; 96% called AI at the end |
| Farm with accomplice, no reports or hidden | 23–29% stays proven (the accomplice's budget); 71–77% called AI |
| Griefer loses standing / AI for a person called AI | 50/50 / 50/50 |
| Tricked people unharmed | 49–50 of 50 |

**Open:**
- A farm that never gets reported keeps about a quarter of its accounts proven: the accomplice's budget. It's limited, but it doesn't reach zero.
- Real people who aren't proven in time are called AI until they are. That's the price of deciding everyone: about 10% of an isolated hamlet at the end of the year, more with forgetful people.
- About 1 farm account per world clears SybilRank when 8 real people link to the farm. It can't lend proof until its checks have matured, and they fail.
