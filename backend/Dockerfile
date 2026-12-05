FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt requirements-replay.txt ./
# Replay (Timestral + ClickHouse embarqué) : torch CPU uniquement, sinon pip
# tire les roues CUDA (plusieurs Go). INSTALL_REPLAY=false pour une image légère.
ARG INSTALL_REPLAY=true
RUN if [ "$INSTALL_REPLAY" = "true" ]; then \
        pip install --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 \
        && pip install -r requirements-replay.txt; \
    else \
        pip install -r requirements.txt; \
    fi

COPY app ./app

# Cache Hugging Face (poids Timestral) monté en volume pour survivre aux rebuilds.
RUN useradd --create-home appuser \
    && mkdir -p /home/appuser/.cache/huggingface /tmp/replay \
    && chown -R appuser:appuser /home/appuser/.cache /tmp/replay
USER appuser

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
