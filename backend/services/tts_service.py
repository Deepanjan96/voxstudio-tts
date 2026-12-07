import hashlib
import json
import urllib.parse
import urllib.request
from pathlib import Path
import edge_tts

AUDIO_DIR = Path(__file__).resolve().parent.parent / "generated_audio"
AUDIO_DIR.mkdir(parents=True, exist_ok=True)


def _translate_google(text: str, target_lang: str) -> str | None:
    try:
        encoded = urllib.parse.quote(text)
        url = (
            f"https://translate.googleapis.com/translate_a/single"
            f"?client=gtx&sl=auto&tl={target_lang}&dt=t&q={encoded}"
        )
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            translated = "".join(part[0] for part in data[0] if part and part[0])
            return translated.strip() or None
    except Exception as e:
        print(f"Google translate error [{target_lang}]: {e}")
        return None


def _translate_mymemory(text: str, target_lang: str) -> str | None:
    try:
        encoded = urllib.parse.quote(text[:500])
        url = f"https://api.mymemory.translated.net/get?q={encoded}&langpair=en|{target_lang}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            translated = data.get("responseData", {}).get("translatedText")
            if not translated or translated.upper().startswith("MYMEMORY WARNING"):
                return None
            return translated.strip()
    except Exception as e:
        print(f"MyMemory translate error [{target_lang}]: {e}")
        return None


def translate_text(text: str, target_lang: str) -> str:
    """Translate text into target_lang (e.g. 'hi', 'bn', 'gu', 'de'), with fallback."""
    if not text or not text.strip() or not target_lang:
        return text
    if target_lang == "en":
        return text

    translated = _translate_google(text, target_lang)
    if translated and translated != text:
        print(f"Translated [{target_lang}] via Google")
        return translated

    fallback = _translate_mymemory(text, target_lang)
    if fallback:
        print(f"Translated [{target_lang}] via MyMemory fallback")
        return fallback

    print(f"All translation providers failed for [{target_lang}], keeping original text")
    return text


async def list_available_voices(language_prefix: str | None = None):
    voices = await edge_tts.list_voices()
    if language_prefix:
        voices = [
            v for v in voices if v["Locale"].lower().startswith(language_prefix.lower())
        ]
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
    text: str,
    language: str,
    voice: str,
    rate: str,
    pitch: str,
    auto_translate: bool = True,
):
    spoken_text = text

    if auto_translate:
        target_lang = language.split("-")[0].lower()
        spoken_text = translate_text(text, target_lang)

    cache_key = hashlib.sha256(
        f"v4|{spoken_text}|{voice}|{rate}|{pitch}".encode()
    ).hexdigest()[:16]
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

    communicate = edge_tts.Communicate(
        text=spoken_text,
        voice=voice,
        rate=rate,
        pitch=pitch,
    )
    word_timestamps = []

    with open(audio_path, "wb") as f:
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                f.write(chunk["data"])
            elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                start_ms = round(chunk["offset"] / 10_000, 2)
                end_ms = round((chunk["offset"] + chunk["duration"]) / 10_000, 2)
                word_timestamps.append(
                    {
                        "word": chunk["text"],
                        "start_ms": start_ms,
                        "end_ms": end_ms,
                    }
                )

    duration_ms = word_timestamps[-1]["end_ms"] if word_timestamps else 0.0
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
