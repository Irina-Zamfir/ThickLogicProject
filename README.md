# ThickLogicProject: proving you're human through shared memories

> In 50 years you won't prove you're human with a password or your face.
> You'll prove it by having people who remember you.

Fifty years from now, AI will pass every test that relies on content: writing, emotion, culture, voice and faces. What it can't fake is a **lived past with other people**. AI can know everything *about* a culture, but it hasn't lived in one, and nobody remembers it.

This project is a **web of trust**: you join only if people already in the network can show, through shared memories, that they really know you.

## How it works

1. **Roots.** A few people are verified in person. They are always treated as human and can add people directly.
2. **Joining.** A newcomer enters the ID of someone already in the network and says how they know them (mother, friend, coworker...).
3. **Paired questions.** Both people answer the **same 5 questions**, separately and against a timer, so they can't coordinate. Each answer has 3 short slots. The questions depend on the relation and mix 4 levels:
   - **culture:** what your family says before a meal
   - **shared history:** what grandma always cooked
   - **recent and private:** what you two gossiped about last week
   - **perspective:** describe this person in 3 words
4. **Scoring: "similar but messy".** An AI compares the two sets of answers by meaning:
   - **no overlap:** no shared life, so the pair fails
   - **some overlap, different words:** two real people remembering the same life, so the pair passes
   - **identical answers:** too perfect, so the pair is flagged as suspicious

   Before scoring, the AI tries to *guess* the answers itself. A match on a guessable answer ("sarmale") counts for little; a match on something no AI could guess ("the burnt plum dumplings every August") counts a lot.
5. **Vouches.** A passed pair is a vouch. With enough vouches you're a verified human and can vouch for others.
6. **Defense against fake clusters.** If an AI gets in and brings in more fakes, they form a group with many links to each other and few to real people. **SybilRank** (random walks of trust from the roots) gives that group very little trust, so it gets flagged and has to re-verify. Whoever let the fakes in loses the right to vouch.

## Run the demo (Memory Pairs)

The demo is a small, self-contained site in `verification/collect-aws`. It needs **only Node.js 20+**: no cloud account and no database server.

```bash
cd verification
npm install                      # once
node collect-aws/local.mjs       # then open http://localhost:8787
```

- **People:** http://localhost:8787
- **Admin:** http://localhost:8787/#admin. The admin key is printed in the terminal when the site starts, and is also saved in `collect-aws/.local-admin-key`.

### The demo network
The first time it starts, the site loads a ready-made **mock network** (fictional people) from `collect-aws/demo-data.json`:

- **Raisa**, the root, who vouched directly for 8 people: Irina, Ana, Doina, Anesti, Bianca, Elisabeta, Robert and Ivan.
- Family, friend, coworker and neighbour links between them.
- **Elisabeta's friends:** Teodora, Mihai and Cosmin, who also vouched for each other. Mihai and Cosmin have 2 of the 3 vouches they need, which makes them good for showing how to get another vouch.

### Things to try
- **Be someone else** (top bar): log in as anyone in the network. There's no PIN on the local site.
- **Your people:** a graph of your first-level network, with you in the middle:
  - **left:** people who vouched for you
  - **right:** people you vouched for
  - **top:** people where it went both ways

  Click anyone to become them.
- **Request another vouch** (top bar): type someone's ID and say how you know them, then answer your 5 questions. Switch to that person and they answer the same questions. The AI then checks the pair.
- **Each side sees its own relation:** if Ana says Doina is "my mother", Doina sees Ana as "my son or daughter".
- **Admin:** every pair and its result, and *Verify my tree*, which runs SybilRank on the network and flags suspicious clusters.

### Data
- Everything is saved after every change to `collect-aws/.local-data.json`, so the network survives restarts. Git ignores this file.
- Each start keeps a backup in `collect-aws/.local-backups/` (the last 20).
- To start over from the demo network, delete `.local-data.json`.
- To share your current network, run `node collect-aws/local.mjs --save-demo`, then commit `demo-data.json`.

### AI scoring
Answers are checked by Claude. Put your key in a `.env` file in the project root:
```
ANTHROPIC_API_KEY=...
```
Then build the scorer once:
```bash
cd verification && python collect-aws/build.py
```
The terminal shows `scoring: on` when it works. Without a key, pairs wait unscored until the admin runs the check again.

## Repository layout

| Folder | What it is | Owner |
|---|---|---|
| `verification/` | The verification module: question bank, question picking, AI guesses and scoring (TypeScript, fully tested offline) | Raisa |
| `verification/collect-aws/` | **Memory Pairs**, the local demo site described above | Raisa, Irina |
| `impostor-agent/` | Red-team agent: an AI with Irina's online presence tries to get Raisa's vouch | Irina |
| `web/` | The full app (Next.js and Supabase): users and IDs, join requests, timed challenge sessions, vouches, the network page, and a gateway API for other apps | Irina, Alin |
| `graph/` | SybilRank trust scoring and the large demo network (Python and NetworkX) | Alin |
| `supabase/` | Database schema (migrations) and seed data | Irina |
| `project-brief.md` | The full idea, research background and known weak spots | |
| `backend-contract.md` | The shared contract between the three parts | |
| `gateway-api-proposal.md` | How other apps can ask "is this a human, and how risky are they?" | |

## Running the full app (`web/`)

The full app needs a Supabase project.

### 1. Database
In Supabase, open the SQL Editor and run, in order:
1. `supabase/migrations/*.sql`, in filename order.
2. `supabase/seed.sql`: 3 roots, 6 members and 2 pending users.
3. `supabase/seed_team.sql`: the team accounts (IRI-2026 root, ALI-2026 member, RAI-2026 pending). Run it again to reset the demo.

### 2. Keys: `web/.env.local`
Next.js reads environment variables **only from `web/`**. A `.env` in the project root is not seen by the app.

```bash
cp web/.env.example web/.env.local   # then fill in the values
```

| Variable | What it is | Used by |
|---|---|---|
| `SUPABASE_LINK` | Project URL (`https://<ref>.supabase.co`) | server |
| `SUPABASE_SERVICE_ROLE_KEY` | `service_role` key: full access, **server only** | server |
| `NEXT_PUBLIC_SUPABASE_URL` | The same URL | browser (Realtime) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `anon` key | browser (Realtime) |

- Row Level Security is on, so the `anon` key can't read tables: all data goes through the API routes.
- Never commit `.env` or `.env.local` (both are git-ignored).
- Restart `npm run dev` after changing `.env.local`.
- The Python scripts in `graph/` use the same two server variables, in `graph/.env`.

### 3. Start
```bash
cd web
npm install
npm run dev        # http://localhost:3000
```

### 4. Testing without login
In development, any request can be made as a user, by public ID:
```bash
curl localhost:3000/api/join-requests/incoming -H "x-demo-user: ALI-2026"
```
Use bash or WSL, not PowerShell. In a production build this header only works with `ALLOW_DEMO_USER=1`.

## Tests

```bash
cd verification && npm test                    # verification module, offline
cd verification && node --test collect-aws/test/  # Memory Pairs API and defense
```

## Known limits

- **Privacy:** the answers are personal. A real version should delete them after scoring and keep only the scores.
- **Exclusion:** lonely people and newcomers to a country have small networks. Isolated but real communities also look like fake clusters, so the network **flags and re-verifies** instead of removing people automatically.
- **People misremember:** partial matches pass. Disagreement is a human signal.
- **Collusion:** the timer, fresh questions and penalties for vouchers make it costly, not impossible.
- **Central roots:** fine for a demo. A real version needs several independent roots.

## Team

Built at HACKITALL 2026 by **Irina** (database, users, join flow, API), **Raisa** (verification and questions, Memory Pairs) and **Alin** (SybilRank, network defense, network page, gateway).
