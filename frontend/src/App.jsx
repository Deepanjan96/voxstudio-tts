import { useState, useEffect, useRef } from "react";
import axios from "axios";
import WaveSurfer from "wavesurfer.js";

const LANGUAGES = [
  { code: "en-IN", label: "English (India)" },
  { code: "en-US", label: "English (US)" },
  { code: "hi-IN", label: "Hindi" },
  { code: "bn-IN", label: "Bengali" },
  { code: "mr-IN", label: "Marathi" },
  { code: "gu-IN", label: "Gujarati" },
  { code: "ta-IN", label: "Tamil" },
  { code: "es-ES", label: "Spanish" },
  { code: "fr-FR", label: "French" },
  { code: "de-DE", label: "German" },
];

const SAMPLE_PODCAST = `Host: Welcome back to VoxStudio! Today we're testing multi-speaker neural audio.
Guest: Thanks for having me! Both of our voices are stitched automatically into one seamless MP3.
Host: Just type Host and Guest lines, pick any two voices, and hit generate.`;

const decodeHtml = (str) => {
  const el = document.createElement("textarea");
  el.innerHTML = str;
  return el.value;
};

const splitForTranslation = (input, maxLen = 350) => {
  const cleaned = input.replace(/→/g, " to ").replace(/←/g, " from ");
  const chunks = [];
  for (const rawPara of cleaned.split("\n")) {
    const para = rawPara.trim();
    if (!para) continue;
    if (para.length <= maxLen) {
      chunks.push(para);
      continue;
    }
    const sentences = para.split(/(?<=[.!?])\s+/);
    let current = "";
    for (let sent of sentences) {
      if ((current + " " + sent).trim().length <= maxLen) {
        current = (current + " " + sent).trim();
      } else {
        if (current) chunks.push(current);
        while (sent.length > maxLen) {
          let splitAt = sent.lastIndexOf(" ", maxLen);
          if (splitAt <= 0) splitAt = maxLen;
          chunks.push(sent.slice(0, splitAt).trim());
          sent = sent.slice(splitAt).trim();
        }
        current = sent;
      }
    }
    if (current) chunks.push(current);
  }
  return chunks.length ? chunks : [cleaned];
};

const translateInBrowser = async (input, langCode) => {
  const targetLang = langCode.split("-")[0].toLowerCase();
  if (!input.trim() || targetLang === "en") {
    return { translatedText: input, didTranslate: false };
  }

  const nonAsciiCount = (input.match(/[^\x00-\x7F]/g) || []).length;
  if (
    nonAsciiCount / input.length > 0.3 &&
    ["hi", "bn", "mr", "gu", "ta"].includes(targetLang)
  ) {
    return { translatedText: input, didTranslate: true };
  }

  try {
    const chunks = splitForTranslation(input, 350);
    const results = await Promise.all(
      chunks.map(async (chunk) => {
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
          chunk
        )}&langpair=${encodeURIComponent(`en|${targetLang}`)}&de=voxstudio.app@gmail.com`;
        const resp = await fetch(url);
        if (!resp.ok) return { text: chunk, changed: false };
        const data = await resp.json();
        const raw = data?.responseData?.translatedText;

        if (
          data?.responseStatus === 200 &&
          !data?.quotaFinished &&
          raw &&
          !raw.toUpperCase().includes("MYMEMORY WARNING")
        ) {
          const decoded = decodeHtml(raw).trim();
          return {
            text: decoded,
            changed: decoded.toLowerCase() !== chunk.trim().toLowerCase(),
          };
        }
        return { text: chunk, changed: false };
      })
    );

    return {
      translatedText: results.map((r) => r.text).join("\n"),
      didTranslate: results.some((r) => r.changed),
    };
  } catch {
    return { translatedText: input, didTranslate: false };
  }
};

export default function App() {
  const [mode, setMode] = useState("single");
  const [text, setText] = useState(
    "Welcome to VoxStudio. Upload a PDF or type text to hear neural speech with real-time word highlighting."
  );
  const [podcastScript, setPodcastScript] = useState(SAMPLE_PODCAST);

  const [language, setLanguage] = useState("en-IN");
  const [voices, setVoices] = useState([]);
  const [selectedVoice, setSelectedVoice] = useState("");
  const [hostVoice, setHostVoice] = useState("en-IN-NeerjaNeural");
  const [guestVoice, setGuestVoice] = useState("en-IN-PrabhatNeural");
  const [rate, setRate] = useState(0);
  const [pitch, setPitch] = useState(0);

  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [audioUrl, setAudioUrl] = useState("");
  const [cached, setCached] = useState(false);
  const [timestamps, setTimestamps] = useState([]);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const [history, setHistory] = useState([]);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [stats, setStats] = useState({
    total_generated: 0,
    podcasts_created: 0,
    favorites_count: 0,
    top_language: "—",
  });

  const waveformRef = useRef(null);
  const wavesurferRef = useRef(null);
  const voicesCacheRef = useRef({});

  const loadHistoryAndStats = async (favOnly = favoritesOnly) => {
    try {
      const [hRes, sRes] = await Promise.all([
        axios.get(`/api/history?favorites_only=${favOnly}`),
        axios.get("/api/analytics"),
      ]);
      setHistory(hRes.data.items || []);
      setStats(sRes.data);
    } catch {
      // ignore initial load errors
    }
  };

  useEffect(() => {
    loadHistoryAndStats(favoritesOnly);
  }, [favoritesOnly]);

  useEffect(() => {
    let active = true;
    const applyVoices = (list) => {
      setVoices(list);
      if (list.length > 0) {
        setSelectedVoice(list[0].name);
        setHostVoice(list[0].name);
        setGuestVoice(list[1]?.name || list[0].name);
      }
    };

    const fetchVoices = async () => {
      setError("");
      if (voicesCacheRef.current[language]) {
        applyVoices(voicesCacheRef.current[language]);
        return;
      }
      try {
        setSelectedVoice("");
        const res = await axios.get(`/api/voices?language=${language}`);
        if (!active) return;
        const list = res.data.voices || [];
        if (list.length > 0) {
          voicesCacheRef.current[language] = list;
        }
        applyVoices(list);
      } catch {
        if (!active) return;
        setError("Could not load voices from backend.");
      }
    };
    fetchVoices();
    return () => {
      active = false;
    };
  }, [language]);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTimeMs(0);
    if (!audioUrl || !waveformRef.current) return;
    if (wavesurferRef.current) wavesurferRef.current.destroy();

    const ws = WaveSurfer.create({
      container: waveformRef.current,
      waveColor: "#94a3b8",
      progressColor: "#4f46e5",
      cursorColor: "#4f46e5",
      barWidth: 3,
      barRadius: 3,
      height: 64,
      url: audioUrl,
    });

    ws.on("timeupdate", (time) => setCurrentTimeMs(time * 1000));
    ws.on("play", () => setIsPlaying(true));
    ws.on("pause", () => setIsPlaying(false));
    ws.on("finish", () => setIsPlaying(false));

    wavesurferRef.current = ws;
    return () => {
      setIsPlaying(false);
      ws.destroy();
    };
  }, [audioUrl]);

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await axios.post("/api/extract", formData, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      setText(res.data.text);
    } catch (err) {
      setError(err.response?.data?.detail || "Failed to extract text from file.");
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const handleGenerate = async () => {
    setLoading(true);
    try {
      setError("");
      if (mode === "single") {
        if (!text.trim()) throw new Error("Please enter some text first.");
        const effectiveVoice = selectedVoice || voices[0]?.name || "";
        const rateStr = `${rate >= 0 ? "+" : ""}${rate}%`;
        const pitchStr = `${pitch >= 0 ? "+" : ""}${pitch}Hz`;

        const { translatedText, didTranslate } = await translateInBrowser(text, language);

        const res = await axios.post("/api/tts", {
          text: translatedText,
          language,
          voice: effectiveVoice,
          rate: rateStr,
          pitch: pitchStr,
          auto_translate: !didTranslate,
        });
        setAudioUrl(res.data.audio_url);
        setTimestamps(res.data.word_timestamps || []);
        setCached(res.data.cached);
      } else {
        if (!podcastScript.trim()) throw new Error("Please enter a podcast script.");

        const lines = podcastScript.split("\n");
        const translatedLines = await Promise.all(
          lines
            .filter((line) => line.trim())
            .map(async (line) => {
              const match = line.match(/^(host|guest)\s*:\s*(.*)$/i);
              if (match && match[2].trim()) {
                const { translatedText } = await translateInBrowser(match[2], language);
                return `${match[1]}: ${translatedText}`;
              }
              const { translatedText } = await translateInBrowser(line, language);
              return translatedText;
            })
        );

        const res = await axios.post("/api/tts/podcast", {
          script: translatedLines.join("\n"),
          language,
          host_voice: hostVoice || voices[0]?.name || "",
          guest_voice: guestVoice || voices[1]?.name || voices[0]?.name || "",
        });
        setAudioUrl(res.data.audio_url);
        setTimestamps(res.data.word_timestamps || []);
        setCached(res.data.cached);
      }
      setCurrentTimeMs(0);
      loadHistoryAndStats();
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Generation failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleToggleFav = async (id) => {
    await axios.patch(`/api/history/${id}/favorite`);
    loadHistoryAndStats();
  };

  const handleDelete = async (id) => {
    await axios.delete(`/api/history/${id}`);
    loadHistoryAndStats();
  };

  const handleWordClick = (startMs) => {
    if (!wavesurferRef.current) return;
    wavesurferRef.current.setTime(startMs / 1000);
    wavesurferRef.current.play();
  };

  const activeText = mode === "single" ? text : podcastScript;
  const wordCount = activeText.trim() ? activeText.trim().split(/\s+/).length : 0;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-6 md:p-10">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Header + Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-3xl font-bold text-indigo-400">VoxStudio</h1>
            <p className="text-sm text-slate-400">
              Neural TTS • Auto-Translate • Live Word Sync • 2-Speaker Podcast
            </p>
          </div>
          <div className="flex bg-slate-900 border border-slate-800 rounded-lg p-1">
            <button
              onClick={() => setMode("single")}
              className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer transition ${
                mode === "single" ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              Single Voice
            </button>
            <button
              onClick={() => setMode("podcast")}
              className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer transition ${
                mode === "podcast" ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              2-Speaker Podcast
            </button>
          </div>
        </div>

        {/* Analytics Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="bg-slate-900 border border-slate-800 rounded-lg p-3">
            <p className="text-xs text-slate-400">Total Audio Clips</p>
            <p className="text-xl font-bold text-indigo-400">{stats.total_generated}</p>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-lg p-3">
            <p className="text-xs text-slate-400">Podcasts Created</p>
            <p className="text-xl font-bold text-emerald-400">{stats.podcasts_created}</p>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-lg p-3">
            <p className="text-xs text-slate-400">Favorites</p>
            <p className="text-xl font-bold text-amber-400">{stats.favorites_count}</p>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-lg p-3">
            <p className="text-xs text-slate-400">Top Language</p>
            <p className="text-xl font-bold text-slate-200">{stats.top_language}</p>
          </div>
        </div>

        {/* Input Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap justify-between items-center gap-2 text-sm">
            <label className="font-medium text-slate-200">
              {mode === "single"
                ? "Enter Text or Upload Document"
                : "Podcast Script (Start lines with Host: or Guest:)"}
            </label>
            <div className="flex items-center gap-3">
              {mode === "single" && (
                <label className="bg-slate-800 hover:bg-slate-700 text-indigo-300 text-xs px-3 py-1.5 rounded-lg cursor-pointer">
                  {uploading ? "Extracting..." : "Upload PDF / DOCX / TXT"}
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              )}
              <button
                onClick={() => (mode === "single" ? setText("") : setPodcastScript(""))}
                className="text-xs text-slate-400 hover:text-rose-400 cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>

          <textarea
            rows={5}
            maxLength={mode === "single" ? 5000 : 8000}
            value={activeText}
            onChange={(e) =>
              mode === "single" ? setText(e.target.value) : setPodcastScript(e.target.value)
            }
            className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-slate-100 focus:outline-none focus:border-indigo-500"
          />

          <div className="flex justify-between text-xs text-slate-400">
            <span>Words: {wordCount}</span>
            <span>
              Characters: {activeText.length} / {mode === "single" ? 5000 : 8000}
            </span>
          </div>
        </div>

        {/* Controls */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-900 border border-slate-800 rounded-xl p-5">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Language (Auto-Translates)</label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-sm"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>

          {mode === "single" ? (
            <>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Neural Voice</label>
                <select
                  value={selectedVoice}
                  onChange={(e) => setSelectedVoice(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-sm"
                >
                  {voices.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name.replace(`${v.locale}-`, "")} ({v.gender})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Speed: {rate >= 0 ? `+${rate}%` : `${rate}%`}
                </label>
                <input
                  type="range"
                  min="-50"
                  max="50"
                  step="5"
                  value={rate}
                  onChange={(e) => setRate(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Pitch: {pitch >= 0 ? `+${pitch}Hz` : `${pitch}Hz`}
                </label>
                <input
                  type="range"
                  min="-20"
                  max="20"
                  step="2"
                  value={pitch}
                  onChange={(e) => setPitch(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Host Voice</label>
                <select
                  value={hostVoice}
                  onChange={(e) => setHostVoice(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-sm"
                >
                  {voices.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name.replace(`${v.locale}-`, "")} ({v.gender})
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs text-slate-400 mb-1">Guest Voice</label>
                <select
                  value={guestVoice}
                  onChange={(e) => setGuestVoice(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-sm"
                >
                  {voices.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name.replace(`${v.locale}-`, "")} ({v.gender})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>

        {error && (
          <div className="bg-rose-950/60 border border-rose-700 text-rose-300 px-4 py-3 rounded-lg text-sm">
            {error}
          </div>
        )}

        <button
          onClick={handleGenerate}
          disabled={loading}
          className="w-full bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 text-white font-semibold py-3 rounded-xl transition cursor-pointer"
        >
          {loading
            ? mode === "single"
              ? "Translating & Generating Audio..."
              : "Translating & Stitching Podcast..."
            : mode === "single"
            ? "Generate Speech"
            : "Generate 2-Speaker Podcast"}
        </button>

        {/* Waveform Player + Karaoke Transcript */}
        {audioUrl && (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <h2 className="font-semibold text-slate-200">Generated Audio</h2>
                {cached && (
                  <span className="text-xs bg-emerald-900/60 text-emerald-300 border border-emerald-700 px-2.5 py-0.5 rounded-full">
                    ⚡ Cached
                  </span>
                )}
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => wavesurferRef.current?.playPause()}
                  className="bg-indigo-600 hover:bg-indigo-500 px-4 py-1.5 rounded-lg text-sm font-medium cursor-pointer"
                >
                  {isPlaying ? "Pause" : "Play"}
                </button>
                <a
                  href={audioUrl}
                  download={mode === "single" ? "voxstudio-speech.mp3" : "voxstudio-podcast.mp3"}
                  className="bg-slate-800 hover:bg-slate-700 px-4 py-1.5 rounded-lg text-sm font-medium"
                >
                  Download MP3
                </a>
              </div>
            </div>

            <div ref={waveformRef} className="w-full" />

            {timestamps.length > 0 && (
              <div className="border-t border-slate-800 pt-4">
                <p className="text-xs text-slate-400 mb-2">
                  Click any word to jump directly to that timestamp:
                </p>
                <div className="leading-8 text-lg flex flex-wrap gap-1.5">
                  {timestamps.map((item, idx) => {
                    const isActive =
                      currentTimeMs >= item.start_ms &&
                      currentTimeMs <= item.end_ms + 80;
                    return (
                      <span
                        key={idx}
                        onClick={() => handleWordClick(item.start_ms)}
                        className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                          isActive
                            ? "bg-indigo-500 text-white font-semibold scale-105"
                            : "hover:bg-slate-800 text-slate-300"
                        }`}
                      >
                        {item.word}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Speech History & Favorites */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-slate-200">Speech History</h2>
            <button
              onClick={() => setFavoritesOnly(!favoritesOnly)}
              className={`text-xs px-3 py-1 rounded-full border cursor-pointer transition ${
                favoritesOnly
                  ? "bg-amber-500/20 border-amber-500 text-amber-300"
                  : "bg-slate-800 border-slate-700 text-slate-400"
              }`}
            >
              {favoritesOnly ? "★ Showing Favorites" : "☆ Filter Favorites"}
            </button>
          </div>

          {history.length === 0 ? (
            <p className="text-sm text-slate-500">No saved audio clips yet.</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 bg-slate-950 border border-slate-800 rounded-lg p-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-slate-200">{item.text_preview}</p>
                    <p className="text-xs text-slate-500">
                      {item.mode.toUpperCase()} • {item.language} • {item.created_at}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => {
                        setAudioUrl(item.audio_url);
                        setTimestamps([]);
                      }}
                      className="text-xs bg-indigo-600/80 hover:bg-indigo-500 px-2.5 py-1 rounded cursor-pointer"
                    >
                      Load
                    </button>
                    <button
                      onClick={() => handleToggleFav(item.id)}
                      className={`text-base cursor-pointer ${
                        item.is_favorite ? "text-amber-400" : "text-slate-600 hover:text-amber-300"
                      }`}
                    >
                      {item.is_favorite ? "★" : "☆"}
                    </button>
                    <button
                      onClick={() => handleDelete(item.id)}
                      className="text-xs text-slate-500 hover:text-rose-400 cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
