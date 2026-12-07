import hashlib
import json
import subprocess
import tempfile
from pathlib import Path

import edge_tts
from services.tts_service import (
    AUDIO_DIR,
    FFMPEG_EXE,
    estimate_word_timestamps,
    get_mp3_duration_ms,
    synthesize_gtts_to_file,
    translate_text,
)


async def synthesize_podcast(
    script: str,
    language: str = "en-IN",
    host_voice: str = "en-IN-NeerjaNeural",
    guest_voice: str = "en-IN-PrabhatNeural",
    auto_translate: bool = True,
):
    lines = [line.strip() for line in script.splitlines() if line.strip()]
    target_lang = language.split("-")[0].lower()
    segments_data = []

    for line in lines:
        if line.lower().startswith("host:"):
            speaker, text = "Host", line.split(":", 1)[1].strip()
            voice = host_voice
        elif line.lower().startswith("guest:"):
            speaker, text = "Guest", line.split(":", 1)[1].strip()
            voice = guest_voice
        else:
            speaker, text = "Host", line
            voice = host_voice

        if text:
            if auto_translate:
                text = translate_text(text, target_lang)
            segments_data.append((speaker, voice, text))

    if not segments_data:
        raise ValueError("Script is empty. Use 'Host: ...' and 'Guest: ...' lines.")

    cache_key = hashlib.sha256(
        f"pod_v5|{language}|{host_voice}|{guest_voice}|{segments_data}".encode()
    ).hexdigest()[:16]
    final_path = AUDIO_DIR / f"podcast_{cache_key}.mp3"
    meta_path = AUDIO_DIR / f"podcast_{cache_key}.json"

    if final_path.exists() and final_path.stat().st_size > 0 and meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        return {
            "audio_url": f"/audio/{final_path.name}",
            "cached": True,
            "turns": len(segments_data),
            "word_timestamps": meta["word_timestamps"],
        }

    pause_ms = 350
    all_timestamps = []
    offset_ms = 0.0

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        silence_path = tmp / "silence.mp3"
        subprocess.run(
            [
                FFMPEG_EXE, "-y", "-f", "lavfi",
                "-i", "anullsrc=r=24000:cl=mono",
                "-t", str(pause_ms / 1000.0),
                "-b:a", "48k",
                str(silence_path),
            ],
            check=True,
            capture_output=True,
        )

        concat_lines = []

        for idx, (speaker, voice, text) in enumerate(segments_data):
            part_path = tmp / f"part_{idx}.mp3"
            seg_timestamps = []
            used_fallback = False

            try:
                communicate = edge_tts.Communicate(text=text, voice=voice)
                with open(part_path, "wb") as f:
                    async for chunk in communicate.stream():
                        if chunk["type"] == "audio":
                            f.write(chunk["data"])
                        elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                            start_ms = round(offset_ms + (chunk["offset"] / 10_000), 2)
                            end_ms = round(
                                offset_ms + ((chunk["offset"] + chunk["duration"]) / 10_000), 2
                            )
                            seg_timestamps.append(
                                {
                                    "word": chunk["text"],
                                    "speaker": speaker,
                                    "start_ms": start_ms,
                                    "end_ms": end_ms,
                                }
                            )
                if not part_path.exists() or part_path.stat().st_size == 0:
                    raise RuntimeError("Empty podcast segment from edge-tts")
            except Exception as e:
                print(f"Podcast edge-tts failed ({e}), using gTTS fallback for {speaker}")
                used_fallback = True
                synthesize_gtts_to_file(
                    text, language, part_path, alt_accent=(speaker == "Guest")
                )

            part_duration_ms = get_mp3_duration_ms(part_path)
            if used_fallback or not seg_timestamps:
                seg_timestamps = estimate_word_timestamps(
                    text, part_duration_ms, offset_ms=offset_ms, speaker=speaker
                )

            all_timestamps.extend(seg_timestamps)
            offset_ms += part_duration_ms + pause_ms

            concat_lines.append(f"file '{part_path.as_posix()}'")
            concat_lines.append(f"file '{silence_path.as_posix()}'")

        concat_txt = tmp / "concat.txt"
        concat_txt.write_text("\n".join(concat_lines), encoding="utf-8")

        subprocess.run(
            [
                FFMPEG_EXE, "-y", "-f", "concat", "-safe", "0",
                "-i", str(concat_txt),
                "-ar", "24000", "-ac", "1", "-b:a", "64k",
                str(final_path),
            ],
            check=True,
            capture_output=True,
        )

    meta_path.write_text(
        json.dumps({"word_timestamps": all_timestamps}, ensure_ascii=False),
        encoding="utf-8",
    )

    return {
        "audio_url": f"/audio/{final_path.name}",
        "cached": False,
        "turns": len(segments_data),
        "word_timestamps": all_timestamps,
    }
