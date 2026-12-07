from pydantic import BaseModel, Field, field_validator
from typing import List

class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=5000)
    language: str = Field(default="en-IN")
    voice: str = Field(default="en-IN-NeerjaNeural")
    rate: str = Field(default="+0%", pattern=r"^[+-]\d{1,2}%$")
    pitch: str = Field(default="+0Hz", pattern=r"^[+-]\d{1,2}Hz$")
    auto_translate: bool = Field(default=True)

    @field_validator("text")
    @classmethod
    def strip_and_check(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Text cannot be empty.")
        return cleaned

class WordTimestamp(BaseModel):
    word: str
    start_ms: float
    end_ms: float

class TTSResponse(BaseModel):
    success: bool
    audio_url: str
    cached: bool
    spoken_text: str
    duration_ms: float
    word_timestamps: List[WordTimestamp]
