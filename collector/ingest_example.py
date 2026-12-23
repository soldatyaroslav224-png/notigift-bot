"""Example sender for listings collected outside Cloudflare Workers.

Run with:
  WORKER_URL="https://your-worker.workers.dev" \
  INGEST_SECRET="your-secret" python3 ingest_example.py
"""

import os
import requests

WORKER_URL = os.environ.get(
    "WORKER_URL",
    "https://notigift-bot.YOUR-SUBDOMAIN.workers.dev",
).rstrip("/")
INGEST_SECRET = os.environ.get("INGEST_SECRET", "")


def push_to_worker(listings: list[dict], floors: list[dict] | None = None) -> dict:
    if not WORKER_URL or not INGEST_SECRET:
        raise RuntimeError("Set WORKER_URL and INGEST_SECRET before running the collector")

    payload = {"listings": listings}
    if floors:
        payload["floors"] = floors
    response = requests.post(
        f"{WORKER_URL}/api/ingest",
        headers={
            "Content-Type": "application/json",
            "X-Ingest-Secret": INGEST_SECRET,
        },
        json=payload,
        timeout=15,
    )
    response.raise_for_status()
    return response.json()


if __name__ == "__main__":
    print(push_to_worker([]))
