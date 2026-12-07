from pathlib import Path
from fastapi import FastAPI, HTTPException, Request, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.util import get_remote_address
from slowapi.errors import RateLimitExceeded

from schemas.tts_schema import TTSRequest, TTSResponse
from services.tts_service import AUDIO_DIR, list_available_voices, synthesize_with_timestamps
from services.file_service import extract_text_from_file
from services.podcast_service import synthesize_podcast
from services.db_service import (
    init_db,
    save_history,
    get_history,
    toggle_favorite,
    delete_history_item,
    get_analytics,
)

init_db()

limiter = Limiter(key_func=get_remote_address)
app = FastAPI(title="VoxStudio TTS API", version="3.1.0")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/audio", StaticFiles(directory=str(AUDIO_DIR)), name="audio")

class PodcastRequest(BaseModel):
    script: str = Field(..., min_length=5, max_length=8000)
    language: str = Field(default="en-IN")
    host_voice: str = Field(default="en-IN-NeerjaNeural")
    guest_voice: str = Field(default="en-IN-PrabhatNeural")

@app.get("/api/health")
async def health_check():
    return {"status": "ok"}

@app.get("/api/voices")
async def get_voices(language: str | None = None):
    try:
        voices = await list_available_voices(language)
        return {"success": True, "count": len(voices), "voices": voices}
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"TTS provider unavailable: {e}")

@app.post("/api/tts", response_model=TTSResponse)
@limiter.limit("20/minute")
async def generate_tts(request: Request, payload: TTSRequest):
    try:
        valid_voices = await list_available_voices(payload.language)
        if not any(v["name"] == payload.voice for v in valid_voices):
            raise HTTPException(status_code=400, detail="Selected voice does not match the chosen language.")
        result = await synthesize_with_timestamps(
            text=payload.text,
            language=payload.language,
            voice=payload.voice,
            rate=payload.rate,
            pitch=payload.pitch,
            auto_translate=payload.auto_translate,
        )
        save_history("single", result["spoken_text"], payload.language, payload.voice, result["audio_url"])
        return {"success": True, **result}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Audio generation failed: {e}")

@app.post("/api/extract")
async def extract_document(file: UploadFile = File(...)):
    try:
        content = await file.read()
        if len(content) > 5 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="File too large (max 5 MB).")
        extracted = extract_text_from_file(file.filename, content)
        if not extracted:
            raise HTTPException(status_code=400, detail="No readable text found in file.")
        return {"success": True, "filename": file.filename, "text": extracted[:5000]}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not read file: {e}")

@app.post("/api/tts/podcast")
@limiter.limit("10/minute")
async def generate_podcast(request: Request, payload: PodcastRequest):
    try:
        result = await synthesize_podcast(
            script=payload.script,
            language=payload.language,
            host_voice=payload.host_voice,
            guest_voice=payload.guest_voice,
        )
        save_history(
            "podcast",
            payload.script,
            payload.language,
            f"{payload.host_voice} & {payload.guest_voice}",
            result["audio_url"],
        )
        return {"success": True, **result}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Podcast generation failed: {e}")

@app.get("/api/history")
async def list_history(favorites_only: bool = False):
    return {"success": True, "items": get_history(favorites_only)}

@app.patch("/api/history/{item_id}/favorite")
async def favorite_item(item_id: int):
    toggle_favorite(item_id)
    return {"success": True}

@app.delete("/api/history/{item_id}")
async def remove_item(item_id: int):
    delete_history_item(item_id)
    return {"success": True}

@app.get("/api/analytics")
async def analytics():
    return {"success": True, **get_analytics()}

FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
