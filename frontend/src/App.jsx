import { useState, useEffect, useRef } from "react";
import axios from "axios";
import WaveSurfer from "wavesurfer.js";

const LANGUAGES = [
  { code: "en-IN", label: "English (India)", tag: "EN" },
  { code: "en-US", label: "English (US)", tag: "US" },
  { code: "hi-IN", label: "Hindi", tag: "हि" },
  { code: "bn-IN", label: "Bengali", tag: "বা" },
  { code: "mr-IN", label: "Marathi", tag: "म" },
  { code: "gu-IN", label: "Gujarati", tag: "ગુ" },
  { code: "ta-IN", label: "Tamil", tag: "த" },
  { code: "es-ES", label: "Spanish", tag: "ES" },
  { code: "fr-FR", label: "French", tag: "FR" },
  { code: "de-DE", label: "German", tag: "DE" },
];

const SINGLE_PRESETS = [
  {
    label: "Studio Welcome",
    text: "Welcome to VoxStudio. Upload a PDF or type text to hear neural speech with real-time word highlighting.",
  },
  {
    label: "Tech Spotlight",
    text: "Artificial intelligence is transforming how we read, learn, and communicate. With neural voices, any document becomes an interactive audio experience in seconds.",
  },
  {
    label: "Storytelling",
    text: "At dawn, the rain finally cleared over Kolkata, leaving the streets shining like glass as the first trams rolled quietly past the old bookshops.",
  },
];

const PODCAST_PRESETS = [
  {
    label: "VoxStudio Demo",
    script: `Host: Welcome back to VoxStudio! Today we're testing multi-speaker neural audio.
Guest: Thanks for having me! Both of our voices are stitched automatically into one seamless MP3.
Host: Just type Host and Guest lines, pick any two voices, and hit generate.`,
  },
  {
    label: "AI & Future",
    script: `Host: Do you think voice interfaces will replace reading long PDFs altogether?
Guest: Not replace them, but pair with them. Listening while seeing each word highlighted helps people retain information much faster.
Host: That's exactly why live karaoke sync changes the game for students and researchers.`,
  },
];

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5];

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
  const [text, setText] = useState(SINGLE_PRESETS[0].text);
  const [podcastScript, setPodcastScript] = useState(PODCAST_PRESETS[0].script);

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
  const [playbackRate, setPlaybackRate] = useState(1);
  const [copied, setCopied] = useState(false);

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
    setPlaybackRate(1);
    if (!audioUrl || !waveformRef.current) return;
    if (wavesurferRef.current) wavesurferRef.current.destroy();

    const ws = WaveSurfer.create({
      container: waveformRef.current,
      waveColor: "#2e3148",
      progressColor: "#c084fc",
      cursorColor: "#22d3ee",
      cursorWidth: 2,
      barWidth: 3,
      barGap: 2.5,
      barRadius: 6,
      height: 82,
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

  const handlePlaybackRateChange = (newRate) => {
    setPlaybackRate(newRate);
    if (wavesurferRef.current) {
      wavesurferRef.current.setPlaybackRate(newRate);
    }
  };

  const handleCopyTranscript = () => {
    if (!timestamps.length) return;
    const fullText = timestamps.map((t) => t.word).join(" ");
    navigator.clipboard?.writeText(fullText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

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
    if (loading) return;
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

  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      handleGenerate();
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
    <div className="min-h-screen bg-[#04040a] text-slate-100 relative overflow-x-hidden selection:bg-fuchsia-500/40 selection:text-white">
      {/* Luxury Studio CSS */}
      <style>{`
        @keyframes eqBounce {
          0%, 100% { transform: scaleY(0.28); }
          50% { transform: scaleY(1); }
        }
        @keyframes auroraDrift {
          0%, 100% { transform: translate(0px, 0px) scale(1); }
          50% { transform: translate(24px, -18px) scale(1.08); }
        }
        @keyframes orbSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes shimmerSweep {
          0% { transform: translateX(-120%) skewX(-20deg); }
          100% { transform: translateX(220%) skewX(-20deg); }
        }
        .eq-bar {
          transform-origin: bottom;
          animation: eqBounce 0.78s ease-in-out infinite;
        }
        .orb-spin {
          animation: orbSpin 8s linear infinite;
        }
        .cta-shimmer::after {
          content: "";
          position: absolute;
          inset: 0;
          width: 45%;
          background: linear-gradient(90deg, transparent, rgba(255,255,255,0.28), transparent);
          transform: translateX(-120%) skewX(-20deg);
        }
        .cta-shimmer:hover::after {
          animation: shimmerSweep 0.85s ease-out;
        }
        .velvet-grid {
          background-image:
            linear-gradient(rgba(255,255,255,0.025) 1px, transparent 1px),
            linear-gradient(90deg, rgba(255,255,255,0.025) 1px, transparent 1px);
          background-size: 42px 42px;
        }
        input[type="range"].studio-slider {
          -webkit-appearance: none;
          appearance: none;
          height: 6px;
          border-radius: 999px;
          background: linear-gradient(90deg, #1e1b4b, #3b0764);
          outline: none;
        }
        input[type="range"].studio-slider::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 16px;
          height: 16px;
          border-radius: 999px;
          background: linear-gradient(135deg, #e879f9, #818cf8);
          border: 2px solid #ffffff;
          box-shadow: 0 0 14px rgba(217, 70, 239, 0.75);
          cursor: pointer;
          transition: transform 0.15s ease;
        }
        input[type="range"].studio-slider::-webkit-slider-thumb:hover {
          transform: scale(1.18);
        }
        .custom-scroll::-webkit-scrollbar {
          width: 5px;
        }
        .custom-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scroll::-webkit-scrollbar-thumb {
          background: rgba(148, 163, 184, 0.2);
          border-radius: 999px;
        }
        .custom-scroll::-webkit-scrollbar-thumb:hover {
          background: rgba(192, 132, 252, 0.45);
        }
      `}</style>

      {/* Velvet Aurora Backdrop */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute inset-0 velvet-grid opacity-70" />
        <div
          className="absolute -top-48 -left-36 h-[34rem] w-[34rem] rounded-full bg-fuchsia-600/20 blur-[140px]"
          style={{ animation: "auroraDrift 15s ease-in-out infinite" }}
        />
        <div
          className="absolute top-1/4 -right-40 h-[34rem] w-[34rem] rounded-full bg-indigo-600/22 blur-[145px]"
          style={{ animation: "auroraDrift 19s ease-in-out infinite reverse" }}
        />
        <div className="absolute -bottom-36 left-1/3 h-[26rem] w-[36rem] rounded-full bg-cyan-500/12 blur-[140px]" />
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 space-y-6">
        {/* Luxury Top Studio Header */}
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#0b0c18]/75 backdrop-blur-2xl border border-white/[0.1] shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_24px_60px_rgba(0,0,0,0.6)] rounded-3xl px-6 py-4">
          <div className="flex items-center gap-4">
            {/* Neon Brand Core */}
            <div className="relative h-12 w-12 rounded-2xl bg-gradient-to-br from-fuchsia-500 via-indigo-500 to-cyan-400 p-[1.5px] shadow-[0_0_25px_rgba(192,132,252,0.45)] shrink-0">
              <div className="h-full w-full rounded-[14.5px] bg-[#070712] flex items-center justify-center gap-[3px]">
                {[0.5, 0.95, 0.65, 1, 0.45].map((h, i) => (
                  <span
                    key={i}
                    className={`w-[3px] rounded-full bg-gradient-to-t from-fuchsia-500 via-indigo-400 to-cyan-300 ${
                      isPlaying ? "eq-bar" : ""
                    }`}
                    style={{
                      height: `${Math.round(h * 22)}px`,
                      animationDelay: `${i * 0.13}s`,
                    }}
                  />
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight bg-gradient-to-r from-white via-fuchsia-200 to-cyan-200 bg-clip-text text-transparent">
                  VoxStudio
                </h1>
                <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.16em] bg-fuchsia-500/10 text-fuchsia-200 border border-fuchsia-400/25 px-2.5 py-0.5 rounded-full">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      loading
                        ? "bg-amber-400 animate-ping"
                        : isPlaying
                        ? "bg-cyan-400 animate-pulse"
                        : "bg-emerald-400 animate-pulse"
                    }`}
                  />
                  {loading ? "Synthesizing" : isPlaying ? `Playing • ${playbackRate}x` : "Neural Studio"}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
                Auto-Translate • Word-Sync Karaoke • 2-Speaker Podcast Engine
              </p>
            </div>
          </div>

          {/* Glass Segmented Mode Switcher */}
          <div className="flex bg-[#05050d] border border-white/[0.08] rounded-2xl p-1.5 self-start md:self-auto shadow-inner">
            <button
              onClick={() => setMode("single")}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer transition-all duration-200 ${
                mode === "single"
                  ? "bg-gradient-to-r from-fuchsia-600 via-indigo-600 to-violet-600 text-white shadow-[0_0_20px_rgba(168,85,247,0.45)]"
                  : "text-slate-400 hover:text-white"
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
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold cursor-pointer transition-all duration-200 ${
                mode === "podcast"
                  ? "bg-gradient-to-r from-fuchsia-600 via-indigo-600 to-violet-600 text-white shadow-[0_0_20px_rgba(168,85,247,0.45)]"
                  : "text-slate-400 hover:text-white"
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

        {/* Glass KPI Ribbon */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[
            {
              label: "Total Audio Clips",
              value: stats.total_generated,
              accent: "from-fuchsia-500/20 to-indigo-500/5",
              text: "text-white",
              ring: "hover:border-fuchsia-400/40",
              iconCls: "bg-fuchsia-500/15 text-fuchsia-300",
              icon: (
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />
                </svg>
              ),
            },
            {
              label: "Podcasts Created",
              value: stats.podcasts_created,
              accent: "from-emerald-500/20 to-teal-500/5",
              text: "text-emerald-300",
              ring: "hover:border-emerald-400/40",
              iconCls: "bg-emerald-500/15 text-emerald-300",
              icon: (
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
                  <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
                </svg>
              ),
            },
            {
              label: "Favourites",
              value: stats.favorites_count,
              accent: "from-amber-500/20 to-orange-500/5",
              text: "text-amber-300",
              ring: "hover:border-amber-400/40",
              iconCls: "bg-amber-500/15 text-amber-300",
              icon: (
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                </svg>
              ),
            },
            {
              label: "Top Language",
              value: stats.top_language,
              accent: "from-cyan-500/20 to-indigo-500/5",
              text: "text-cyan-300",
              ring: "hover:border-cyan-400/40",
              iconCls: "bg-cyan-500/15 text-cyan-300",
              icon: (
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
              ),
            },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className={`relative overflow-hidden bg-[#0b0c18]/70 backdrop-blur-xl border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] ${kpi.ring} rounded-2xl p-4 transition-all duration-300 hover:-translate-y-0.5`}
            >
              <div className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${kpi.accent} opacity-50`} />
              <div className="relative flex items-center justify-between">
                <p className="text-xs font-medium text-slate-400">{kpi.label}</p>
                <span className={`h-8 w-8 rounded-xl ${kpi.iconCls} flex items-center justify-center`}>
                  {kpi.icon}
                </span>
              </div>
              <p className={`relative mt-2.5 text-2xl font-extrabold tracking-tight ${kpi.text}`}>
                {kpi.value}
              </p>
            </div>
          ))}
        </div>

        {/* Main Workstation Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 8 Columns */}
          <div className="lg:col-span-8 space-y-6">
            {/* Script & Document Card */}
            <section className="bg-[#0b0c18]/75 backdrop-blur-2xl border border-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_20px_50px_rgba(0,0,0,0.45)] rounded-3xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap justify-between items-start gap-3">
                <div>
                  <h2 className="text-base font-bold text-white tracking-tight">
                    {mode === "single" ? "Script & Document Studio" : "2-Speaker Podcast Script"}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {mode === "single"
                      ? "Write, pick a curated preset, or drop in a PDF / DOCX / TXT file"
                      : "Prefix each turn with Host: or Guest: for automatic dual-voice stitching"}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {mode === "single" && (
                    <label className="inline-flex items-center gap-2 bg-fuchsia-500/15 hover:bg-fuchsia-500/25 border border-fuchsia-400/30 text-fuchsia-200 text-xs font-semibold px-3.5 py-2 rounded-xl cursor-pointer transition">
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="17 8 12 3 7 8" />
                        <line x1="12" x2="12" y1="3" y2="15" />
                      </svg>
                      {uploading ? "Extracting..." : "Upload File"}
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
                    className="text-xs font-medium text-slate-400 hover:text-rose-300 bg-white/[0.04] hover:bg-rose-500/15 border border-white/[0.07] hover:border-rose-500/30 px-3 py-2 rounded-xl cursor-pointer transition"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {/* Curated Preset Chips */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-[0.15em] text-slate-500 mr-1">
                  Presets
                </span>
                {mode === "single"
                  ? SINGLE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        onClick={() => setText(preset.text)}
                        className="text-xs bg-white/[0.03] hover:bg-fuchsia-500/20 text-slate-300 hover:text-fuchsia-100 border border-white/[0.08] hover:border-fuchsia-400/40 px-3 py-1 rounded-full cursor-pointer transition"
                      >
                        ✦ {preset.label}
                      </button>
                    ))
                  : PODCAST_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        onClick={() => setPodcastScript(preset.script)}
                        className="text-xs bg-white/[0.03] hover:bg-emerald-500/20 text-slate-300 hover:text-emerald-100 border border-white/[0.08] hover:border-emerald-400/40 px-3 py-1 rounded-full cursor-pointer transition"
                      >
                        ✦ {preset.label}
                      </button>
                    ))}
              </div>

              <textarea
                rows={6}
                maxLength={maxChars}
                value={activeText}
                onKeyDown={handleKeyDown}
                placeholder={
                  mode === "single"
                    ? "Enter text to transform into neural speech..."
                    : "Host: Welcome to the show!\nGuest: Thrilled to be here!"
                }
                onChange={(e) =>
                  mode === "single" ? setText(e.target.value) : setPodcastScript(e.target.value)
                }
                className="w-full bg-[#05050d] border border-white/[0.08] focus:border-fuchsia-500/70 focus:ring-2 focus:ring-fuchsia-500/20 rounded-2xl p-4 text-sm sm:text-base leading-relaxed text-slate-100 placeholder-slate-600 focus:outline-none transition resize-y custom-scroll"
              />

              {/* Metrics + Neon Capacity Bar */}
              <div className="space-y-2">
                <div className="flex flex-wrap justify-between items-center gap-2 text-xs text-slate-400">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="bg-[#05050d] border border-white/[0.06] px-2.5 py-1 rounded-lg">
                      Words: <strong className="text-white">{wordCount}</strong>
                    </span>
                    <span className="bg-[#05050d] border border-white/[0.06] px-2.5 py-1 rounded-lg">
                      Est. audio: <strong className="text-white">~{estReadSec}s</strong>
                    </span>
                    <span className="hidden sm:inline text-slate-500">
                      <kbd className="px-1.5 py-0.5 text-[10px] bg-white/[0.06] border border-white/10 rounded text-slate-300">Ctrl</kbd> + <kbd className="px-1.5 py-0.5 text-[10px] bg-white/[0.06] border border-white/10 rounded text-slate-300">Enter</kbd> to generate
                    </span>
                  </div>
                  <span className="font-mono text-slate-400">
                    {activeText.length.toLocaleString()} / {maxChars.toLocaleString()}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[#05050d] rounded-full overflow-hidden border border-white/[0.05]">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      charPct > 90
                        ? "bg-rose-500"
                        : "bg-gradient-to-r from-fuchsia-500 via-indigo-500 to-cyan-400"
                    }`}
                    style={{ width: `${charPct}%` }}
                  />
                </div>
              </div>
            </section>

            {/* Voice & Prosody Mixer */}
            <section className="bg-[#0b0c18]/75 backdrop-blur-2xl border border-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_20px_50px_rgba(0,0,0,0.45)] rounded-3xl p-5 sm:p-6 space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white tracking-tight">Voice & Prosody Mixer</h2>
                {mode === "single" && (rate !== 0 || pitch !== 0) && (
                  <button
                    onClick={() => {
                      setRate(0);
                      setPitch(0);
                    }}
                    className="text-xs font-semibold text-fuchsia-300 hover:text-fuchsia-200 cursor-pointer"
                  >
                    Reset Dials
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
                    className="w-full bg-[#05050d] border border-white/[0.09] hover:border-white/20 focus:border-fuchsia-500 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none transition"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        [{l.tag}] {l.label}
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
                        className="w-full bg-[#05050d] border border-white/[0.09] hover:border-white/20 focus:border-fuchsia-500 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:outline-none transition"
                      >
                        {voices.map((v) => (
                          <option key={v.name} value={v.name}>
                            {v.name.replace(`${v.locale}-`, "")} ({v.gender})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="bg-[#05050d] border border-white/[0.07] rounded-2xl p-4 space-y-2.5">
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-slate-400 font-medium">Speaking Speed</span>
                        <span className="font-mono font-semibold text-fuchsia-300 bg-fuchsia-500/15 border border-fuchsia-500/25 px-2 py-0.5 rounded-md">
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
                        className="w-full studio-slider"
                      />
                    </div>

                    <div className="bg-[#05050d] border border-white/[0.07] rounded-2xl p-4 space-y-2.5">
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-slate-400 font-medium">Voice Pitch</span>
                        <span className="font-mono font-semibold text-cyan-300 bg-cyan-500/15 border border-cyan-500/25 px-2 py-0.5 rounded-md">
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
                        className="w-full studio-slider"
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="bg-[#05050d] border border-fuchsia-500/25 rounded-2xl p-4 space-y-2">
                      <label className="flex items-center gap-2 text-xs font-bold text-fuchsia-300">
                        <span className="h-2 w-2 rounded-full bg-fuchsia-400 shadow-[0_0_10px_#e879f9]" />
                        Host Voice
                      </label>
                      <select
                        value={hostVoice}
                        onChange={(e) => setHostVoice(e.target.value)}
                        className="w-full bg-[#0b0c18] border border-white/10 focus:border-fuchsia-500 rounded-xl px-3 py-2 text-sm text-slate-100 focus:outline-none"
                      >
                        {voices.map((v) => (
                          <option key={v.name} value={v.name}>
                            {v.name.replace(`${v.locale}-`, "")} ({v.gender})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="bg-[#05050d] border border-cyan-500/25 rounded-2xl p-4 space-y-2">
                      <label className="flex items-center gap-2 text-xs font-bold text-cyan-300">
                        <span className="h-2 w-2 rounded-full bg-cyan-400 shadow-[0_0_10px_#22d3ee]" />
                        Guest Voice
                      </label>
                      <select
                        value={guestVoice}
                        onChange={(e) => setGuestVoice(e.target.value)}
                        className="w-full bg-[#0b0c18] border border-white/10 focus:border-cyan-500 rounded-xl px-3 py-2 text-sm text-slate-100 focus:outline-none"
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
                <div className="flex items-center gap-2.5 bg-rose-950/75 border border-rose-500/40 text-rose-200 px-4 py-3 rounded-2xl text-sm">
                  <svg className="w-4 h-4 text-rose-400 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" x2="12" y1="8" y2="12" />
                    <line x1="12" x2="12.01" y1="16" y2="16" />
                  </svg>
                  <span>{error}</span>
                </div>
              )}

              {/* Shimmer Generate CTA */}
              <button
                onClick={handleGenerate}
                disabled={loading}
                className="cta-shimmer relative overflow-hidden w-full flex items-center justify-center gap-2.5 bg-gradient-to-r from-fuchsia-600 via-indigo-600 to-cyan-600 hover:brightness-110 disabled:from-slate-800 disabled:via-slate-800 disabled:to-slate-800 disabled:text-slate-400 text-white font-bold py-4 px-6 rounded-2xl shadow-[0_12px_36px_rgba(168,85,247,0.42)] hover:shadow-[0_14px_44px_rgba(168,85,247,0.6)] transition-all cursor-pointer active:scale-[0.99]"
              >
                {loading ? (
                  <>
                    <svg className="w-5 h-5 animate-spin" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                    </svg>
                    {mode === "single"
                      ? "Translating & Synthesizing Neural Voice..."
                      : "Translating & Stitching 2-Speaker Podcast..."}
                  </>
                ) : (
                  <>
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                    </svg>
                    {mode === "single" ? "Generate Neural Speech" : "Generate 2-Speaker Podcast"}
                  </>
                )}
              </button>
            </section>

            {/* Luxury Studio Audio Deck */}
            {audioUrl ? (
              <section className="relative overflow-hidden bg-[#0b0c18]/85 backdrop-blur-2xl border border-fuchsia-400/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_24px_60px_rgba(112,26,117,0.3)] rounded-3xl p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    {/* Glowing Visualizer Play Orb */}
                    <button
                      onClick={() => wavesurferRef.current?.playPause()}
                      className="relative h-14 w-14 rounded-full flex items-center justify-center cursor-pointer group active:scale-95 transition"
                      aria-label={isPlaying ? "Pause" : "Play"}
                    >
                      <span
                        className={`absolute inset-0 rounded-full bg-gradient-to-tr from-fuchsia-500 via-indigo-500 to-cyan-400 blur-md opacity-70 group-hover:opacity-100 transition ${
                          isPlaying ? "orb-spin" : ""
                        }`}
                      />
                      <span className="relative h-13 w-13 rounded-full bg-gradient-to-br from-fuchsia-500 via-indigo-600 to-cyan-500 text-white flex items-center justify-center border border-white/25 shadow-xl">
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
                      </span>
                    </button>

                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="font-bold text-white text-base">Now Playing</h2>
                        {cached && (
                          <span className="text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 px-2.5 py-0.5 rounded-full">
                            ⚡ Instant Cache
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-mono text-slate-400 mt-1">
                        <span className="text-fuchsia-300">{formatTime(currentTimeMs)}</span>
                        {" / "}
                        {formatTime(durationMs)}
                      </p>
                    </div>
                  </div>

                  {/* Speed Pills + Download */}
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <div className="flex items-center bg-[#05050d] border border-white/[0.08] rounded-xl p-1">
                      {PLAYBACK_RATES.map((r) => (
                        <button
                          key={r}
                          onClick={() => handlePlaybackRateChange(r)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold cursor-pointer transition ${
                            playbackRate === r
                              ? "bg-gradient-to-r from-fuchsia-600 to-indigo-600 text-white shadow"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          {r}x
                        </button>
                      ))}
                    </div>

                    <a
                      href={audioUrl}
                      download={mode === "single" ? "voxstudio-speech.mp3" : "voxstudio-podcast.mp3"}
                      className="inline-flex items-center gap-1.5 bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-white px-3.5 py-2 rounded-xl text-xs font-semibold transition"
                    >
                      <svg className="w-3.5 h-3.5 text-cyan-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" x2="12" y1="15" y2="3" />
                      </svg>
                      Download MP3
                    </a>
                  </div>
                </div>

                {/* Recessed Acoustic Waveform */}
                <div className="bg-[#05050d] border border-white/[0.07] rounded-2xl p-4 shadow-inner">
                  <div ref={waveformRef} className="w-full" />
                </div>

                {/* Glowing Karaoke Stage */}
                {timestamps.length > 0 && (
                  <div className="border-t border-white/[0.08] pt-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-200">
                        Live Karaoke Stage{" "}
                        <span className="font-normal text-slate-400">
                          — click any word to seek
                        </span>
                      </span>
                      <button
                        onClick={handleCopyTranscript}
                        className="text-xs font-medium text-slate-300 hover:text-white bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 px-3 py-1 rounded-lg cursor-pointer transition"
                      >
                        {copied ? "✓ Copied" : "Copy Transcript"}
                      </button>
                    </div>
                    <div className="bg-[#05050d] border border-white/[0.07] rounded-2xl p-5 leading-9 text-base sm:text-lg flex flex-wrap gap-1.5">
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
                                  ? "bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 font-bold shadow-[0_0_22px_rgba(34,211,238,0.65)] scale-105"
                                  : "bg-gradient-to-r from-fuchsia-500 to-indigo-500 text-white font-bold shadow-[0_0_22px_rgba(217,70,239,0.65)] scale-105"
                                : "hover:bg-white/[0.07] text-slate-300"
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
            ) : (
              /* Velvet Ready-State Deck */
              <section className="bg-[#0b0c18]/50 backdrop-blur-xl border border-dashed border-white/15 rounded-3xl p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-fuchsia-500/20 to-indigo-500/20 border border-fuchsia-400/25 flex items-center justify-center gap-1 shrink-0">
                    {[10, 20, 14, 24, 12].map((h, i) => (
                      <span
                        key={i}
                        className="w-1 rounded-full bg-gradient-to-t from-fuchsia-400 to-cyan-300 opacity-70"
                        style={{ height: `${h}px` }}
                      />
                    ))}
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">Studio Deck Standing By</h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Press <strong className="text-fuchsia-300">Generate</strong> to render an interactive waveform & live word-synced karaoke stage.
                    </p>
                  </div>
                </div>
                <span className="text-[11px] font-mono text-slate-400 bg-[#05050d] border border-white/[0.08] px-3 py-1.5 rounded-xl shrink-0">
                  HD MP3 • 24 kHz
                </span>
              </section>
            )}
          </div>

          {/* Right 4 Columns: Queue-Style Speech History */}
          <aside className="lg:col-span-4 lg:sticky lg:top-6 bg-[#0b0c18]/75 backdrop-blur-2xl border border-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_20px_50px_rgba(0,0,0,0.45)] rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] pb-3.5">
              <div>
                <h2 className="font-bold text-white tracking-tight">Studio Queue</h2>
                <p className="text-xs text-slate-400">
                  {history.length} saved clip{history.length === 1 ? "" : "s"}
                </p>
              </div>
              <button
                onClick={() => setFavoritesOnly(!favoritesOnly)}
                className={`text-xs font-semibold px-3 py-1.5 rounded-full border cursor-pointer transition ${
                  favoritesOnly
                    ? "bg-amber-500/20 border-amber-400/50 text-amber-200 shadow-[0_0_15px_rgba(251,191,36,0.2)]"
                    : "bg-[#05050d] border-white/10 text-slate-400 hover:text-white"
                }`}
              >
                {favoritesOnly ? "★ Favourites" : "☆ Favourites"}
              </button>
            </div>

            {history.length === 0 ? (
              <div className="text-center py-12 px-4 space-y-2.5">
                <div className="h-12 w-12 mx-auto rounded-2xl bg-white/[0.04] border border-white/[0.08] text-slate-500 flex items-center justify-center">
                  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <polyline points="12 6 12 12 16 14" />
                  </svg>
                </div>
                <p className="text-sm text-slate-300 font-semibold">Queue is empty</p>
                <p className="text-xs text-slate-500">
                  Every generated speech and 2-speaker podcast is saved here for instant replay.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[38rem] overflow-y-auto pr-1 custom-scroll">
                {history.map((item) => {
                  const isCurrent = audioUrl === item.audio_url;
                  return (
                    <div
                      key={item.id}
                      className={`group rounded-2xl p-3.5 space-y-2.5 border transition-all ${
                        isCurrent
                          ? "bg-fuchsia-500/10 border-fuchsia-400/45 shadow-[0_0_20px_rgba(192,132,252,0.15)]"
                          : "bg-[#05050d]/90 hover:bg-[#080816] border-white/[0.06] hover:border-white/15"
                      }`}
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
                                ? "bg-cyan-500/15 text-cyan-300 border border-cyan-400/25"
                                : "bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-400/25"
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
                            className="text-xs font-semibold bg-gradient-to-r from-fuchsia-600 to-indigo-600 hover:brightness-110 text-white px-3 py-1 rounded-lg cursor-pointer transition"
                          >
                            {isCurrent ? "Loaded" : "Load"}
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
                  );
                })}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
