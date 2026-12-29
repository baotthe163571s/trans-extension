FROM python:3.11-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/root/.cache/huggingface

# System deps required by VieNeu-TTS (eSpeak NG phonemizer + libsndfile + ffmpeg + crisp Vietnamese fonts for video rendering)
RUN apt-get update && apt-get install -y --no-install-recommends \
    espeak-ng \
    libespeak-ng1 \
    libsndfile1 \
    ffmpeg \
    fontconfig \
    fonts-dejavu-core \
    fonts-liberation \
    curl \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install VieNeu-TTS with CUDA support + pinned transformers (single clean torch install, ~8GB lighter than pytorch base)
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir \
      "vieneu[cuda]" \
      "transformers==4.57.6" \
      fastapi \
      "uvicorn[standard]" \
      soundfile \
      pydantic

COPY server.py /app/server.py

RUN mkdir -p /data/cache

EXPOSE 23333

CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "23333", "--workers", "1"]
