"""Read-only: report which contract tables exist in Supabase and how many rows each has."""
from db import client

TABLES = ["users", "relations", "join_requests", "challenges", "answers", "vouches",
          "flags", "notifications", "trust_events", "users_with_trust"]

sb = client()
for t in TABLES:
    try:
        res = sb.table(t).select("*", count="exact").limit(1).execute()
        print(f"{t:18} ok   rows={res.count}")
    except Exception as e:  # noqa: BLE001
        msg = str(e).splitlines()[0][:110]
        print(f"{t:18} MISSING/ERROR: {msg}")
