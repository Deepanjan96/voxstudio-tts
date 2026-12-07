import hashlib
import json
import re
import subprocess
import tempfile
from pathlib import Path
import edge_tts
import imageio_ffmpeg
from services.tts_service import translate_text

AUDIO_DIR = Path("/kaggle/working/voxstudio-tts/backend/generated_audio")
AUDIO_DIR.mkdir(parents=True, exist_ok=True)
FFMPEG_EXE = imageio_ffmpeg.get_ffmpeg_exe()

def get_mp3_duration_ms(mp3_path: Path) -> float:
    proc = subprocess.run([FFMPEG_EXE, "-i", str(mp3_path)], capture_output=True, text=True)
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+\.\d+)", proc.stderr)
    if match:
        hours, mins, secs = int(match.group(1)), int(match.group(2)), float(match.group(3))
        return (hours * 3600 + mins * 60 + secs) * 1000.0
    return 0.0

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
        f"pod_v3|{language}|{host_voice}|{guest_voice}|{segments_data}".encode()
    ).hexdigest()[:16]
    final_path = AUDIO_DIR / f"podcast_{cache_key}.mp3"
    meta_path = AUDIO_DIR / f"podcast_{cache_key}.json"

    if final_path.exists() and meta_path.exists():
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
            communicate = edge_tts.Communicate(
                text=text,
                voice=voice,
                boundary="WordBoundary",
            )

            with open(part_path, "wb") as f:
                async for chunk in communicate.stream():
                    if chunk["type"] == "audio":
                        f.write(chunk["data"])
                    elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                        start_ms = round(offset_ms + (chunk["offset"] / 10_000), 2)
                        end_ms = round(
                            offset_ms + ((chunk["offset"] + chunk["duration"]) / 10_000), 2
                        )
                        all_timestamps.append({
                            "word": chunk["text"],
                            "speaker": speaker,
                            "start_ms": start_ms,
                            "end_ms": end_ms,
                        })

            part_duration_ms = get_mp3_duration_ms(part_path)
            offset_ms += part_duration_ms + pause_ms

            concat_lines.append(f"file '{part_path.as_posix()}'")
            concat_lines.append(f"file '{silence_path.as_posix()}'")

        concat_txt = tmp / "concat.txt"
        concat_txt.write_text("\n".join(concat_lines), encoding="utf-8")

        subprocess.run(
            [
                FFMPEG_EXE, "-y", "-f", "concat", "-safe", "0",
                "-i", str(concat_txt),
                "-c", "copy",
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
