/**
 * dsh-task-voice — host-side voice notifications for the DeepSeek Harness.
 *
 * Speaks through Windows built-in speech synthesis (PowerShell +
 * System.Speech) when:
 *   - a session turn ends (`turn/end`) → reason-aware phrases such as
 *     "任务完成" / "任务执行出错" / "任务被中断";
 *   - user approval is requested (`approval/asked`) → "需要你的授权：<tool>".
 *
 * The plugin hooks the `session/event` firehose (the same seam the
 * dsh-deepseek-quota plugin uses), so it sees every session's live events.
 * All utterances are queued one at a time and throttled by `minIntervalMs`,
 * so a burst of subagent turns produces at most one spoken notice per
 * interval. Nothing ever throws into the session event loop.
 *
 * Settings are editable from the web Settings page (see the client half in
 * src/factory.js / lib/client.js) through HTTP routes:
 *   GET  /api/task-voice/settings  → current effective settings + defaults
 *   POST /api/task-voice/settings  → validate, persist, apply live
 *   GET  /api/task-voice/voices    → installed SAPI voices (dropdown data)
 *   POST /api/task-voice/test      → speak a sample phrase with the current
 *                                    settings (试听 button)
 *   GET  /api/task-voice/audio     → custom-audio info (name/size/preview URL)
 *   POST /api/task-voice/audio     → upload (JSON { name, data(base64) }) or
 *                                    clear ({ clear: true })
 *   GET  /api/task-voice/audio/file → the custom audio bytes (preview player)
 * Persistence lives in `$DSH_HOME/storages/dsh-task-voice.json`; the custom
 * audio file lives in `$DSH_HOME/storages/dsh-task-voice-audio/` (the same
 * storage seam the quota plugin's daily meter uses). Changes apply
 * immediately — the running plugin reads the live settings on every event.
 *
 * When `audioSource` is "custom" and a custom audio file exists, the notice
 * plays that file (WAV via System.Media, other formats via Windows Media
 * Player COM) instead of TTS; a missing/unplayable file silently falls back
 * to TTS. When it is "tts" (default), TTS speaks the phrase.
 *
 * The PowerShell invocation keeps the spoken text (and voice selection) in
 * environment variables — never in the command line — so Chinese text,
 * quotes, and tool names survive intact. `powershell.exe` (Windows
 * PowerShell 5.1, preinstalled on every Windows desktop) hosts System.Speech;
 * if the selected voice is missing it silently falls back to an enabled
 * voice (preferring zh-*), then to silence.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, unlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

const name = "dsh-task-voice";
const inject = ["webServer"];

const SETTINGS_PATH = "/api/task-voice/settings";
const VOICES_PATH = "/api/task-voice/voices";
const TEST_PATH = "/api/task-voice/test";
const AUDIO_PATH = "/api/task-voice/audio";
const AUDIO_FILE_PATH = "/api/task-voice/audio/file";
const SETTINGS_FILE = "dsh-task-voice.json";
const AUDIO_DIR_NAME = "dsh-task-voice-audio";
/** Max accepted custom-audio size (2 MiB). */
const AUDIO_MAX_BYTES = 2 * 1024 * 1024;
/** Custom-audio format whitelist (extensions Windows can play). */
const AUDIO_EXTS = new Set(["wav", "mp3", "m4a", "wma"]);
const AUDIO_CONTENT_TYPES = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wma: "audio/x-ms-wma"
};

/** ASCII-only PowerShell body; user text travels via DSH_TV_* environment variables. */
const TTS_SCRIPT = String.raw`
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $env:DSH_TV_VOICE
if (-not $voice) {
  $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
  $zh = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like "zh-*" } | Select-Object -First 1
  if ($zh) { $voice = $zh.VoiceInfo.Name }
  elseif ($voices.Count -gt 0) { $voice = $voices[0].VoiceInfo.Name }
}
if ($voice) { try { $synth.SelectVoice($voice) } catch {} }
try { if ($env:DSH_TV_RATE) { $synth.Rate = [int]$env:DSH_TV_RATE } } catch {}
if ($env:DSH_TV_BEEP -eq "1") {
  try { [console]::beep(880, 180); Start-Sleep -Milliseconds 90; [console]::beep(1174, 240) } catch {}
}
try { $synth.Speak($env:DSH_TV_TEXT) } catch {}
$synth.Dispose()
`;

/** Enumerate installed SAPI voices as a JSON array of { name, culture, enabled }. */
const VOICES_SCRIPT = String.raw`
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
@($synth.GetInstalledVoices() | ForEach-Object {
  [PSCustomObject]@{
    name = $_.VoiceInfo.Name
    culture = $_.VoiceInfo.Culture.Name
    enabled = $_.Enabled
  }
}) | ConvertTo-Json -Compress
`;

/** Play one custom audio file: WAV via System.Media, other formats via the WinRT MediaPlayer (no WMP dependency). */
const AUDIO_SCRIPT = String.raw`
$path = $env:DSH_TV_AUDIO
if ($env:DSH_TV_BEEP -eq "1") {
  try { [console]::beep(880, 180); Start-Sleep -Milliseconds 90; [console]::beep(1174, 240) } catch {}
}
if (-not (Test-Path -LiteralPath $path)) { exit 1 }
if ($path -match "\.wav$") {
  try {
    $p = New-Object System.Media.SoundPlayer($path)
    $p.PlaySync()
    exit 0
  } catch {}
}
try {
  [Windows.Media.Playback.MediaPlayer, Windows.Media.Playback, ContentType=WindowsRuntime] | Out-Null
  [Windows.Media.Core.MediaSource, Windows.Media.Core, ContentType=WindowsRuntime] | Out-Null
  $uri = [Uri]::new("file:///" + $path.Replace("\", "/"))
  $src = [Windows.Media.Core.MediaSource]::CreateFromUri($uri)
  $mp = [Windows.Media.Playback.MediaPlayer]::new()
  $mp.Source = $src
  $mp.Play()
  $started = $false
  for ($i = 0; $i -lt 300; $i++) {
    Start-Sleep -Milliseconds 200
    $state = $mp.PlaybackSession.PlaybackState
    $pos = $mp.PlaybackSession.Position.TotalSeconds
    $dur = $mp.PlaybackSession.NaturalDuration.TotalSeconds
    if ($state -eq 4) { $started = $true }
    if ($started -and ($state -ne 4 -or $pos -ge $dur - 0.2)) { break }
  }
  $mp.Source = $null
  if ($started) { exit 0 } else { exit 1 }
} catch { exit 1 }
`;

const DEFAULT_CONFIG = {
  /** Master switch. */
  enabled: true,
  /** Speak when a session turn (task) finishes. */
  onTurnEnd: true,
  /** Speak when the harness asks the user for approval. */
  onApproval: true,
  /** Play a short double beep before speaking (attention cue). */
  beep: true,
  /** Notice source: "tts" (speak the phrase) or "custom" (play the uploaded audio, falling back to tts). */
  audioSource: "tts",
  /** SpeechSynthesizer.Rate: -10 (slowest) .. 10 (fastest); 0 = normal. */
  rate: 0,
  /** Windows TTS voice name; "" = auto (prefer zh-*, else first enabled). */
  voice: "",
  /** Minimum gap between spoken notices, in milliseconds. */
  minIntervalMs: 2000,
  /** Phrase per `turn/end` reason kind. */
  turnEndPhrases: {
    completed: "任务完成",
    blocked: "任务被阻塞，请查看",
    aborted: "任务已中止",
    interrupted: "任务被中断",
    error: "任务执行出错",
    "max-tokens": "任务因令牌上限而停止",
    other: "任务已结束"
  },
  /** Approval notice template; {tool} is replaced with the tool name. */
  approvalTemplate: "需要你的授权：{tool} 请求执行操作",
  /** Approval notice when no tool name is available. */
  approvalFallback: "需要你的授权，请在页面确认"
};

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function sendJson(res, status, body) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

/** Read a small JSON request body (best-effort; malformed input → ""). */
function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
    req.on("error", () => resolve(""));
  });
}

/** Parse a JSON request body, tolerating a leading BOM and whitespace; null when empty or malformed. */
async function parseJsonBody(req) {
  const text = (await readBody(req)).replace(/^\uFEFF/, "").trim();
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Run one PowerShell script, returning its stdout (trimmed) or null when the
 * process fails. Never rejects.
 */
function runPowershell(ctx, script, env) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        windowsHide: true,
        timeout: 70000,
        env: { ...process.env, ...env }
      },
      (error, stdout) => {
        if (error) {
          ctx.logger.warn("dsh-task-voice: PowerShell invocation failed");
          ctx.logger.warn(error);
          resolve(null);
          return;
        }
        resolve(stdout ?? "");
      }
    );
  });
}

// ---- settings persistence --------------------------------------------------

/** Read the persisted settings object; {} when absent or malformed. */
function loadStoredSettings(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Persist settings (best-effort, atomic via tmp + rename). */
function saveStoredSettings(path, settings) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf8");
    renameSync(tmp, path);
  } catch (error) {
    // non-fatal: the in-memory settings still apply for this process
    console.warn("dsh-task-voice: failed to persist settings", error);
  }
}

// ---- settings sanitizing ----------------------------------------------------

const BOOLEAN_KEYS = ["enabled", "onTurnEnd", "onApproval", "beep"];
const NUMBER_KEYS = ["rate", "minIntervalMs"];
const STRING_KEYS = ["voice", "approvalTemplate", "approvalFallback"];
const PHRASE_KEYS = new Set(Object.keys(DEFAULT_CONFIG.turnEndPhrases));

/**
 * Validate and normalize an untrusted settings patch. Unknown keys are
 * dropped; wrong-typed values are dropped; numbers are clamped. Returns the
 * sanitized partial, or null when the payload is not an object.
 */
function sanitizePatch(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const key of BOOLEAN_KEYS) {
    if (typeof raw[key] === "boolean") out[key] = raw[key];
  }
  for (const key of NUMBER_KEYS) {
    if (typeof raw[key] === "number" && Number.isFinite(raw[key])) {
      out[key] = key === "rate" ? Math.max(-10, Math.min(10, Math.round(raw[key]))) : Math.max(0, Math.round(raw[key]));
    }
  }
  for (const key of STRING_KEYS) {
    if (typeof raw[key] === "string") out[key] = raw[key].slice(0, 500);
  }
  if (raw.audioSource === "tts" || raw.audioSource === "custom") out.audioSource = raw.audioSource;
  if (raw.turnEndPhrases !== null && typeof raw.turnEndPhrases === "object" && !Array.isArray(raw.turnEndPhrases)) {
    const phrases = {};
    for (const key of PHRASE_KEYS) {
      if (typeof raw.turnEndPhrases[key] === "string") phrases[key] = raw.turnEndPhrases[key].slice(0, 200);
    }
    if (Object.keys(phrases).length > 0) out.turnEndPhrases = phrases;
  }
  return out;
}

// ---- custom-audio storage ---------------------------------------------------

/** Absolute path of the storages dir (shared by settings + audio). */
function storagesDir(ctx) {
  const homeFn = typeof ctx.get === "function" ? ctx.get("dshHomePath") : void 0;
  if (typeof homeFn === "function") return homeFn("storages");
  if (process.env.DSH_HOME) return join(process.env.DSH_HOME, "storages");
  return join(homedir(), ".dsh", "storages");
}

/** Absolute path of the settings file inside the harness storages dir. */
function settingsPath(ctx) {
  return join(storagesDir(ctx), SETTINGS_FILE);
}

/** Absolute path of the custom-audio directory. */
function audioDir(ctx) {
  return join(storagesDir(ctx), AUDIO_DIR_NAME);
}

/** Non-temp file names currently stored in the audio dir (oldest first). */
function listAudioFiles(ctx) {
  try {
    return readdirSync(audioDir(ctx)).filter((f) => !f.endsWith(".tmp")).sort();
  } catch {
    return [];
  }
}

/** Absolute path of the current custom audio file, or null. */
function currentAudioFile(ctx) {
  const files = listAudioFiles(ctx);
  return files.length === 0 ? null : join(audioDir(ctx), files[0]);
}

/**
 * Sanitize an uploaded file name: basename only, ASCII-safe, whitelisted
 * extension. Returns a safe storage name, or null when the extension is not
 * supported.
 */
function sanitizeAudioName(rawName) {
  const cleaned = String(rawName ?? "").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  const dot = cleaned.lastIndexOf(".");
  const base = dot > 0 ? cleaned.slice(0, dot) : cleaned;
  const ext = dot > 0 ? cleaned.slice(dot + 1).toLowerCase() : "";
  if (base === "" || !AUDIO_EXTS.has(ext)) return null;
  return `${base}.${ext}`;
}

/** Light magic-byte sniff; rejects files that are clearly not audio. */
function looksLikeAudio(buf, ext) {
  if (buf.length < 16) return false;
  if (ext === "wav") return buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE";
  if (ext === "mp3") {
    const b0 = buf[0];
    const b1 = buf[1];
    return (b0 === 0x49 && b1 === 0x44 && buf[2] === 0x33) || ((b0 & 0xff) === 0xff && (b1 & 0xe0) === 0xe0);
  }
  if (ext === "m4a") return buf.toString("ascii", 4, 8) === "ftyp";
  if (ext === "wma") return buf.toString("ascii", 0, 4) === "\x30\x26\xb2\x75";
  return true;
}

/** Remove every stored custom audio file (best-effort). */
function clearAudioFiles(ctx) {
  for (const name of listAudioFiles(ctx)) {
    try {
      unlinkSync(join(audioDir(ctx), name));
    } catch {}
  }
}

/** { name, size, url } for the current custom audio, or null. */
function audioInfo(ctx) {
  const file = currentAudioFile(ctx);
  if (file === null) return null;
  const name = file.split(/[\\/]/).pop();
  try {
    const size = statSync(file).size;
    return { name, size, url: `${AUDIO_FILE_PATH}?ts=${Date.now()}` };
  } catch {
    return null;
  }
}

// ---- plugin body ------------------------------------------------------------

function apply(ctx, config) {
  // Base layer: patch-provided config over defaults; then stored overrides.
  const base = {
    ...DEFAULT_CONFIG,
    ...config,
    turnEndPhrases: {
      ...DEFAULT_CONFIG.turnEndPhrases,
      ...(config?.turnEndPhrases ?? {})
    }
  };
  let liveSettings = { ...base };
  try {
    const stored = loadStoredSettings(settingsPath(ctx));
    const sanitized = sanitizePatch(stored);
    if (sanitized !== null) {
      liveSettings = {
        ...base,
        ...sanitized,
        turnEndPhrases: { ...base.turnEndPhrases, ...(sanitized.turnEndPhrases ?? {}) }
      };
    }
  } catch (error) {
    ctx.logger.warn("dsh-task-voice: failed to load stored settings");
    ctx.logger.warn(error);
  }

  // One-utterance-at-a-time queue plus a global throttle.
  let tail = Promise.resolve();
  let lastSpokenAt = 0;

  /** Speak one phrase immediately (queue + throttle). Reads live settings. */
  const speak = (text) => {
    const s = liveSettings;
    if (!s.enabled || text === "") return;
    const now = Date.now();
    if (now - lastSpokenAt < s.minIntervalMs) return;
    lastSpokenAt = now;
    const env = {
      DSH_TV_TEXT: text,
      DSH_TV_VOICE: s.voice ?? "",
      DSH_TV_RATE: String(s.rate ?? 0),
      DSH_TV_BEEP: s.beep ? "1" : "0"
    };
    const tts = () => runPowershell(ctx, TTS_SCRIPT, env);
    const custom = () => {
      const file = currentAudioFile(ctx);
      if (file === null) return null;
      return runPowershell(ctx, AUDIO_SCRIPT, { DSH_TV_AUDIO: file, DSH_TV_BEEP: s.beep ? "1" : "0" });
    };
    tail = tail
      .then(async () => {
        if (s.audioSource === "custom") {
          // Play the uploaded audio; a missing/unplayable file falls back to TTS.
          const played = await custom();
          if (played !== null) return;
        }
        await tts();
      })
      .catch(() => {});
  };

  ctx.on("session/event", (session, event) => {
    try {
      if (event === null || typeof event !== "object" || typeof event.type !== "string") return;
      if (event.type === "turn/end" && liveSettings.onTurnEnd) {
        const reason = event.data?.reason?.kind ?? "other";
        const phrases = liveSettings.turnEndPhrases ?? base.turnEndPhrases;
        speak(phrases[reason] ?? phrases.other ?? "任务完成");
      } else if (event.type === "approval/asked" && liveSettings.onApproval) {
        const tool = event.data?.toolName ?? "";
        const text = tool !== "" ? liveSettings.approvalTemplate.replaceAll("{tool}", tool) : liveSettings.approvalFallback;
        speak(text);
      }
    } catch (error) {
      ctx.logger.warn("dsh-task-voice: failed to process a session event");
      ctx.logger.warn(error);
    }
  });

  ctx.effect(
    () => ctx.webServer.register({
      kind: "exact",
      path: SETTINGS_PATH,
      handler: async (req, res) => {
        try {
          if (req.method === "POST") {
            const raw = await parseJsonBody(req);
            const patch = sanitizePatch(raw?.settings ?? raw);
            if (patch === null) {
              sendJson(res, 400, { ok: false, error: "invalid-settings", message: "settings 必须是对象" });
              return;
            }
            liveSettings = {
              ...liveSettings,
              ...patch,
              turnEndPhrases: { ...liveSettings.turnEndPhrases, ...(patch.turnEndPhrases ?? {}) }
            };
            saveStoredSettings(settingsPath(ctx), liveSettings);
            sendJson(res, 200, { ok: true, settings: liveSettings });
            return;
          }
          sendJson(res, 200, { ok: true, settings: liveSettings, defaults: DEFAULT_CONFIG });
        } catch (error) {
          ctx.logger.warn("dsh-task-voice: settings route failed");
          ctx.logger.warn(error);
          sendJson(res, 400, { ok: false, error: "bad-request", message: error instanceof Error ? error.message : String(error) });
        }
      }
    }),
    "dsh-task-voice: settings route"
  );

  ctx.effect(
    () => ctx.webServer.register({
      kind: "exact",
      path: VOICES_PATH,
      handler: async (req, res) => {
        try {
          const output = await runPowershell(ctx, VOICES_SCRIPT, {});
          let voices = [];
          if (output !== null) {
            try {
              const parsed = JSON.parse(output);
              if (Array.isArray(parsed)) voices = parsed;
            } catch {}
          }
          sendJson(res, 200, { ok: true, voices });
        } catch (error) {
          ctx.logger.warn("dsh-task-voice: voices route failed");
          ctx.logger.warn(error);
          sendJson(res, 500, { ok: false, error: "internal", message: "internal error" });
        }
      }
    }),
    "dsh-task-voice: voices route"
  );

  ctx.effect(
    () => ctx.webServer.register({
      kind: "exact",
      path: TEST_PATH,
      handler: async (req, res) => {
        try {
          speak("语音提示测试");
          sendJson(res, 200, { ok: true });
        } catch (error) {
          ctx.logger.warn("dsh-task-voice: test route failed");
          ctx.logger.warn(error);
          sendJson(res, 500, { ok: false, error: "internal", message: "internal error" });
        }
      }
    }),
    "dsh-task-voice: test route"
  );

  // Custom audio: GET = info, POST = upload ({ name, data }) or clear ({ clear: true }).
  ctx.effect(
    () => ctx.webServer.register({
      kind: "exact",
      path: AUDIO_PATH,
      handler: async (req, res) => {
        try {
          if (req.method === "POST") {
            const raw = await parseJsonBody(req);
            if (raw === null || typeof raw !== "object") {
              sendJson(res, 400, { ok: false, error: "invalid-audio", message: "请求体必须是 JSON 对象" });
              return;
            }
            if (raw.clear === true) {
              clearAudioFiles(ctx);
              sendJson(res, 200, { ok: true, audio: null });
              return;
            }
            const name = sanitizeAudioName(raw.name);
            if (name === null) {
              sendJson(res, 400, { ok: false, error: "unsupported-format", message: "仅支持 wav / mp3 / m4a / wma 音频文件" });
              return;
            }
            const buf = Buffer.from(raw.data ?? "", "base64");
            if (buf.length === 0 || buf.length > AUDIO_MAX_BYTES) {
              sendJson(res, 400, { ok: false, error: "audio-size", message: "音频文件为空或超过 2MB" });
              return;
            }
            const ext = name.split(".").pop();
            if (!looksLikeAudio(buf, ext)) {
              sendJson(res, 400, { ok: false, error: "not-audio", message: "文件内容不是有效的音频数据" });
              return;
            }
            try {
              mkdirSync(audioDir(ctx), { recursive: true });
              clearAudioFiles(ctx);
              writeFileSync(join(audioDir(ctx), name), buf);
            } catch (error) {
              ctx.logger.warn("dsh-task-voice: failed to store custom audio");
              ctx.logger.warn(error);
              sendJson(res, 500, { ok: false, error: "store-failed", message: "保存音频失败" });
              return;
            }
            sendJson(res, 200, { ok: true, audio: audioInfo(ctx) });
            return;
          }
          sendJson(res, 200, { ok: true, audio: audioInfo(ctx) });
        } catch (error) {
          ctx.logger.warn("dsh-task-voice: audio route failed");
          ctx.logger.warn(error);
          sendJson(res, 400, { ok: false, error: "bad-request", message: error instanceof Error ? error.message : String(error) });
        }
      }
    }),
    "dsh-task-voice: audio route"
  );

  // Serve the current custom audio for the in-panel preview player.
  ctx.effect(
    () => ctx.webServer.register({
      kind: "exact",
      path: AUDIO_FILE_PATH,
      handler: async (req, res) => {
        try {
          const file = currentAudioFile(ctx);
          if (file === null) {
            sendJson(res, 404, { ok: false, error: "no-audio", message: "尚未上传自定义音频" });
            return;
          }
          const buf = readFileSync(file);
          const ext = file.split(".").pop().toLowerCase();
          res.writeHead(200, {
            "content-type": AUDIO_CONTENT_TYPES[ext] ?? "application/octet-stream",
            "content-length": buf.length,
            "cache-control": "no-store"
          });
          res.end(buf);
        } catch (error) {
          ctx.logger.warn("dsh-task-voice: audio file route failed");
          ctx.logger.warn(error);
          sendJson(res, 404, { ok: false, error: "no-audio", message: "音频文件不可用" });
        }
      }
    }),
    "dsh-task-voice: audio file route"
  );
}

export { name, inject, apply };
