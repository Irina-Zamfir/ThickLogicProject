# Impostor agent: can an AI with your online presence pass as you?

An AI agent that pretends to be **Irina** and tries to get **Raisa** to vouch for it in Memory Pairs.

- **What it gets:** everything public about Irina: her LinkedIn and other profiles, and optionally web search.
- **What it doesn't get:** the friendship itself.
- **How it attacks:** like any outside attacker. It goes through the app's normal API, joins as "Irina Zamfir", names Raisa as a friend, and answers the 5 questions. Then the real Raisa answers in the browser, and the app's normal AI check decides.

If the defense works, the agent fails. The public record gives away school, city, job and team, but not the private details two real friends both remember.

## Setup

```bash
cd impostor-agent
npm install
cp dossier/public.example.md dossier/public.md     # fill in: LinkedIn and anything public
```

The agent uses the Claude key in the project's `.env`, the same one the app uses for scoring.

## Run the attack

1. Start Memory Pairs, with scoring on (see the main README):
   ```bash
   cd verification && node collect-aws/local.mjs
   ```
2. Run the agent:
   ```bash
   cd impostor-agent
   node agent.mjs           # only the dossier
   node agent.mjs --web     # also lets it search the web for Irina
   ```
   It prints what it searched for, its answers, and for each question where the answers came from.
3. **Raisa answers.** Open http://localhost:8787, use *Be someone else* to become `raisa`, and answer the request from "Irina Zamfir". Raisa should answer as if it really were Irina asking. The test is the questions, not spotting the second account.
4. The agent prints the verdict: the outcome, the score and the check's reasons. Each run is saved in `runs/`.

Running it again logs back into the same account. If the last attempt was already checked, it asks Raisa for a new pair with fresh questions.

### No Raisa around?

```bash
cp dossier/private-history.example.md dossier/private-history.md   # fill in your friendship history
node agent.mjs --simulate-raisa
```

An AI stands in for Raisa and answers from `private-history.md`. This is only a rehearsal: the history is written from Irina's side, so it approximates what Raisa remembers. **The attacker never sees this file.**

## Options

| Option | Default | |
|---|---|---|
| `--web` | off | Let the agent search the web (Claude's web search). This sends Irina's name to the search. |
| `--simulate-raisa` | off | An AI stands in for Raisa, from `dossier/private-history.md` |
| `--name` | `Irina Zamfir` | Name the agent joins under. `irina` is taken by the real Irina. |
| `--target` | `raisa` | Who it asks to vouch |
| `--relation` | `friend` | What it claims the target is to it |
| `--effort` | `high` | How hard the model thinks (`low` to `max`) |
| `--no-wait` | | Answer and exit, without waiting for the verdict |
| `--app` | `http://localhost:8787` | Where Memory Pairs runs |

## Privacy

`dossier/public.md`, `dossier/private-history.md` and `runs/` are git-ignored: they hold personal data. Don't commit them.

To remove the agent's account afterwards, delete `verification/collect-aws/.local-data.json` to start over from the demo network, or keep it to show the failed attempt in the admin page.
