"""
NovelLens AI — VieNeu-TTS Local/Self-Hosted GPU Worker Node (RTX 3050 6GB optimized).
Exposes an OpenAI-compatible POST /v1/audio/speech endpoint with:
- X-Internal-Secret / Bearer auth guard (for Render Backend proxy)
- Bounded asyncio.Semaphore concurrency queue to prevent CUDA OOM on 6GB VRAM GPUs
- Bounded disk LRU audio cache (WAV/MP3) for instant multi-user replay
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import os
import re
import shutil
import subprocess
import tempfile
import textwrap
import time
import unicodedata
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
VIDEO_FPS = max(1, min(30, int(os.getenv("VIENEU_VIDEO_FPS", "8"))))
VIDEO_RES = os.getenv("VIENEU_VIDEO_RES", "1280x720").strip() or "1280x720"
VIDEO_FONT = os.getenv("VIENEU_VIDEO_FONT", "").strip() or ("Segoe UI" if os.name == "nt" else "DejaVu Serif")
_NVENC_AVAILABLE: Optional[bool] = None


def _has_nvenc() -> bool:
    global _NVENC_AVAILABLE
    if _NVENC_AVAILABLE is not None:
        return _NVENC_AVAILABLE
    if not FFMPEG_BIN or not torch.cuda.is_available():
        _NVENC_AVAILABLE = False
        return False
    try:
        proc = subprocess.run(
            [
                FFMPEG_BIN,
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=64x64:r=2:d=0.5",
                "-c:v",
                "h264_nvenc",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            timeout=10,
        )
        _NVENC_AVAILABLE = proc.returncode == 0
    except Exception:
        _NVENC_AVAILABLE = False
    return _NVENC_AVAILABLE

CACHE_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(
    title="NovelLens VieNeu-TTS GPU Worker",
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
)

gpu_semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
video_semaphore = asyncio.Semaphore(1)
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
            "video_fps": VIDEO_FPS,
            "video_res": VIDEO_RES,
            "video_font": VIDEO_FONT,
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


# ---------------------------------------------------------------------------
# Ultra-Fast FFmpeg Audiobook Video Renderer (POST /v1/video/render -> .mp4)
# Runs on CPU via video_semaphore (does NOT block RTX 3050 TTS synthesis!)
# ---------------------------------------------------------------------------
class VideoRenderRequest(BaseModel):
    title: str = Field(default="NovelLens Audiobook")
    text: str = Field(..., min_length=1)
    audio_base64: str = Field(default="")
    chunks_base64: Optional[list[str]] = Field(default=None)
    chunk_texts: Optional[list[str]] = Field(default=None)
    audio_mime: str = Field(default="audio/mpeg")
    playback_rate: float = Field(default=1.15, ge=0.85, le=1.8)


def _split_display_sentences(raw_text: str) -> list[dict[str, Any]]:
    """Split chapter text into paragraphs & display sentences while preserving paragraph breaks."""
    raw = unicodedata.normalize("NFC", str(raw_text or "").replace("\r\n", "\n").replace("\r", "\n"))
    raw_paras = [re.sub(r"[ \t]+", " ", p).strip() for p in raw.split("\n") if p.strip()]
    if not raw_paras:
        return []

    out: list[dict[str, Any]] = []
    for para in raw_paras:
        parts = re.findall(r"[^.!?…]+(?:[.!?…]+[\"”'’)\]]*|$)", para) or [para]
        first_in_para = True
        for p in parts:
            t = p.strip()
            if not t:
                continue
            if len(t) > 160:
                subs = re.split(r"(?<=[,;:\-—])\s+", t)
                buf = ""
                for sub in subs:
                    if buf and len(buf) + 1 + len(sub) > 135:
                        out.append({"text": buf.strip(), "new_para": first_in_para})
                        first_in_para = False
                        buf = sub
                    else:
                        buf = f"{buf} {sub}".strip() if buf else sub
                if buf.strip():
                    out.append({"text": buf.strip(), "new_para": first_in_para})
                    first_in_para = False
            else:
                out.append({"text": t, "new_para": first_in_para})
                first_in_para = False
    return out or [{"text": raw.strip(), "new_para": True}]


def _fmt_ass_time(sec: float) -> str:
    s = max(0.0, float(sec))
    h = int(s // 3600)
    m = int((s % 3600) // 60)
    rem = s % 60
    return f"{h}:{m:02d}:{rem:05.2f}"


def _esc_ass(text: str) -> str:
    return (
        unicodedata.normalize("NFC", str(text or ""))
        .replace("\\", "\\\\")
        .replace("{", "\\{")
        .replace("}", "\\}")
        .replace("\r", "")
        .replace("\n", "\\N")
    )


def _probe_audio_duration(audio_path: Path) -> float:
    ffprobe_bin = shutil.which("ffprobe")
    if ffprobe_bin:
        try:
            proc = subprocess.run(
                [
                    ffprobe_bin,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(audio_path),
                ],
                capture_output=True,
                text=True,
                timeout=15,
            )
            val = float(proc.stdout.strip())
            if val > 0:
                return val
        except Exception:
            pass
    # Fallback: parse Duration: HH:MM:SS.xx from ffmpeg -i stderr
    proc = subprocess.run(
        [FFMPEG_BIN, "-hide_banner", "-i", str(audio_path)],
        capture_output=True,
        text=True,
        timeout=15,
    )
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
    if m:
        return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    return 0.0


def _detect_silence_midpoints(audio_path: Path, rate: float = 1.0) -> list[float]:
    """Run a fast FFmpeg silencedetect pass (<0.3s) to locate real inter-sentence pause midpoints (scaled by playback rate)."""
    if not FFMPEG_BIN:
        return []
    try:
        proc = subprocess.run(
            [
                FFMPEG_BIN,
                "-hide_banner",
                "-i",
                str(audio_path),
                "-af",
                "silencedetect=noise=-32dB:d=0.18",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        stderr = proc.stderr or ""
        starts = [float(m.group(1)) for m in re.finditer(r"silence_start:\s*([0-9.]+)", stderr)]
        ends = [float(m.group(1)) for m in re.finditer(r"silence_end:\s*([0-9.]+)", stderr)]
        mids: list[float] = []
        for i in range(min(len(starts), len(ends))):
            if ends[i] > starts[i]:
                mids.append(((starts[i] + ends[i]) * 0.5) / max(0.5, rate))
        return mids
    except Exception:
        return []


def _group_sentences_to_tts_chunks(
    sentences: list[dict[str, Any]],
    first_chunk_max: int = 140,
    max_chars: int = 480,
) -> list[list[dict[str, Any]]]:
    """Mirror tts-player.js buildSentenceQueue chunking so R2 chunk indices align 1:1 with text groups."""
    groups: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    cur_len = 0
    for s in sentences:
        t = str(s.get("text") or "").strip()
        if not t:
            continue
        limit = first_chunk_max if len(groups) == 0 else max_chars
        if cur and cur_len + 1 + len(t) > limit:
            groups.append(cur)
            cur = [s]
            cur_len = len(t)
        else:
            cur.append(s)
            cur_len = cur_len + 1 + len(t) if cur_len > 0 else len(t)
    if cur:
        groups.append(cur)
    return groups


def _compute_sentence_timings(
    sentences: list[dict[str, Any]],
    total_sec: float,
    chunk_durs_out: Optional[list[float]] = None,
    chunk_texts: Optional[list[str]] = None,
    silence_mids: Optional[list[float]] = None,
) -> list[tuple[float, float, dict[str, Any]]]:
    """
    Compute exact (start_sec, end_sec, sentence) tuples:
    1. Anchor every chunk to its EXACT decoded audio duration (eliminates cumulative drift!).
    2. Inside each chunk, distribute by natural speech weight and snap boundaries monotonically
       to real FFmpeg silencedetect pause midpoints!
    """
    def _weight(s: dict[str, Any]) -> float:
        raw_s = str(s.get("text") or "")
        punct = raw_s.count(",") + raw_s.count(";") + raw_s.count("—") + raw_s.count(":")
        return max(10.0, len(raw_s) + 12.0 + punct * 4.5 + (5.0 if s.get("new_para") else 0.0))

    def _snap_boundaries(est_times: list[float], seg_start: float, seg_end: float) -> list[float]:
        if not silence_mids or len(est_times) <= 2:
            return est_times
        snapped = list(est_times)
        # Interior boundaries only (keep seg_start and seg_end pinned!)
        for i in range(1, len(snapped) - 1):
            t_est = snapped[i]
            prev_t = snapped[i - 1]
            next_t = snapped[i + 1]
            # Search window: at most +/- 1.4s and never crossing neighbor boundaries
            lo = max(prev_t + 0.35, t_est - 1.4)
            hi = min(next_t - 0.35, t_est + 1.4)
            if lo >= hi:
                continue
            best_mid = None
            best_dist = 999.0
            for m in silence_mids:
                if lo <= m <= hi:
                    d = abs(m - t_est)
                    if d < best_dist:
                        best_dist = d
                        best_mid = m
            if best_mid is not None:
                snapped[i] = best_mid
        snapped[0] = seg_start
        snapped[-1] = seg_end
        return snapped

    timed: list[tuple[float, float, dict[str, Any]]] = []

    # Case 1: Exact per-chunk texts + per-chunk decoded durations
    if chunk_durs_out and chunk_texts and len(chunk_durs_out) == len(chunk_texts):
        t_cur = 0.0
        for dur, c_txt in zip(chunk_durs_out, chunk_texts):
            c_sents = _split_display_sentences(c_txt)
            if not c_sents:
                t_cur += dur
                continue
            ws = [_weight(s) for s in c_sents]
            tot_w = max(1.0, sum(ws))
            bounds = [t_cur]
            acc = t_cur
            for w in ws:
                acc += dur * (w / tot_w)
                bounds.append(acc)
            bounds[-1] = t_cur + dur
            bounds = _snap_boundaries(bounds, t_cur, t_cur + dur)
            for idx, s in enumerate(c_sents):
                timed.append((bounds[idx], bounds[idx + 1], s))
            t_cur += dur
        if timed:
            return timed

    # Case 2: R2 chunk durations without explicit chunk_texts -> align via matching tts-player chunking
    if chunk_durs_out and len(chunk_durs_out) >= 2:
        groups = _group_sentences_to_tts_chunks(sentences, first_chunk_max=140, max_chars=480)
        k = len(chunk_durs_out)
        if len(groups) == k or abs(len(groups) - k) <= max(2, int(k * 0.2)):
            # If R2 only cached the first K chunks of a longer chapter, render those K chunks in exact sync!
            if len(groups) > k:
                # Merge overflow into last chunk ONLY if diff <= 2; otherwise trim partial R2 recording cleanly
                if len(groups) - k <= 2:
                    merged_tail = [s for g in groups[k - 1 :] for s in g]
                    groups = groups[: k - 1] + [merged_tail]
                else:
                    groups = groups[:k]
            elif len(groups) < k:
                # Re-bucket proportionally by sentence weight across exact K chunk durations
                groups = []
            if len(groups) == k:
                t_cur = 0.0
                for dur, c_sents in zip(chunk_durs_out, groups):
                    ws = [_weight(s) for s in c_sents]
                    tot_w = max(1.0, sum(ws))
                    bounds = [t_cur]
                    acc = t_cur
                    for w in ws:
                        acc += dur * (w / tot_w)
                        bounds.append(acc)
                    bounds[-1] = t_cur + dur
                    bounds = _snap_boundaries(bounds, t_cur, t_cur + dur)
                    for idx, s in enumerate(c_sents):
                        timed.append((bounds[idx], bounds[idx + 1], s))
                    t_cur += dur
                if timed:
                    return timed

    # Case 3: Single merged audio -> weight-distributed + silence-snapped across total_sec
    ws = [_weight(s) for s in sentences]
    tot_w = max(1.0, sum(ws))
    bounds = [0.0]
    acc = 0.0
    for w in ws:
        acc += total_sec * (w / tot_w)
        bounds.append(acc)
    bounds[-1] = total_sec
    bounds = _snap_boundaries(bounds, 0.0, total_sec)
    for idx, s in enumerate(sentences):
        timed.append((bounds[idx], bounds[idx + 1], s))
    return timed


def _build_focus_ass(
    title: str,
    sentences: list[dict[str, Any]],
    total_sec: float,
    chunk_durs_out: Optional[list[float]] = None,
    chunk_texts: Optional[list[str]] = None,
    silence_mids: Optional[list[float]] = None,
) -> str:
    r"""
    Build a smooth-scrolling web-reader book page in ASS:
    - Every sentence is pre-wrapped to exact line counts with \an7 (top-left) anchoring so lines NEVER overlap.
    - Sentence timings are anchored to exact per-chunk audio durations + FFmpeg silencedetect pauses!
    - Camera glides smoothly upward via ASS \move(...) just like smooth-scrolling on the web extension!
    """
    if not sentences:
        sentences = [{"text": title or "NovelLens Audiobook", "new_para": True}]

    timed = _compute_sentence_timings(
        sentences,
        total_sec,
        chunk_durs_out=chunk_durs_out,
        chunk_texts=chunk_texts,
        silence_mids=silence_mids,
    )

    # Pre-wrap every timed sentence and compute exact vertical document coordinates (1280x720 virtual PlayRes -> crisp 1080p)
    wrap_cols = 64
    line_h = 34
    sent_gap = 10
    para_gap = 24
    margin_x = 220

    layout: list[dict[str, Any]] = []
    cursor_y = 60.0
    for idx, (t0, t1, item) in enumerate(timed):
        raw_s = item["text"] if isinstance(item, dict) else str(item)
        new_para = bool(item.get("new_para", True)) if isinstance(item, dict) else True
        wrapped_lines = textwrap.wrap(raw_s, width=wrap_cols, break_long_words=False, break_on_hyphens=False) or [raw_s]
        height = len(wrapped_lines) * line_h
        if idx > 0:
            cursor_y += para_gap if new_para else sent_gap
        layout.append(
            {
                "ass_text": "\\N".join(_esc_ass(ln) for ln in wrapped_lines),
                "y": cursor_y,
                "h": height,
                "t0": t0,
                "t1": t1,
            }
        )
        cursor_y += height

    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        "PlayResX: 1280",
        "PlayResY: 720",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        # Surrounding book lines: crisp dark ink #18181B, comfortable 23pt book size, top-left anchor (\an7)
        f"Style: Context,{VIDEO_FONT},23,&H001B1818,&H001B1818,&H00FFFFFF,&H00FFFFFF,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1",
        # Active focused sentence: crisp dark ink #18181B inside soft warm-amber marker #FDE4B8 (BGR: B8E4FD)
        f"Style: Active,{VIDEO_FONT},23,&H001B1818,&H001B1818,&H00B8E4FD,&H00B8E4FD,0,0,0,0,100,100,0,0,3,6,0,7,0,0,0,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]

    # Compute smooth camera target Y for each active sentence (keep focused sentence gently centered around y=320)
    max_cam_y = max(0.0, cursor_y - 620.0)
    cam_targets = [
        min(max_cam_y, max(0.0, it["y"] + it["h"] * 0.5 - 320.0))
        for it in layout
    ]

    for idx, active_item in enumerate(layout):
        seg_dur = max(0.08, active_item["t1"] - active_item["t0"])
        t_start = _fmt_ass_time(active_item["t0"])
        t_end = _fmt_ass_time(min(total_sec, active_item["t1"]))

        prev_cam = cam_targets[idx - 1] if idx > 0 else cam_targets[0]
        next_cam = cam_targets[idx]
        move_ms = min(380, max(120, int(seg_dur * 1000 * 0.45)))

        # Emit only sentences visible on-screen during this transition
        for j, item in enumerate(layout):
            y1 = item["y"] - prev_cam
            y2 = item["y"] - next_cam
            if (y1 + item["h"] < -60 and y2 + item["h"] < -60) or (y1 > 780 and y2 > 780):
                continue
            style = "Active" if j == idx else "Context"
            layer = 2 if j == idx else 1
            if abs(y2 - y1) >= 2.0:
                pos_tag = f"\\an7\\move({margin_x},{round(y1)},{margin_x},{round(y2)},0,{move_ms})"
            else:
                pos_tag = f"\\an7\\pos({margin_x},{round(y2)})"
            lines.append(
                f"Dialogue: {layer},{t_start},{t_end},{style},,0,0,0,,{{{pos_tag}}}{item['ass_text']}"
            )

    return "\n".join(lines) + "\n"


def _build_ffmpeg_video_cmd(
    audio_filename: str,
    out_filename: str,
    out_dur: float,
    rate: float,
    use_nvenc: bool,
) -> list[str]:
    gop = str(max(2, VIDEO_FPS * 5))
    v_codec = (
        ["-c:v", "h264_nvenc", "-preset", "p1", "-cq", "22", "-g", gop]
        if use_nvenc
        else ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-crf", "20", "-g", gop]
    )
    return [
        FFMPEG_BIN,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"color=c=#FFFFFF:s={VIDEO_RES}:r={VIDEO_FPS}:d={out_dur + 0.25:.2f}",
        "-i",
        audio_filename,
        "-vf",
        "ass=subs.ass",
        "-af",
        f"atempo={rate:.2f}",
        *v_codec,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "-shortest",
        out_filename,
    ]


def _render_video_sync(req: VideoRenderRequest) -> tuple[bytes, float, str]:
    if not FFMPEG_BIN:
        raise RuntimeError("FFmpeg is not installed on this worker node.")

    raw_chunks: list[bytes] = []
    if req.chunks_base64 and len(req.chunks_base64) > 0:
        for b64 in req.chunks_base64:
            if not b64:
                continue
            raw = base64.b64decode(b64)
            if len(raw) >= 128:
                raw_chunks.append(raw)
    elif req.audio_base64:
        raw = base64.b64decode(req.audio_base64)
        if len(raw) >= 128:
            raw_chunks.append(raw)

    if not raw_chunks:
        raise ValueError("Audio payload is empty.")

    rate = max(0.85, min(1.8, float(req.playback_rate or 1.15)))

    with tempfile.TemporaryDirectory(prefix="novellens_vid_") as tmpdir:
        tmp = Path(tmpdir)
        ass_path = tmp / "subs.ass"
        out_path = tmp / "output.mp4"
        merged_wav = tmp / "merged.wav"

        chunk_durs_out: Optional[list[float]] = None
        if len(raw_chunks) > 1:
            # Decode & measure each individual chunk cleanly (eliminates MP3 Xing/VBR header concat drift!)
            concat_lines: list[str] = []
            durs: list[float] = []
            for i, c_bytes in enumerate(raw_chunks):
                c_ext = "wav" if "wav" in req.audio_mime.lower() or c_bytes[:4] == b"RIFF" else "mp3"
                c_path = tmp / f"chunk_{i:04d}.{c_ext}"
                c_path.write_bytes(c_bytes)
                d_raw = _probe_audio_duration(c_path)
                if d_raw <= 0:
                    continue
                durs.append(d_raw / rate)
                concat_lines.append(f"file '{c_path.name}'")
            if not concat_lines:
                raise RuntimeError("Could not decode any audio chunks.")
            list_path = tmp / "concat.txt"
            list_path.write_text("\n".join(concat_lines) + "\n", encoding="utf-8")
            # Losslessly decode concatenated chunks into one clean PCM WAV for exact duration & silence detection
            c_proc = subprocess.run(
                [
                    FFMPEG_BIN,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    list_path.name,
                    "-ar",
                    "24000",
                    "-ac",
                    "1",
                    merged_wav.name,
                ],
                cwd=str(tmp),
                capture_output=True,
                text=True,
                timeout=45,
            )
            if c_proc.returncode != 0 or not merged_wav.is_file():
                raise RuntimeError(f"Audio concat failed: {(c_proc.stderr or '')[:240]}")
            audio_path = merged_wav
            raw_dur = _probe_audio_duration(audio_path)
            # Normalize per-chunk durations so sum(chunk_durs_out) == raw_dur / rate exactly
            out_dur = max(0.5, raw_dur / rate)
            sum_d = sum(durs)
            if sum_d > 0:
                scale = out_dur / sum_d
                chunk_durs_out = [d * scale for d in durs]
        else:
            c_bytes = raw_chunks[0]
            c_ext = "wav" if "wav" in req.audio_mime.lower() or c_bytes[:4] == b"RIFF" else "mp3"
            raw_path = tmp / f"input.{c_ext}"
            raw_path.write_bytes(c_bytes)
            # Decode single MP3/WAV to clean PCM WAV so ffprobe duration is 100% sample-accurate (never VBR-header skewed!)
            d_proc = subprocess.run(
                [
                    FFMPEG_BIN,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    raw_path.name,
                    "-ar",
                    "24000",
                    "-ac",
                    "1",
                    merged_wav.name,
                ],
                cwd=str(tmp),
                capture_output=True,
                text=True,
                timeout=30,
            )
            audio_path = merged_wav if (d_proc.returncode == 0 and merged_wav.is_file()) else raw_path
            raw_dur = _probe_audio_duration(audio_path)
            if raw_dur <= 0:
                raise RuntimeError("Could not determine audio duration.")
            out_dur = max(0.5, raw_dur / rate)

        silence_mids = _detect_silence_midpoints(audio_path, rate=rate)
        sentences = _split_display_sentences(req.text)
        ass_content = _build_focus_ass(
            req.title,
            sentences,
            out_dur,
            chunk_durs_out=chunk_durs_out,
            chunk_texts=req.chunk_texts,
            silence_mids=silence_mids,
        )
        ass_path.write_text(ass_content, encoding="utf-8-sig")

        use_nvenc = _has_nvenc()
        encoder_used = "h264_nvenc" if use_nvenc else "libx264"
        # Run ffmpeg with cwd=tmp so relative "ass=subs.ass" avoids Windows drive-letter colon escaping issues!
        cmd = _build_ffmpeg_video_cmd(audio_path.name, out_path.name, out_dur, rate, use_nvenc)
        proc = subprocess.run(cmd, cwd=str(tmp), capture_output=True, text=True, timeout=120)
        if (proc.returncode != 0 or not out_path.is_file()) and use_nvenc:
            # Seamless fallback to CPU libx264 if NVENC fails at runtime
            encoder_used = "libx264"
            cmd = _build_ffmpeg_video_cmd(audio_path.name, out_path.name, out_dur, rate, False)
            proc = subprocess.run(cmd, cwd=str(tmp), capture_output=True, text=True, timeout=120)
        if proc.returncode != 0 or not out_path.is_file():
            raise RuntimeError(f"FFmpeg failed: {(proc.stderr or '')[:300]}")
        return out_path.read_bytes(), out_dur, encoder_used


@app.post("/v1/video/render")
async def render_video(
    req: VideoRenderRequest,
    x_internal_secret: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
) -> Response:
    verify_secret(x_internal_secret, authorization)
    if not FFMPEG_BIN:
        raise HTTPException(status_code=501, detail="FFmpeg not installed on worker.")
    try:
        await asyncio.wait_for(video_semaphore.acquire(), timeout=15.0)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=503, detail="Video renderer busy; please retry shortly.")
    try:
        t0 = time.time()
        loop = asyncio.get_running_loop()
        mp4_bytes, out_dur, encoder_used = await loop.run_in_executor(None, _render_video_sync, req)
        render_ms = int((time.time() - t0) * 1000)
        return Response(
            content=mp4_bytes,
            media_type="video/mp4",
            headers={
                "X-Video-Engine": "ffmpeg-fast",
                "X-Video-Encoder": encoder_used,
                "X-Video-Fps": str(VIDEO_FPS),
                "X-Video-Duration": str(round(out_dur)),
                "X-Video-Render-Ms": str(render_ms),
            },
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Video render failed: {exc}") from exc
    finally:
        video_semaphore.release()
