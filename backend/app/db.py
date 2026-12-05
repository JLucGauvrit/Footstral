"""Client ClickHouse Cloud (clickhouse-connect, HTTPS port 8443)."""

import os
from functools import lru_cache

import clickhouse_connect
from clickhouse_connect.driver.client import Client
from clickhouse_connect.driver.exceptions import OperationalError


@lru_cache(maxsize=1)
def get_client() -> Client:
    # Tolère "https://abc.clickhouse.cloud:8443/" comme "abc.clickhouse.cloud".
    host = (os.getenv("CLICKHOUSE_HOST") or "").strip()
    host = host.removeprefix("https://").removeprefix("http://").split("/")[0].split(":")[0]
    if not host:
        raise RuntimeError("CLICKHOUSE_HOST n'est pas défini dans .env")
    return clickhouse_connect.get_client(
        host=host,
        port=int(os.getenv("CLICKHOUSE_PORT", "8443")),
        username=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
        database=os.getenv("CLICKHOUSE_DATABASE", "default"),
        secure=os.getenv("CLICKHOUSE_SECURE", "true").lower() == "true",
        # Concurrent requests share this client and use no session state.
        autogenerate_session_id=False,
    )


def query(sql: str, parameters: dict | None = None) -> list[dict]:
    """Exécute une requête SELECT et renvoie les lignes sous forme de dicts."""
    try:
        result = get_client().query(sql, parameters=parameters or {})
    except OperationalError:
        # ClickHouse Cloud répond parfois en plus de 10 s au premier appel (réveil du service) :
        # une seconde tentative suffit, et une lecture peut être rejouée sans effet de bord.
        result = get_client().query(sql, parameters=parameters or {})
    return [dict(zip(result.column_names, row)) for row in result.result_rows]
