# /stage: the pitch, with a live demo (Alin)

The whole 5-minute pitch in one browser tab on the projector. Slides and live scenes advance with the arrow keys or a clicker. Nothing in the rest of the repo depends on it. It reuses the twin's AI client, judge and network simulation (`twin/live`, `twin/core`) and Raisa's question bank, and copies none of them.

```bash
node stage/server.mjs        # then open http://localhost:8800 on the laptop
node --test stage/test.mjs   # the tests (no AI needed)
```
It needs Node 22 or later and no packages. The AI settings are the twin's: `twin/.env`, or `GROQ_API_KEY` in the project's `.env`.

## The scenes
| # | Scene | What happens |
|---|---|---|
| 1 | Hook | "What did your grandmother always cook?" and an "I'm not a robot" box, crossed out |
| 2 | The idea | Similar but messy: no overlap fails, the same memory in different words passes, identical answers get flagged |
| 3 | **Live check** | A and B answer the same questions on their own phones, apart and on a timer. At the same time, an AI posing as B answers from B's online life. The judge compares meanings, and the screen shows who matched whom |
| 4 | The network | The twin's simulated year plays out: real people turn green, the AI farm turns red, the remote village is cleared |
| 5 | **The twin** | The same round from the twin's side. The twin guessed B's answers from B's online life. Real B surprises it, the impostor doesn't |
| 6 | Sign in as human | A site asks, B allows it, and the site gets a verdict for B and for the impostor: never names, friends or answers |
| 7 | Close | "In 50 years you won't prove you're human with a password or your face…" |

**Keys:**
- `→`, `Space` or a clicker: next. In scene 3 it first picks the questions, then starts the round.
- `←`: back.
- `F`: full screen.
- `S`: setup, with the phone links, the AI models and the current questions.
- `N`: new questions.
- `E`: end the round now, or retry judging after an error.
- `R`: show the last recorded round.
- `P`: replay the network.
- `1` to `7`: jump to a scene. `#3` in the address does the same, and a reload keeps the scene.

## How a round is decided
For each question, the judge (the same one as `twin/live/judge.mjs`, with two models and a referee) compares, blind:
1. A with B: a **specific** match counts, unless B's twin also predicted it. That would make it findable online.
2. A with the AI posing as B, judged the same way.
3. B with B's twin, and the AI with B's twin. When the twin saw at least half of the AI's answers coming, the AI is **called AI**.

A pair passes when at least half of the questions (rounded up) have a match that counts. Identical answers are flagged as too perfect. One check is never final in the real design. The screen says so when real people miss.

## Before the pitch
1. **People.** Copy `people.example.json` to `people.json` (git-ignored). Use your real names, and put B's real public online details in `online`: LinkedIn, public posts, the HACKITALL team page. The more there is, the better the impostor and the twin can guess, and the stronger the demo.
2. **Network.** The phones and the laptop must be on the same network. Venue Wi-Fi often blocks devices from seeing each other, so use a **phone hotspot**: both phones and the laptop join it, and the laptop gets internet through it. The first time, Windows asks whether Node.js may use the network. Allow private networks.
3. **Phone links.** The server prints them, and they're in setup (`S`). The key in the link survives restarts (`stage/.phone-key`), so open both links on the phones before you go on stage.
4. **AI budget.** On Groq's free tier, the big judge model has 200,000 tokens a day. A round uses a few thousand, but `node twin/judge-eval.mjs` and `node twin/check.mjs measure` can use up the whole day. Don't run them on pitch day. If the first judge is out of quota, the second judge decides alone and the round still works.
5. **Rehearse twice**, with the questions picked at random as on stage. Answer in English, 1 to 4 words per answer.
6. **A fallback.** Copy the best real rehearsal from `stage/runs/` to `stage/runs/replay.json`. If the Wi-Fi or the AI fails on stage, press `R`. The screen labels it "Recorded round" with its date. Without `replay.json`, `R` shows the newest round where both people answered.

Two questions with 60 seconds fit the 5-minute pitch. Change `questions` (1 to 5) and `seconds` in `people.json`. The screen fits 3 questions at most.

## Privacy and access
- The presenter page and its controls only answer this laptop.
- The phones need the key in their link, and each phone only ever gets its own questions and its own answers.
- `people.json`, `runs/` and `.phone-key` are git-ignored.
- B's online details go to the AI provider in `twin/.env`, and so do both people's answers during judging.
- `HOST=127.0.0.1 node stage/server.mjs` keeps the server off the network. The phone pages then open on the laptop, from setup, for a rehearsal.

## Files
| File | What it does |
|---|---|
| `server.mjs` | The pages, live state as server-sent events, the presenter controls and the phones' answers |
| `round.mjs` | A round: questions, the impostor and twin prompts, judging, the result, saved rounds |
| `presenter.html` | The pitch: seven scenes, the live round, the network map (from `twin/core`), sign-in |
| `phone.html` | The phone: questions, 3 answers each, the timer, drafts saved as you type |
| `people.example.json` | Made-up people. Copy it to `people.json` |
| `test.mjs` | Tests on the mock provider |
