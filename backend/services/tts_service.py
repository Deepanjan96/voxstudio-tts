import hashlib
import json
import urllib.parse
import urllib.request
from pathlib import Path
import edge_tts

AUDIO_DIR = Path("/kaggle/working/voxstudio-tts/backend/generated_audio")
AUDIO_DIR.mkdir(parents=True, exist_ok=True)

def translate_text(text: str, target_lang: str) -> str:
    """Fast, reliable free translation via Google's public endpoint."""
    try:
        encoded = urllib.parse.quote(text)
        url = f"https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={target_lang}&dt=t&q={encoded}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            translated = "".join(part[0] for part in data[0] if part[0])
            print(f"✅ Translated to [{target_lang}]: {translated[:80]}...")
            return translated
    except Exception as e:
        print(f"⚠️ Translation failed for [{target_lang}]: {e}")
        return text

async def list_available_voices(language_prefix: str | None = None):
    voices = await edge_tts.list_voices()
    if language_prefix:
        voices = [v for v in voices if v["Locale"].lower().startswith(language_prefix.lower())]
    return [
        {
            "name": v["ShortName"],
            "friendly_name": v["FriendlyName"],
            "locale": v["Locale"],
            "gender": v["Gender"],
        }
        for v in voices
    ]

async def synthesize_with_timestamps(
    text: str, language: str, voice: str, rate: str, pitch: str, auto_translate: bool = True
):
    spoken_text = text

    # 1. Auto-translate text to the selected language (e.g., "bn-IN" -> "bn", "hi-IN" -> "hi")
    if auto_translate:
        target_lang = language.split("-")[0].lower()
        spoken_text = translate_text(text, target_lang)

    # 2. Check cache
    cache_key = hashlib.sha256(f"v3|{spoken_text}|{voice}|{rate}|{pitch}".encode()).hexdigest()[:16]
    audio_path = AUDIO_DIR / f"{cache_key}.mp3"
    meta_path = AUDIO_DIR / f"{cache_key}.json"

    if audio_path.exists() and meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        return {
            "audio_url": f"/audio/{audio_path.name}",
            "cached": True,
            "spoken_text": meta["spoken_text"],
            "duration_ms": meta["duration_ms"],
            "word_timestamps": meta["word_timestamps"],
        }

    # 3. Synthesize with WordBoundary for live karaoke highlighting
    communicate = edge_tts.Communicate(
        text=spoken_text,
        voice=voice,
        rate=rate,
        pitch=pitch,
        boundary="WordBoundary",
    )
    word_timestamps = []

    with open(audio_path, "wb") as f:
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                f.write(chunk["data"])
            elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                start_ms = round(chunk["offset"] / 10_000, 2)
                end_ms = round((chunk["offset"] + chunk["duration"]) / 10_000, 2)
                word_timestamps.append({
                    "word": chunk["text"],
                    "start_ms": start_ms,
                    "end_ms": end_ms,
                })

    duration_ms = word_timestamps[-1]["end_ms"] if word_timestamps else 0.0
    meta_path.write_text(
        json.dumps({
            "spoken_text": spoken_text,
            "duration_ms": duration_ms,
            "word_timestamps": word_timestamps,
        }, ensure_ascii=False),
        encoding="utf-8",
    )

    return {
        "audio_url": f"/audio/{audio_path.name}",
        "cached": False,
        "spoken_text": spoken_text,
        "duration_ms": duration_ms,
        "word_timestamps": word_timestamps,
    }
