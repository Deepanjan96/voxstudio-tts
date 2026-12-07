import hashlib
import html
import inspect
import json
import re
import subprocess
import urllib.parse
import urllib.request
from pathlib import Path

import edge_tts
import imageio_ffmpeg
from deep_translator import GoogleTranslator
from gtts import gTTS

AUDIO_DIR = Path(__file__).resolve().parent.parent / "generated_audio"
AUDIO_DIR.mkdir(parents=True, exist_ok=True)
FFMPEG_EXE = imageio_ffmpeg.get_ffmpeg_exe()

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    )
}

FALLBACK_VOICES = [
    {"name": "en-IN-NeerjaNeural", "friendly_name": "Neerja (India)", "locale": "en-IN", "gender": "Female"},
    {"name": "en-IN-PrabhatNeural", "friendly_name": "Prabhat (India)", "locale": "en-IN", "gender": "Male"},
    {"name": "en-US-JennyNeural", "friendly_name": "Jenny (US)", "locale": "en-US", "gender": "Female"},
    {"name": "en-US-GuyNeural", "friendly_name": "Guy (US)", "locale": "en-US", "gender": "Male"},
    {"name": "hi-IN-SwaraNeural", "friendly_name": "Swara (Hindi)", "locale": "hi-IN", "gender": "Female"},
    {"name": "hi-IN-MadhurNeural", "friendly_name": "Madhur (Hindi)", "locale": "hi-IN", "gender": "Male"},
    {"name": "bn-IN-TanishaaNeural", "friendly_name": "Tanishaa (Bengali)", "locale": "bn-IN", "gender": "Female"},
    {"name": "bn-IN-BashkarNeural", "friendly_name": "Bashkar (Bengali)", "locale": "bn-IN", "gender": "Male"},
    {"name": "mr-IN-AarohiNeural", "friendly_name": "Aarohi (Marathi)", "locale": "mr-IN", "gender": "Female"},
    {"name": "mr-IN-ManoharNeural", "friendly_name": "Manohar (Marathi)", "locale": "mr-IN", "gender": "Male"},
    {"name": "gu-IN-DhwaniNeural", "friendly_name": "Dhwani (Gujarati)", "locale": "gu-IN", "gender": "Female"},
    {"name": "gu-IN-NiranjanNeural", "friendly_name": "Niranjan (Gujarati)", "locale": "gu-IN", "gender": "Male"},
    {"name": "ta-IN-PallaviNeural", "friendly_name": "Pallavi (Tamil)", "locale": "ta-IN", "gender": "Female"},
    {"name": "ta-IN-ValluvarNeural", "friendly_name": "Valluvar (Tamil)", "locale": "ta-IN", "gender": "Male"},
    {"name": "es-ES-ElviraNeural", "friendly_name": "Elvira (Spanish)", "locale": "es-ES", "gender": "Female"},
    {"name": "fr-FR-DeniseNeural", "friendly_name": "Denise (French)", "locale": "fr-FR", "gender": "Female"},
    {"name": "de-DE-KatjaNeural", "friendly_name": "Katja (German)", "locale": "de-DE", "gender": "Female"},
]

_VOICES_CACHE: list[dict] | None = None
_SUPPORTS_BOUNDARY = "boundary" in inspect.signature(edge_tts.Communicate.__init__).parameters


def get_mp3_duration_ms(mp3_path: Path) -> float:
    proc = subprocess.run([FFMPEG_EXE, "-i", str(mp3_path)], capture_output=True, text=True)
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+\.\d+)", proc.stderr)
    if match:
        hours, mins, secs = int(match.group(1)), int(match.group(2)), float(match.group(3))
        return (hours * 3600 + mins * 60 + secs) * 1000.0
    return 0.0


def estimate_word_timestamps(
    text: str,
    duration_ms: float,
    offset_ms: float = 0.0,
    speaker: str | None = None,
) -> list[dict]:
    words = text.split()
    if not words or duration_ms <= 0:
        return []
    total_chars = sum(max(len(w), 1) for w in words)
    cursor = offset_ms
    timestamps = []
    for word in words:
        w_dur = duration_ms * (max(len(word), 1) / total_chars)
        entry = {
            "word": word,
            "start_ms": round(cursor, 2),
            "end_ms": round(cursor + w_dur, 2),
        }
        if speaker is not None:
            entry["speaker"] = speaker
        timestamps.append(entry)
        cursor += w_dur
    return timestamps


def _sanitize_text(text: str) -> str:
    cleaned = text.replace("→", " to ").replace("←", " from ")
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", cleaned)
    return cleaned.strip()


def _chunk_text(text: str, max_len: int = 350) -> list[str]:
    chunks: list[str] = []
    for para in text.splitlines():
        para = para.strip()
        if not para:
            continue
        if len(para) <= max_len:
            chunks.append(para)
            continue
        sentences = re.split(r"(?<=[.!?])\s+", para)
        current = ""
        for sent in sentences:
            if len(current) + len(sent) + 1 <= max_len:
                current = f"{current} {sent}".strip()
            else:
                if current:
                    chunks.append(current)
                while len(sent) > max_len:
                    split_at = sent.rfind(" ", 0, max_len)
                    if split_at == -1:
                        split_at = max_len
                    chunks.append(sent[:split_at].strip())
                    sent = sent[split_at:].strip()
                current = sent
        if current:
            chunks.append(current)
    return chunks or [text]


def _translate_deep(chunk: str, target_lang: str) -> str | None:
    try:
        res = GoogleTranslator(source="auto", target=target_lang).translate(chunk)
        return res.strip() if res else None
    except Exception as e:
        print(f"deep-translator error [{target_lang}]: {e}")
        return None


def _translate_mymemory(chunk: str, target_lang: str) -> str | None:
    try:
        params = urllib.parse.urlencode(
            {
                "q": chunk[:350],
                "langpair": f"en|{target_lang}",
                "de": "voxstudio.app@gmail.com",
            }
        )
        url = f"https://api.mymemory.translated.net/get?{params}"
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if data.get("responseStatus") != 200 or data.get("quotaFinished"):
                return None
            translated = data.get("responseData", {}).get("translatedText", "")
            if not translated or "MYMEMORY WARNING" in translated.upper():
                return None
            return html.unescape(translated).strip()
    except Exception as e:
        print(f"MyMemory translate error [{target_lang}]: {e}")
        return None


def translate_text(text: str, target_lang: str) -> str:
    text = _sanitize_text(text)
    if not text or not target_lang or target_lang == "en":
        return text

    non_ascii = sum(1 for ch in text if ord(ch) > 127)
    if non_ascii / max(len(text), 1) > 0.3 and target_lang in ("hi", "bn", "mr", "gu", "ta"):
        return text

    translated_chunks = []
    for chunk in _chunk_text(text, max_len=350):
        translated = _translate_mymemory(chunk, target_lang) or _translate_deep(chunk, target_lang)
        translated_chunks.append(translated or chunk)
    return "\n".join(translated_chunks)


def synthesize_gtts_to_file(
    text: str,
    language: str,
    output_path: Path,
    rate: str = "+0%",
    alt_accent: bool = False,
) -> None:
    lang_code = language.split("-")[0].lower()
    tld = "com"
    if lang_code == "en":
        if alt_accent:
            tld = "co.uk"
        elif "in" in language.lower():
            tld = "co.in"
    slow = False
    try:
        rate_val = int(rate.replace("%", "").replace("+", ""))
        slow = rate_val <= -20
    except Exception:
        pass
    tts = gTTS(text=text, lang=lang_code, tld=tld, slow=slow)
    tts.save(str(output_path))


async def list_available_voices(language_prefix: str | None = None):
    global _VOICES_CACHE
    if _VOICES_CACHE is None:
        try:
            voices = await edge_tts.list_voices()
            _VOICES_CACHE = [
                {
                    "name": v["ShortName"],
                    "friendly_name": v["FriendlyName"],
                    "locale": v["Locale"],
                    "gender": v["Gender"],
                }
                for v in voices
            ]
        except Exception as e:
            print(f"list_voices fallback used: {e}")
            formatted = FALLBACK_VOICES
            if language_prefix:
                formatted = [
                    v for v in formatted if v["locale"].lower().startswith(language_prefix.lower())
                ]
            return formatted

    formatted = _VOICES_CACHE
    if language_prefix:
        formatted = [
            v for v in formatted if v["locale"].lower().startswith(language_prefix.lower())
        ]
    return formatted


async def synthesize_with_timestamps(
    text: str,
    language: str,
    voice: str,
    rate: str,
    pitch: str,
    auto_translate: bool = True,
):
    spoken_text = _sanitize_text(text)

    if auto_translate:
        target_lang = language.split("-")[0].lower()
        spoken_text = translate_text(spoken_text, target_lang)

    cache_key = hashlib.sha256(
        f"v8|{spoken_text}|{language}|{voice}|{rate}|{pitch}".encode()
    ).hexdigest()[:16]
    audio_path = AUDIO_DIR / f"{cache_key}.mp3"
    meta_path = AUDIO_DIR / f"{cache_key}.json"

    if audio_path.exists() and audio_path.stat().st_size > 0 and meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        return {
            "audio_url": f"/audio/{audio_path.name}",
            "cached": True,
            "spoken_text": meta["spoken_text"],
            "duration_ms": meta["duration_ms"],
            "word_timestamps": meta["word_timestamps"],
        }

    word_events = []
    sentence_events = []
    used_fallback = False

    try:
        kwargs = {"text": spoken_text, "voice": voice}
        if _SUPPORTS_BOUNDARY:
            kwargs["boundary"] = "WordBoundary"
        if rate and rate != "+0%":
            kwargs["rate"] = rate
        if pitch and pitch != "+0Hz":
            kwargs["pitch"] = pitch

        communicate = edge_tts.Communicate(**kwargs)
        with open(audio_path, "wb") as f:
            async for chunk in communicate.stream():
                if chunk["type"] == "audio":
                    f.write(chunk["data"])
                elif chunk["type"] == "WordBoundary":
                    start_ms = round(chunk["offset"] / 10_000, 2)
                    end_ms = round((chunk["offset"] + chunk["duration"]) / 10_000, 2)
                    word_events.append(
                        {"word": chunk["text"], "start_ms": start_ms, "end_ms": end_ms}
                    )
                elif chunk["type"] == "SentenceBoundary":
                    start_ms = round(chunk["offset"] / 10_000, 2)
                    dur_ms = round(chunk["duration"] / 10_000, 2)
                    sentence_events.extend(
                        estimate_word_timestamps(chunk["text"], dur_ms, offset_ms=start_ms)
                    )

        if not audio_path.exists() or audio_path.stat().st_size == 0:
            raise RuntimeError("Empty audio returned by edge-tts")
    except Exception as e:
        print(f"edge-tts failed ({e}), switching to gTTS fallback")
        used_fallback = True
        synthesize_gtts_to_file(spoken_text, language, audio_path, rate=rate)

    duration_ms = get_mp3_duration_ms(audio_path)
    word_timestamps = word_events or sentence_events
    if used_fallback or not word_timestamps:
        word_timestamps = estimate_word_timestamps(spoken_text, duration_ms)
    elif duration_ms <= 0 and word_timestamps:
        duration_ms = word_timestamps[-1]["end_ms"]

    meta_path.write_text(
        json.dumps(
            {
                "spoken_text": spoken_text,
                "duration_ms": duration_ms,
                "word_timestamps": word_timestamps,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    return {
        "audio_url": f"/audio/{audio_path.name}",
        "cached": False,
        "spoken_text": spoken_text,
        "duration_ms": duration_ms,
        "word_timestamps": word_timestamps,
    }
