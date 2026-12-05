"""Local test server: the API and the static pages on one port (in production nginx does this).

Usage: py -3.13 scripts/dev_server.py   then open http://127.0.0.1:8080/loadguard.html
"""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(ROOT / "backend"))
import load_data  # noqa: E402,F401  (loads .env and the Windows certificate store)
import uvicorn  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

from app.main import app  # noqa: E402

app.mount("/", StaticFiles(directory=ROOT / "frontend" / "html", html=True), name="static")
uvicorn.run(app, host="127.0.0.1", port=8080, log_level="warning")
