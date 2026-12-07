import hashlib
import html
import json
import re
import urllib.parse
import urllib.request
from pathlib import Path
import edge_tts

AUDIO_DIR = Path(__file__).resolve().parent.parent / "generated_audio"
AUDIO_DIR.mkdir(parents=True, exist_ok=True)

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    )
}


def _chunk_text(text: str, max_len: int = 450) -> list[str]:
    """Split long text cleanly along newlines/sentences under max_len chars."""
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


def _translate_google_mobile(text: str, target_lang: str) -> str | None:
    try:
        encoded = urllib.parse.quote(text)
        url = f"https://translate.google.com/m?sl=auto&tl={target_lang}&q={encoded}"
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=10) as resp:
            body = resp.read().decode("utf-8", errors="ignore")
            match = re.search(
                r'<div[^>]*class="result-container"[^>]*>(.*?)</div>',
                body,
                re.DOTALL,
            )
            if match:
                return html.unescape(match.group(1)).strip() or None
    except Exception as e:
        print(f"Google mobile translate error [{target_lang}]: {e}")
    return None


def _translate_google_post(text: str, target_lang: str) -> str | None:
    try:
        url = (
            f"https://translate.googleapis.com/translate_a/single"
            f"?client=gtx&sl=auto&tl={target_lang}&dt=t"
        )
        data = urllib.parse.urlencode({"q": text}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data,
            headers={**HEADERS, "Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
            translated = "".join(part[0] for part in parsed[0] if part and part[0])
            return translated.strip() or None
    except Exception as e:
        print(f"Google POST translate error [{target_lang}]: {e}")
    return None


def _translate_lingva(text: str, target_lang: str) -> str | None:
    encoded = urllib.parse.quote(text, safe="")
    for host in ("https://lingva.ml", "https://lingva.lunar.icu"):
        try:
            url = f"{host}/api/v1/auto/{target_lang}/{encoded}"
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                translated = data.get("translation", "").strip()
                if translated:
                    return translated
        except Exception as e:
            print(f"Lingva ({host}) translate error [{target_lang}]: {e}")
    return None


def _translate_mymemory(text: str, target_lang: str) -> str | None:
    try:
        encoded = urllib.parse.quote(text[:450])
        url = (
            f"https://api.mymemory.translated.net/get"
            f"?q={encoded}&langpair=en|{target_lang}&de=voxstudio.app@gmail.com"
        )
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            translated = data.get("responseData", {}).get("translatedText", "")
            if (
                not translated
                or "MYMEMORY WARNING" in translated.upper()
                or "QUERY LENGTH LIMIT" in translated.upper()
            ):
                return None
            return html.unescape(translated).strip()
    except Exception as e:
        print(f"MyMemory translate error [{target_lang}]: {e}")
    return None


def _translate_chunk(chunk: str, target_lang: str) -> str:
    for name, fn in (
        ("google_mobile", _translate_google_mobile),
        ("google_post", _translate_google_post),
        ("lingva", _translate_lingva),
        ("mymemory", _translate_mymemory),
    ):
        result = fn(chunk, target_lang)
        if result:
            print(f"Translated chunk [{target_lang}] via {name}")
            return result
    print(f"All translators failed for chunk [{target_lang}]")
    return chunk


def translate_text(text: str, target_lang: str) -> str:
    """Translate text into target_lang (e.g. 'hi', 'bn', 'gu', 'de') in chunks."""
    if not text or not text.strip() or not target_lang:
        return text
    if target_lang == "en":
        return text

    chunks = _chunk_text(text, max_len=450)
    translated_chunks = [_translate_chunk(c, target_lang) for c in chunks]
    return "\n".join(translated_chunks)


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
        f"v5|{spoken_text}|{voice}|{rate}|{pitch}".encode()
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
