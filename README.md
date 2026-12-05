Ideea de baza - COMUNITATE

Oamenii au relatii, familie, prieteni, comunitate;

Ideea ca toti oamenii sunt la 5 relatii distanta de toti oamenii de pe glob, 


Tehnologii folosite:
    - Sybil Rank (sybil defense)


Pornim de la trusted seeds (oamenii acreditati pe care ii cunoastem si verificat).
Intrarea pe platforma se face doar daca exista deja in network cineva acreditat.

cand intri pe platforma ai initial gradul de incredere 0% ;

care creste pe masura ce verificarile cu alte persoane cunoscute tie te
acrediteaza ;

si cu cat ai mai multi oameni cu atat iti creste 
# ThickLogicProject

---

## Setup (citiți înainte să porniți aplicația)

### 1. Cheile Supabase: `web/.env.local`
Next.js citește variabilele **doar din folderul `web/`**. Un `.env` pus în rădăcina proiectului **nu** e văzut de aplicație.

```bash
cp web/.env.example web/.env.local   # apoi completați valorile primite de la Irina
```

| Variabilă | Ce e | Unde e folosită |
|---|---|---|
| `SUPABASE_LINK` | URL-ul proiectului (`https://<ref>.supabase.co`) | server (`web/lib/supabase.ts`) |
| `SUPABASE_SERVICE_ROLE_KEY` | cheia `service_role` / `secret`: acces complet, **doar pe server** | server |
| `NEXT_PUBLIC_SUPABASE_URL` | același URL | browser (Realtime) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | cheia `anon` / `publishable` | browser (Realtime) |

- Nu dați commit la `.env` / `.env.local` (sunt în `.gitignore`).
- Cu RLS pornit, cheia `anon` **nu** poate citi tabelele: tot accesul la date trece prin API routes, cu cheia `service_role`.
- După ce modificați `web/.env.local`, reporniți `npm run dev` (Next citește env-ul doar la pornire).
- Python (`/graph`): aceleași `SUPABASE_LINK` și `SUPABASE_SERVICE_ROLE_KEY` în `graph/.env`.

### 2. Pornire
```bash
cd web
npm install
npm run dev        # http://localhost:3000
```

### 3. Baza de date (doar Irina modifică schema)
În Supabase → SQL Editor, în ordine:
1. `supabase/migrations/*.sql` (în ordinea numelor)
2. `supabase/seed.sql`: 3 roots, 6 membri, 2 pending (ANA-1001, BOG-1002, CRI-1003, DAN-2001 … IOA-2006, MAR-3001, RAD-3002)
3. `supabase/seed_team.sql`: echipa: IRI-2026 (root), ALI-2026 (member), RAI-2026 (pending). Re-rulați-l ca să resetați demo-ul.

### 4. Testare fără login: header-ul `x-demo-user`
În dev, orice request poate fi făcut „ca” un utilizator, după public ID:
```bash
curl localhost:3000/api/join-requests/incoming -H "x-demo-user: ALI-2026"
```
Rulați `curl` dintr-un terminal **bash/WSL** (nu PowerShell). Pe un build de producție, header-ul merge doar cu `ALLOW_DEMO_USER=1`.
