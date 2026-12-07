import sqlite3
from pathlib import Path
from datetime import datetime

DB_PATH = Path("/kaggle/working/voxstudio-tts/backend/voxstudio.db")

def init_db():
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mode TEXT NOT NULL,
                text_preview TEXT NOT NULL,
                language TEXT NOT NULL,
                voice TEXT NOT NULL,
                audio_url TEXT NOT NULL,
                is_favorite INTEGER DEFAULT 0,
                created_at TEXT NOT NULL
            )
        """)
        conn.commit()

def save_history(mode: str, text: str, language: str, voice: str, audio_url: str):
    preview = text.strip().replace("\n", " ")[:120]
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            INSERT INTO history (mode, text_preview, language, voice, audio_url, is_favorite, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?)
            """,
            (mode, preview, language, voice, audio_url, now),
        )
        conn.commit()

def get_history(favorites_only: bool = False):
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        query = "SELECT * FROM history"
        if favorites_only:
            query += " WHERE is_favorite = 1"
        query += " ORDER BY id DESC LIMIT 30"
        rows = conn.execute(query).fetchall()
        return [dict(r) for r in rows]

def toggle_favorite(item_id: int):
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            "UPDATE history SET is_favorite = CASE WHEN is_favorite = 1 THEN 0 ELSE 1 END WHERE id = ?",
            (item_id,),
        )
        conn.commit()

def delete_history_item(item_id: int):
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("DELETE FROM history WHERE id = ?", (item_id,))
        conn.commit()

def get_analytics():
    with sqlite3.connect(DB_PATH) as conn:
        total = conn.execute("SELECT COUNT(*) FROM history").fetchone()[0]
        podcasts = conn.execute("SELECT COUNT(*) FROM history WHERE mode = 'podcast'").fetchone()[0]
        favorites = conn.execute("SELECT COUNT(*) FROM history WHERE is_favorite = 1").fetchone()[0]
        top_lang_row = conn.execute(
            "SELECT language, COUNT(*) as c FROM history GROUP BY language ORDER BY c DESC LIMIT 1"
        ).fetchone()
        top_lang = top_lang_row[0] if top_lang_row else "—"
        return {
            "total_generated": total,
            "podcasts_created": podcasts,
            "favorites_count": favorites,
            "top_language": top_lang,
        }
