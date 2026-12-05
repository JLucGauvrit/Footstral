"""Check that ClickHouse, Langfuse and Mistral answer with the keys in .env. Never prints a secret."""

import os
import sys
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

try:  # trust the Windows certificate store (some networks re-sign HTTPS with their own CA)
    import truststore

    truststore.inject_into_ssl()
except ImportError:
    pass

load_dotenv(Path(__file__).resolve().parent.parent / ".env")


def clickhouse_host() -> str:
    """Accept both `abc.clickhouse.cloud` and `https://abc.clickhouse.cloud`."""
    raw = os.getenv("CLICKHOUSE_HOST", "")
    return urlparse(raw).hostname if "://" in raw else raw


def check_clickhouse() -> str:
    import clickhouse_connect

    client = clickhouse_connect.get_client(
        host=clickhouse_host(),
        port=int(os.getenv("CLICKHOUSE_PORT", "8443")),
        username=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        secure=os.getenv("CLICKHOUSE_SECURE", "true").lower() == "true",
    )
    version = client.query("SELECT version()").result_rows[0][0]
    tables = client.query("SELECT count() FROM system.tables WHERE database = currentDatabase()").result_rows[0][0]
    return f"version {version}, {tables} tables in database '{client.database}'"


def check_langfuse() -> str:
    from langfuse import Langfuse

    ok = Langfuse().auth_check()
    return "keys accepted" if ok else "keys REFUSED"


def check_mistral() -> str:
    key = os.getenv("MISTRAL_API_KEY")
    if not key:
        return "MISTRAL_API_KEY is empty"
    import json
    import urllib.request

    req = urllib.request.Request("https://api.mistral.ai/v1/models", headers={"Authorization": f"Bearer {key}"})
    with urllib.request.urlopen(req, timeout=20) as r:
        ids = [m["id"] for m in json.load(r)["data"]]
    wanted = [i for i in ids if "large" in i]
    return f"{len(ids)} models, large: {wanted[:4]}"


if __name__ == "__main__":
    failed = False
    for name, fn in [("ClickHouse", check_clickhouse), ("Langfuse", check_langfuse), ("Mistral", check_mistral)]:
        try:
            print(f"OK   {name}: {fn()}")
        except Exception as exc:  # noqa: BLE001
            failed = True
            print(f"FAIL {name}: {type(exc).__name__}: {str(exc)[:200]}")
    sys.exit(1 if failed else 0)
