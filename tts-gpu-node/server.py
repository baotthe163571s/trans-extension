"""
NovelLens AI — VieNeu-TTS Local/Self-Hosted GPU Worker Node (RTX 3050 6GB optimized).
Exposes an OpenAI-compatible POST /v1/audio/speech endpoint with:
- X-Internal-Secret / Bearer auth guard (for Render Backend proxy)
- Bounded asyncio.Semaphore concurrency queue to prevent CUDA OOM on 6GB VRAM GPUs
- Bounded disk LRU audio cache (WAV/MP3) for instant multi-user replay
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import os
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any, Optional

import soundfile as sf
import torch
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
INTERNAL_SECRET = os.getenv("VIENEU_INTERNAL_SECRET", "").strip()
MAX_CONCURRENCY = max(1, int(os.getenv("VIENEU_MAX_CONCURRENCY", "1")))
QUEUE_TIMEOUT_SEC = max(3.0, float(os.getenv("VIENEU_QUEUE_TIMEOUT_SEC", "20")))
MAX_TEXT_CHARS = max(200, int(os.getenv("VIENEU_MAX_TEXT_CHARS", "1600")))
CACHE_DIR = Path(os.getenv("VIENEU_CACHE_DIR", "./cache"))
MAX_CACHE_FILES = max(0, int(os.getenv("VIENEU_MAX_CACHE_FILES", "500")))
DEFAULT_VOICE = os.getenv("VIENEU_DEFAULT_VOICE", "Bình").strip() or "Bình"
BACKBONE_REPO = os.getenv("VIENEU_BACKBONE_REPO", "").strip()
DEVICE_PREF = os.getenv("VIENEU_DEVICE", "auto").strip().lower()
FFMPEG_BIN = shutil.which("ffmpeg")

CACHE_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(
    title="NovelLens VieNeu-TTS GPU Worker",
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
)

gpu_semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
tts_engine: Any = None
available_voices: list[dict[str, str]] = []
active_jobs = 0
queued_jobs = 0
started_at = time.time()


# ---------------------------------------------------------------------------
# Helpers: Auth, Cache, Audio Encoding
# ---------------------------------------------------------------------------
def verify_secret(x_internal_secret: Optional[str], authorization: Optional[str]) -> None:
    if not INTERNAL_SECRET:
        return
    if x_internal_secret and x_internal_secret.strip() == INTERNAL_SECRET:
        return
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
        if token == INTERNAL_SECRET:
            return
    raise HTTPException(status_code=401, detail="Unauthorized: invalid internal secret.")


def build_cache_key(text: str, voice: str, speed: float, fmt: str) -> str:
    raw = f"{voice}|{speed:.2f}|{fmt}|{text}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def read_cache(key: str, ext: str) -> Optional[bytes]:
    if MAX_CACHE_FILES <= 0:
        return None
    p = CACHE_DIR / f"{key}.{ext}"
    if p.is_file():
        try:
            os.utime(p, None)  # bump mtime for LRU
            return p.read_bytes()
        except OSError:
            return None
    return None


def write_cache(key: str, ext: str, data: bytes) -> None:
    if MAX_CACHE_FILES <= 0 or not data:
        return
    p = CACHE_DIR / f"{key}.{ext}"
    try:
        p.write_bytes(data)
        files = sorted(CACHE_DIR.glob("*.*"), key=lambda f: f.stat().st_mtime)
        overflow = len(files) - MAX_CACHE_FILES
        for old in files[: max(0, overflow)]:
            old.unlink(missing_ok=True)
    except OSError:
        pass


def encode_wav_bytes(audio_array: Any, sample_rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, audio_array, sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def wav_to_mp3_bytes(wav_bytes: bytes) -> Optional[bytes]:
    if not FFMPEG_BIN:
        return None
    try:
        proc = subprocess.run(
            [
                FFMPEG_BIN,
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "wav",
                "-i",
                "pipe:0",
                "-codec:a",
                "libmp3lame",
                "-b:a",
                "96k",
                "-f",
                "mp3",
                "pipe:1",
            ],
            input=wav_bytes,
            capture_output=True,
            timeout=15,
            check=True,
        )
        return proc.stdout if proc.stdout else None
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Engine Lifecycle
# ---------------------------------------------------------------------------
def load_vieneu_engine() -> None:
    global tts_engine, available_voices
    from vieneu import Vieneu  # type: ignore

    use_cuda = DEVICE_PREF == "cuda" or (DEVICE_PREF == "auto" and torch.cuda.is_available())
    kwargs: dict[str, Any] = {}
    if BACKBONE_REPO:
        kwargs["backbone_repo"] = BACKBONE_REPO
    if use_cuda:
        kwargs["backbone_device"] = "cuda"
        kwargs["codec_device"] = "cuda"
    else:
        kwargs["backbone_device"] = "cpu"
        kwargs["codec_device"] = "cpu"

    try:
        tts_engine = Vieneu(**kwargs)
    except TypeError:
        # Fallback if SDK signature differs slightly across versions
        tts_engine = Vieneu()

    voices: list[dict[str, str]] = []
    if hasattr(tts_engine, "list_preset_voices"):
        try:
            raw_voices = tts_engine.list_preset_voices()
            if isinstance(raw_voices, list):
                for item in raw_voices:
                    if isinstance(item, (list, tuple)) and len(item) >= 2:
                        voices.append({"id": str(item[1]), "label": str(item[0])})
                    elif isinstance(item, dict):
                        vid = str(item.get("id") or item.get("voice_id") or item.get("name") or "")
                        lbl = str(item.get("label") or item.get("name") or vid)
                        if vid:
                            voices.append({"id": vid, "label": lbl})
                    elif isinstance(item, str):
                        voices.append({"id": item, "label": item})
        except Exception:
            pass

    if not voices:
        voices = [
            {"id": "Bình", "label": "Bình (Nam miền Bắc — Tự nhiên)"},
            {"id": "Tuyên", "label": "Tuyên (Nam — Trầm ấm)"},
            {"id": "Ngọc", "label": "Ngọc (Nữ miền Bắc — Dịu dàng)"},
            {"id": "Ly", "label": "Ly (Nữ miền Nam — Truyền cảm)"},
        ]
    available_voices = voices


def resolve_preset_voice(voice_name: str) -> Any:
    if not tts_engine or not hasattr(tts_engine, "get_preset_voice"):
        return None
    target = (voice_name or DEFAULT_VOICE).strip()
    if target.lower().startswith("vieneu:"):
        target = target.split(":", 1)[1].strip()
    try:
        return tts_engine.get_preset_voice(target)
    except Exception:
        # Try matching by id or label prefix
        for v in available_voices:
            if target.lower() in (v["id"].lower(), v["label"].lower()):
                try:
                    return tts_engine.get_preset_voice(v["id"])
                except Exception:
                    pass
        try:
            return tts_engine.get_preset_voice()
        except Exception:
            return None


def synthesize_sync(text: str, voice_name: str) -> tuple[bytes, int]:
    if tts_engine is None:
        raise RuntimeError("VieNeu engine is not initialized.")
    preset = resolve_preset_voice(voice_name)
    if preset is not None:
        audio = tts_engine.infer(text=text, voice=preset)
    else:
        audio = tts_engine.infer(text=text)
    sample_rate = int(getattr(tts_engine, "sample_rate", 24000) or 24000)
    wav_bytes = encode_wav_bytes(audio, sample_rate)
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
    return wav_bytes, sample_rate


@app.on_event("startup")
async def on_startup() -> None:
    loop = asyncio.get_running_loop()
    await loop.run_in_executor(None, load_vieneu_engine)


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------
class SpeechRequest(BaseModel):
    model: str = Field(default="vieneu-tts")
    input: str = Field(..., min_length=1)
    voice: str = Field(default=DEFAULT_VOICE)
    response_format: str = Field(default="mp3")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)


@app.get("/health")
async def health() -> JSONResponse:
    cuda_ok = torch.cuda.is_available()
    gpu_info: dict[str, Any] = {"cuda": cuda_ok}
    if cuda_ok:
        props = torch.cuda.get_device_properties(0)
        gpu_info.update(
            {
                "name": props.name,
                "vram_total_mb": round(props.total_memory / (1024 * 1024)),
                "vram_allocated_mb": round(torch.cuda.memory_allocated(0) / (1024 * 1024)),
            }
        )
    return JSONResponse(
        {
            "ok": tts_engine is not None,
            "engine": "vieneu-gpu" if cuda_ok else "vieneu-cpu",
            "uptime_sec": round(time.time() - started_at, 1),
            "gpu": gpu_info,
            "concurrency": {"max": MAX_CONCURRENCY, "active": active_jobs, "queued": queued_jobs},
            "ffmpeg": bool(FFMPEG_BIN),
            "voices_count": len(available_voices),
        }
    )


@app.get("/v1/voices")
async def list_voices(
    x_internal_secret: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
) -> JSONResponse:
    verify_secret(x_internal_secret, authorization)
    return JSONResponse({"ok": True, "voices": available_voices})


@app.post("/v1/audio/speech")
async def create_speech(
    req: SpeechRequest,
    x_internal_secret: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
) -> Response:
    global active_jobs, queued_jobs
    verify_secret(x_internal_secret, authorization)

    text = " ".join(req.input.split()).strip()
    if not text:
        raise HTTPException(status_code=400, detail="Input text is empty.")
    if len(text) > MAX_TEXT_CHARS:
        text = text[:MAX_TEXT_CHARS]

    want_mp3 = req.response_format.lower() == "mp3" and bool(FFMPEG_BIN)
    ext = "mp3" if want_mp3 else "wav"
    mime = "audio/mpeg" if want_mp3 else "audio/wav"

    cache_key = build_cache_key(text, req.voice, req.speed, ext)
    cached = read_cache(cache_key, ext)
    if cached:
        return Response(
            content=cached,
            media_type=mime,
            headers={"X-TTS-Engine": "vieneu-gpu", "X-TTS-Cached": "1"},
        )

    queued_jobs += 1
    try:
        try:
            await asyncio.wait_for(gpu_semaphore.acquire(), timeout=QUEUE_TIMEOUT_SEC)
        except asyncio.TimeoutError:
            raise HTTPException(
                status_code=503,
                detail="GPU TTS queue is busy; please retry or fallback.",
            )
    finally:
        queued_jobs = max(0, queued_jobs - 1)

    active_jobs += 1
    try:
        loop = asyncio.get_running_loop()
        wav_bytes, _ = await loop.run_in_executor(None, synthesize_sync, text, req.voice)
        output_bytes = wav_to_mp3_bytes(wav_bytes) if want_mp3 else wav_bytes
        if not output_bytes:
            output_bytes = wav_bytes
            ext = "wav"
            mime = "audio/wav"

        write_cache(cache_key, ext, output_bytes)
        return Response(
            content=output_bytes,
            media_type=mime,
            headers={"X-TTS-Engine": "vieneu-gpu", "X-TTS-Cached": "0"},
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"VieNeu synthesis failed: {exc}") from exc
    finally:
        active_jobs = max(0, active_jobs - 1)
        gpu_semaphore.release()
