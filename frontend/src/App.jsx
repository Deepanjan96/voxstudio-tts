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

const formatTime = (ms) => {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
};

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
  const [durationMs, setDurationMs] = useState(0);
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
    setDurationMs(0);
    if (!audioUrl || !waveformRef.current) return;
    if (wavesurferRef.current) wavesurferRef.current.destroy();

    const ws = WaveSurfer.create({
      container: waveformRef.current,
      waveColor: "#475569",
      progressColor: "#818cf8",
      cursorColor: "#c7d2fe",
      cursorWidth: 2,
      barWidth: 3,
      barGap: 2,
      barRadius: 4,
      height: 76,
      url: audioUrl,
    });

    ws.on("ready", (dur) => setDurationMs(dur * 1000));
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
  const maxChars = mode === "single" ? 5000 : 8000;
  const charPct = Math.min(100, Math.round((activeText.length / maxChars) * 100));
  const wordCount = activeText.trim() ? activeText.trim().split(/\s+/).length : 0;
  const estReadSec = Math.max(1, Math.round(wordCount / 2.5));

  return (
    <div className="min-h-screen bg-[#030712] text-slate-100 relative overflow-x-hidden selection:bg-indigo-500/40 selection:text-white">
      {/* Ambient Studio Glow Backdrop */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 -left-32 h-[28rem] w-[28rem] rounded-full bg-indigo-600/20 blur-[120px]" />
        <div className="absolute top-1/4 -right-32 h-[26rem] w-[26rem] rounded-full bg-violet-600/15 blur-[120px]" />
        <div className="absolute bottom-0 left-1/3 h-[20rem] w-[30rem] rounded-full bg-cyan-500/10 blur-[120px]" />
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-6">
        {/* Top Studio Navbar */}
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-900/60 backdrop-blur-xl border border-white/10 rounded-2xl px-5 py-4 shadow-2xl shadow-black/40">
          <div className="flex items-center gap-3.5">
            <div className="h-11 w-11 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-cyan-400 p-[1px] shadow-lg shadow-indigo-500/30 shrink-0">
              <div className="h-full w-full rounded-[11px] bg-slate-950/85 flex items-center justify-center">
                <svg className="w-6 h-6 text-indigo-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />
                </svg>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight bg-gradient-to-r from-white via-indigo-200 to-cyan-200 bg-clip-text text-transparent">
                  VoxStudio
                </h1>
                <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 px-2.5 py-0.5 rounded-full">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Neural Engine
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-400">
                Auto-Translate • Live Word-Sync Karaoke • 2-Speaker Podcast Studio
              </p>
            </div>
          </div>

          {/* Segmented Mode Switcher */}
          <div className="flex bg-slate-950/90 border border-white/10 rounded-xl p-1 self-start md:self-auto">
            <button
              onClick={() => setMode("single")}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold cursor-pointer transition-all ${
                mode === "single"
                  ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-lg shadow-indigo-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" x2="12" y1="19" y2="22" />
              </svg>
              Single Voice
            </button>
            <button
              onClick={() => setMode("podcast")}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold cursor-pointer transition-all ${
                mode === "podcast"
                  ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-lg shadow-indigo-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              2-Speaker Podcast
            </button>
          </div>
        </header>

        {/* Analytics KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="group bg-slate-900/60 backdrop-blur-md border border-white/10 hover:border-indigo-500/40 rounded-2xl p-4 transition-all">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-400">Total Audio Clips</p>
              <span className="h-8 w-8 rounded-lg bg-indigo-500/15 text-indigo-400 flex items-center justify-center">
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />
                </svg>
              </span>
            </div>
            <p className="mt-2 text-2xl font-bold text-white tracking-tight">{stats.total_generated}</p>
          </div>

          <div className="group bg-slate-900/60 backdrop-blur-md border border-white/10 hover:border-emerald-500/40 rounded-2xl p-4 transition-all">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-400">Podcasts Created</p>
              <span className="h-8 w-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
                  <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
                </svg>
              </span>
            </div>
            <p className="mt-2 text-2xl font-bold text-emerald-400 tracking-tight">{stats.podcasts_created}</p>
          </div>

          <div className="group bg-slate-900/60 backdrop-blur-md border border-white/10 hover:border-amber-500/40 rounded-2xl p-4 transition-all">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-400">Favourites</p>
              <span className="h-8 w-8 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center">
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                </svg>
              </span>
            </div>
            <p className="mt-2 text-2xl font-bold text-amber-400 tracking-tight">{stats.favorites_count}</p>
          </div>

          <div className="group bg-slate-900/60 backdrop-blur-md border border-white/10 hover:border-cyan-500/40 rounded-2xl p-4 transition-all">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-400">Top Language</p>
              <span className="h-8 w-8 rounded-lg bg-cyan-500/15 text-cyan-400 flex items-center justify-center">
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
              </span>
            </div>
            <p className="mt-2 text-2xl font-bold text-cyan-300 tracking-tight">{stats.top_language}</p>
          </div>
        </div>

        {/* Main Studio Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 8 Columns: Script + Controls + Player */}
          <div className="lg:col-span-8 space-y-6">
            {/* Script Editor Card */}
            <section className="bg-slate-900/65 backdrop-blur-xl border border-white/10 rounded-2xl p-5 sm:p-6 shadow-xl shadow-black/30 space-y-4">
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                  <h2 className="text-base font-semibold text-white">
                    {mode === "single" ? "Script & Document Studio" : "2-Speaker Podcast Script"}
                  </h2>
                  <p className="text-xs text-slate-400">
                    {mode === "single"
                      ? "Type directly or import a PDF, DOCX, or TXT file"
                      : "Prefix dialogue turns with Host: and Guest: on separate lines"}
                  </p>
                </div>

                <div className="flex items-center gap-2.5">
                  {mode === "single" && (
                    <label className="inline-flex items-center gap-2 bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/30 text-indigo-200 text-xs font-medium px-3.5 py-2 rounded-xl cursor-pointer transition">
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="17 8 12 3 7 8" />
                        <line x1="12" x2="12" y1="3" y2="15" />
                      </svg>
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
                    className="text-xs font-medium text-slate-400 hover:text-rose-400 bg-slate-800/70 hover:bg-rose-500/10 border border-white/5 hover:border-rose-500/30 px-3 py-2 rounded-xl cursor-pointer transition"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <textarea
                rows={6}
                maxLength={maxChars}
                value={activeText}
                placeholder={
                  mode === "single"
                    ? "Enter text to synthesize..."
                    : "Host: Welcome to the show!\nGuest: Happy to be here!"
                }
                onChange={(e) =>
                  mode === "single" ? setText(e.target.value) : setPodcastScript(e.target.value)
                }
                className="w-full bg-slate-950/90 border border-slate-800 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 rounded-xl p-4 text-sm sm:text-base leading-relaxed text-slate-100 placeholder-slate-600 focus:outline-none transition resize-y"
              />

              {/* Footer Metrics + Capacity Bar */}
              <div className="space-y-2">
                <div className="flex flex-wrap justify-between items-center gap-2 text-xs text-slate-400">
                  <div className="flex items-center gap-3">
                    <span className="bg-slate-950/80 border border-white/5 px-2.5 py-1 rounded-md">
                      Words: <strong className="text-slate-200">{wordCount}</strong>
                    </span>
                    <span className="bg-slate-950/80 border border-white/5 px-2.5 py-1 rounded-md">
                      Est. audio: <strong className="text-slate-200">~{estReadSec}s</strong>
                    </span>
                  </div>
                  <span className="font-mono text-slate-400">
                    {activeText.length.toLocaleString()} / {maxChars.toLocaleString()} chars
                  </span>
                </div>
                <div className="h-1 w-full bg-slate-800/80 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      charPct > 90
                        ? "bg-rose-500"
                        : "bg-gradient-to-r from-indigo-500 via-violet-500 to-cyan-400"
                    }`}
                    style={{ width: `${charPct}%` }}
                  />
                </div>
              </div>
            </section>

            {/* Voice & Prosody Control Deck */}
            <section className="bg-slate-900/65 backdrop-blur-xl border border-white/10 rounded-2xl p-5 sm:p-6 shadow-xl shadow-black/30 space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-white">Voice & Language Controls</h2>
                {mode === "single" && (rate !== 0 || pitch !== 0) && (
                  <button
                    onClick={() => {
                      setRate(0);
                      setPitch(0);
                    }}
                    className="text-xs text-indigo-300 hover:text-indigo-200 cursor-pointer"
                  >
                    Reset Speed & Pitch
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className={mode === "podcast" ? "md:col-span-2" : ""}>
                  <label className="block text-xs font-medium text-slate-400 mb-1.5">
                    Target Language (Auto-Translates)
                  </label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full bg-slate-950/90 border border-slate-800 hover:border-slate-700 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none transition"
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
                      <label className="block text-xs font-medium text-slate-400 mb-1.5">
                        Neural Voice
                      </label>
                      <select
                        value={selectedVoice}
                        onChange={(e) => setSelectedVoice(e.target.value)}
                        className="w-full bg-slate-950/90 border border-slate-800 hover:border-slate-700 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none transition"
                      >
                        {voices.map((v) => (
                          <option key={v.name} value={v.name}>
                            {v.name.replace(`${v.locale}-`, "")} ({v.gender})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="bg-slate-950/70 border border-white/5 rounded-xl p-3.5 space-y-2">
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-slate-400 font-medium">Speaking Speed</span>
                        <span className="font-mono text-indigo-300 bg-indigo-500/15 px-2 py-0.5 rounded-md">
                          {rate >= 0 ? `+${rate}%` : `${rate}%`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min="-50"
                        max="50"
                        step="5"
                        value={rate}
                        onChange={(e) => setRate(Number(e.target.value))}
                        className="w-full accent-indigo-500 cursor-pointer"
                      />
                    </div>

                    <div className="bg-slate-950/70 border border-white/5 rounded-xl p-3.5 space-y-2">
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-slate-400 font-medium">Voice Pitch</span>
                        <span className="font-mono text-violet-300 bg-violet-500/15 px-2 py-0.5 rounded-md">
                          {pitch >= 0 ? `+${pitch}Hz` : `${pitch}Hz`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min="-20"
                        max="20"
                        step="2"
                        value={pitch}
                        onChange={(e) => setPitch(Number(e.target.value))}
                        className="w-full accent-violet-500 cursor-pointer"
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="bg-slate-950/70 border border-indigo-500/20 rounded-xl p-3.5 space-y-2">
                      <label className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                        <span className="h-2 w-2 rounded-full bg-indigo-400" />
                        Host Voice
                      </label>
                      <select
                        value={hostVoice}
                        onChange={(e) => setHostVoice(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 focus:border-indigo-500 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none"
                      >
                        {voices.map((v) => (
                          <option key={v.name} value={v.name}>
                            {v.name.replace(`${v.locale}-`, "")} ({v.gender})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="bg-slate-950/70 border border-emerald-500/20 rounded-xl p-3.5 space-y-2">
                      <label className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                        <span className="h-2 w-2 rounded-full bg-emerald-400" />
                        Guest Voice
                      </label>
                      <select
                        value={guestVoice}
                        onChange={(e) => setGuestVoice(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-lg px-3 py-2 text-sm text-slate-100 focus:outline-none"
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
                <div className="flex items-center gap-2.5 bg-rose-950/70 border border-rose-500/40 text-rose-200 px-4 py-3 rounded-xl text-sm">
                  <svg className="w-4 h-4 text-rose-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" x2="12" y1="8" y2="12" />
                    <line x1="12" x2="12.01" y1="16" y2="16" />
                  </svg>
                  <span>{error}</span>
                </div>
              )}

              {/* Primary Generate CTA */}
              <button
                onClick={handleGenerate}
                disabled={loading}
                className="w-full flex items-center justify-center gap-2.5 bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-600 hover:from-indigo-500 hover:via-violet-500 hover:to-indigo-500 disabled:from-slate-800 disabled:via-slate-800 disabled:to-slate-800 disabled:text-slate-400 text-white font-semibold py-3.5 px-6 rounded-xl shadow-lg shadow-indigo-600/30 hover:shadow-indigo-500/40 transition-all cursor-pointer active:scale-[0.99]"
              >
                {loading ? (
                  <>
                    <svg className="w-5 h-5 animate-spin" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                    </svg>
                    {mode === "single"
                      ? "Translating & Generating Neural Audio..."
                      : "Translating & Stitching 2-Speaker Podcast..."}
                  </>
                ) : (
                  <>
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                    </svg>
                    {mode === "single" ? "Generate Neural Speech" : "Generate 2-Speaker Podcast"}
                  </>
                )}
              </button>
            </section>

            {/* Studio Audio Deck + Live Karaoke Transcript */}
            {audioUrl && (
              <section className="bg-slate-900/75 backdrop-blur-xl border border-indigo-500/30 rounded-2xl p-5 sm:p-6 shadow-2xl shadow-indigo-950/40 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => wavesurferRef.current?.playPause()}
                      className="h-11 w-11 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 hover:from-indigo-400 hover:to-violet-500 text-white flex items-center justify-center shadow-lg shadow-indigo-500/35 cursor-pointer transition active:scale-95"
                      aria-label={isPlaying ? "Pause" : "Play"}
                    >
                      {isPlaying ? (
                        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                          <rect x="6" y="5" width="4" height="14" rx="1" />
                          <rect x="14" y="5" width="4" height="14" rx="1" />
                        </svg>
                      ) : (
                        <svg className="w-5 h-5 translate-x-0.5" viewBox="0 0 24 24" fill="currentColor">
                          <polygon points="6 4 20 12 6 20 6 4" />
                        </svg>
                      )}
                    </button>

                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="font-semibold text-white">Generated Studio Audio</h2>
                        {cached && (
                          <span className="text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-2.5 py-0.5 rounded-full">
                            ⚡ Cached
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-mono text-slate-400 mt-0.5">
                        {formatTime(currentTimeMs)} / {formatTime(durationMs)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <button
                      onClick={() => wavesurferRef.current?.playPause()}
                      className="bg-slate-800 hover:bg-slate-700 border border-white/10 px-4 py-2 rounded-xl text-xs font-semibold text-slate-100 cursor-pointer transition"
                    >
                      {isPlaying ? "Pause" : "Play"}
                    </button>
                    <a
                      href={audioUrl}
                      download={mode === "single" ? "voxstudio-speech.mp3" : "voxstudio-podcast.mp3"}
                      className="inline-flex items-center gap-1.5 bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/30 text-indigo-200 px-4 py-2 rounded-xl text-xs font-semibold transition"
                    >
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" x2="12" y1="15" y2="3" />
                      </svg>
                      Download MP3
                    </a>
                  </div>
                </div>

                {/* Acoustic Waveform Container */}
                <div className="bg-slate-950/90 border border-white/5 rounded-xl p-4">
                  <div ref={waveformRef} className="w-full" />
                </div>

                {/* Live Karaoke Transcript */}
                {timestamps.length > 0 && (
                  <div className="border-t border-white/10 pt-4 space-y-3">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span className="font-medium text-slate-300">Live Karaoke Transcript</span>
                      <span>Click any word to jump directly to that timestamp</span>
                    </div>
                    <div className="bg-slate-950/70 border border-white/5 rounded-xl p-4 leading-9 text-base sm:text-lg flex flex-wrap gap-1.5">
                      {timestamps.map((item, idx) => {
                        const isActive =
                          currentTimeMs >= item.start_ms &&
                          currentTimeMs <= item.end_ms + 80;
                        const isGuest = item.speaker === "Guest";
                        return (
                          <span
                            key={idx}
                            onClick={() => handleWordClick(item.start_ms)}
                            className={`px-2 py-0.5 rounded-lg cursor-pointer transition-all duration-150 ${
                              isActive
                                ? isGuest
                                  ? "bg-emerald-500 text-slate-950 font-bold shadow-lg shadow-emerald-500/30 scale-105"
                                  : "bg-indigo-500 text-white font-semibold shadow-lg shadow-indigo-500/40 scale-105"
                                : "hover:bg-slate-800/90 text-slate-300"
                            }`}
                          >
                            {item.word}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>

          {/* Right 4 Columns: Sticky Speech History & Favourites */}
          <aside className="lg:col-span-4 lg:sticky lg:top-6 bg-slate-900/65 backdrop-blur-xl border border-white/10 rounded-2xl p-5 shadow-xl shadow-black/30 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div>
                <h2 className="font-semibold text-white">Speech History</h2>
                <p className="text-xs text-slate-400">{history.length} saved clip{history.length === 1 ? "" : "s"}</p>
              </div>
              <button
                onClick={() => setFavoritesOnly(!favoritesOnly)}
                className={`text-xs font-medium px-3 py-1.5 rounded-full border cursor-pointer transition ${
                  favoritesOnly
                    ? "bg-amber-500/20 border-amber-400/50 text-amber-300"
                    : "bg-slate-950/80 border-white/10 text-slate-400 hover:text-slate-200"
                }`}
              >
                {favoritesOnly ? "★ Favourites" : "☆ Favourites"}
              </button>
            </div>

            {history.length === 0 ? (
              <div className="text-center py-10 px-4 space-y-2">
                <div className="h-10 w-10 mx-auto rounded-full bg-slate-800/80 text-slate-500 flex items-center justify-center">
                  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <polyline points="12 6 12 12 16 14" />
                  </svg>
                </div>
                <p className="text-sm text-slate-400 font-medium">No saved clips yet</p>
                <p className="text-xs text-slate-500">Generated speeches and podcasts will appear here.</p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[34rem] overflow-y-auto pr-1">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="group bg-slate-950/80 hover:bg-slate-950 border border-white/5 hover:border-indigo-500/30 rounded-xl p-3.5 space-y-2.5 transition"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm text-slate-200 line-clamp-2 leading-snug">
                        {item.text_preview}
                      </p>
                      <button
                        onClick={() => handleToggleFav(item.id)}
                        className={`text-base leading-none shrink-0 cursor-pointer transition ${
                          item.is_favorite ? "text-amber-400" : "text-slate-600 hover:text-amber-300"
                        }`}
                        title="Toggle Favourite"
                      >
                        {item.is_favorite ? "★" : "☆"}
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${
                            item.mode === "podcast"
                              ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25"
                              : "bg-indigo-500/15 text-indigo-300 border border-indigo-500/25"
                          }`}
                        >
                          {item.mode}
                        </span>
                        <span className="text-[11px] text-slate-500 truncate">
                          {item.language}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => {
                            setAudioUrl(item.audio_url);
                            setTimestamps([]);
                          }}
                          className="text-xs font-medium bg-indigo-600/80 hover:bg-indigo-500 text-white px-2.5 py-1 rounded-lg cursor-pointer transition"
                        >
                          Load
                        </button>
                        <button
                          onClick={() => handleDelete(item.id)}
                          className="text-xs text-slate-500 hover:text-rose-400 px-1.5 py-1 rounded cursor-pointer transition"
                          title="Delete clip"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
