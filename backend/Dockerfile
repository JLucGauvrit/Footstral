FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt .
# CPU build of torch (Timestral runs on a plain CPU): about 200 MB instead of 2 GB with CUDA
RUN pip install torch --index-url https://download.pytorch.org/whl/cpu && pip install -r requirements.txt

COPY app ./app

RUN useradd --create-home appuser && mkdir -p /hf && chown appuser /hf
ENV HF_HOME=/hf
USER appuser

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
