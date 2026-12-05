"""Shared Supabase client for the /graph scripts (service-role key, server-side only)."""
import os
from pathlib import Path

from dotenv import load_dotenv
from supabase import Client, create_client

load_dotenv(Path(__file__).with_name(".env"))


def client() -> Client:
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in graph/.env")
    return create_client(url, key)


def fetch_all(sb: Client, table: str, columns: str = "*", page: int = 1000, **eq) -> list[dict]:
    """Read every row of a table (PostgREST caps each response, so page through it)."""
    rows: list[dict] = []
    start = 0
    while True:
        q = sb.table(table).select(columns)
        for col, val in eq.items():
            q = q.eq(col, val)
        batch = q.range(start, start + page - 1).execute().data
        rows.extend(batch)
        if len(batch) < page:
            return rows
        start += page
