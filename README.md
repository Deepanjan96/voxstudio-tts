# VoxStudio — Neural Text-to-Speech & Podcast Studio

A full-stack Text-to-Speech web application built with **React + Tailwind CSS** and **Python FastAPI**, featuring real-time word-level karaoke highlighting, automatic multi-language translation, PDF/DOCX document extraction, 2-speaker podcast synthesis, SHA-256 audio caching, and SQLite history/analytics.

## Live Links
- **Live App:** https://voxstudio-tts.onrender.com
- **Interactive API Docs (Swagger):** https://voxstudio-tts.onrender.com/docs
- **Project Demo Videos:** https://drive.google.com/drive/folders/1otPGBcZ3ZH9bPth1YGcQudI4yKJSc05_?usp=sharing
- **GitHub Repository:** https://github.com/Deepanjan96/voxstudio-tts

> **Note:** Hosted on Render's free tier—if the instance has spun down from inactivity, the first request may take ~50 seconds to wake up.

## Submission Deliverables

| # | Deliverable | Link / Location |
| :--- | :--- | :--- |
| 1 | **Source Code** | [`frontend/`](frontend/) & [`backend/`](backend/) |
| 2 | **GitHub Repository** | [github.com/Deepanjan96/voxstudio-tts](https://github.com/Deepanjan96/voxstudio-tts) |
| 3 | **README Documentation** | [`README.md`](README.md) (this page) |
| 4 | **Database Schema** | [SQLite Schema Section](#database-schema-sqlite) |
| 5 | **API Documentation** | [Swagger UI (Live)](https://voxstudio-tts.onrender.com/docs) • [Endpoints Table](#api-endpoints) |
| 6 | **UI Screenshots** | [`screenshots/`](screenshots/) • [Embedded Below](#ui-screenshots) |
| 7 | **Deployment URL** | [https://voxstudio-tts.onrender.com](https://voxstudio-tts.onrender.com) |
| 8 | **Postman Collection** | [`postman/`](postman/) |
| 9 | **Project Presentation** | [`docs/`](docs/) |
| 10 | **Project Demonstration** | [Watch Demo Videos (Google Drive)](https://drive.google.com/drive/folders/1otPGBcZ3ZH9bPth1YGcQudI4yKJSc05_?usp=sharing) |

## Key Features
- **Neural Multi-Language TTS:** Supports English (India/US), Hindi, Bengali, Marathi, Gujarati, Tamil, Spanish, French, and German with adjustable speed and pitch.
- **Auto-Translation:** Automatically translates input text into the target voice's language prior to synthesis.
- **Live Karaoke Word Sync:** Captures word-boundary timestamps (`WordBoundary`) and syncs playback on an interactive `wavesurfer.js` waveform—click any word to seek immediately.
- **2-Speaker Podcast Studio:** Converts `Host:` and `Guest:` scripts into a multi-voice conversation stitched with natural pauses into a single downloadable MP3.
- **Document Upload:** Extracts text directly from `.pdf`, `.docx`, and `.txt` files.
- **SHA-256 Caching & Rate Limiting:** Prevents duplicate TTS synthesis and protects API endpoints (`slowapi`).
- **History, Favorites & Analytics:** Persists generated clips in SQLite with favorite filtering and live usage metrics.

## Project Structure
- `frontend/` — React (Vite) + Tailwind CSS + WaveSurfer.js (`src/App.jsx`)
- `backend/` — Python FastAPI REST API (`main.py`, `schemas/tts_schema.py`, `services/`)
- `postman/` — Exported Postman API Collection
- `docs/` — Project Presentation (`.pptx`)
- `screenshots/` — UI Screenshots
- `requirements.txt` — Python dependencies

## Database Schema (SQLite)
Table: `history`
- `id` (INTEGER PRIMARY KEY AUTOINCREMENT)
- `mode` (TEXT — `single` or `podcast`)
- `text_preview` (TEXT)
- `language` (TEXT)
- `voice` (TEXT)
- `audio_url` (TEXT)
- `is_favorite` (INTEGER — `0` or `1`)
- `created_at` (TEXT)

## API Endpoints
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check (`{"status": "ok"}`) |
| `GET` | `/api/voices?language=en-IN` | List neural voices filtered by locale |
| `POST` | `/api/tts` | Generate speech MP3 + word-level timestamps |
| `POST` | `/api/tts/podcast` | Stitch 2-speaker Host/Guest MP3 + word timestamps |
| `POST` | `/api/extract` | Extract text from uploaded PDF, DOCX, or TXT |
| `GET` | `/api/history` | Retrieve saved speech history & favorites |
| `PATCH` | `/api/history/{id}/favorite` | Toggle favourite status for a saved audio clip |
| `DELETE` | `/api/history/{id}` | Delete a saved clip from history |
| `GET` | `/api/analytics` | Fetch total clips, podcasts, favorites, and top language |

## Local Setup
1. **Backend:** Run `pip install -r requirements.txt` and then `uvicorn main:app --reload` inside `backend/`.
2. **Frontend:** Run `npm install` and then `npm run dev` inside `frontend/`.

## UI Screenshots

### Single Voice — English (India) & Live Word Sync
![Single Voice English India](screenshots/Sing_En_IN.jpeg)

### Single Voice — Auto-Translation (Bengali)
![Single Voice Bengali](screenshots/Sing_Beng.jpeg)

### 2-Speaker Podcast Studio — English (India)
![2-Speaker Podcast English India](screenshots/Dual_En_IN.jpeg)

### 2-Speaker Podcast Studio — Auto-Translation (Bengali)
![2-Speaker Podcast Bengali](screenshots/Dual_Beng.jpeg)
