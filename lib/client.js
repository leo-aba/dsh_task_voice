window.__ModuleLoader__.load({
	id: "dsh-task-voice",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		// dsh-task-voice — client half (factory body).
		//
		// Readable source of lib/client.js: src/build.mjs wraps this file in the
		// `window.__ModuleLoader__.load({ id, factory })` registration the client
		// module system expects. Inside the factory, `require` resolves against the
		// platform module table (react, react/jsx-runtime, ...) — never against
		// other plugin bundles.
		//
		// What the client half does:
		//   1. Register a "语音提示 / Voice Notifications" first-level section in
		//      Settings (settings.section slot), after the shipped entries.
		//   2. Render the controls for the host plugin: master switch, per-event
		//      switches (turn end / approval), attention beep, speech rate, voice
		//      selection (from GET /api/task-voice/voices), a notice-source picker
		//      (system TTS vs custom audio) with upload / preview / delete, and a
		//      试听 button (POST /api/task-voice/test).
		//   3. Persist through the host routes: settings load on mount
		//      (GET /api/task-voice/settings); every change optimistically updates
		//      the local store and POSTs the full settings object (debounced) —
		//      the host applies them live, no restart needed. Custom audio is
		//      uploaded as base64 JSON to POST /api/task-voice/audio and previewed
		//      from GET /api/task-voice/audio/file.
		//
		// Styling uses only `--dsw-*` theme tokens (same approach as the shipped
		// client plugins), so it follows light/dark mode.

		let react = require("react");
		let jsxRuntime = require("react/jsx-runtime");
		const { useEffect, useRef } = react;
		const { jsx, jsxs, Fragment } = jsxRuntime;

		// ── locale ───────────────────────────────────────────────────────────────────

		/** Locale namespace owning the section copy. */
		const NS = "settings.task-voice";

		/** Simplified Chinese dictionary (the key-set source of truth). */
		const zh = {
		  "nav": "语音提示",
		  "title": "语音提示",
		  "subtitle": "任务完成或需要授权时，通过 Windows 语音播报",
		  "enabled": "启用语音提示",
		  "enabled.desc": "总开关；关闭后不再播报任何内容",
		  "onTurnEnd": "任务完成时播报",
		  "onTurnEnd.desc": "每个回合结束时按结束原因播报（完成/出错/中断等）",
		  "onApproval": "需要授权时播报",
		  "onApproval.desc": "工具请求越权执行、等待你批准时播报",
		  "beep": "播报前播放提示音",
		  "beep.desc": "先响一声短促的双音提示，再开始说话",
		  "rate": "语速",
		  "rate.slow": "慢",
		  "rate.fast": "快",
		  "voice": "声音",
		  "voice.default": "跟随系统（自动选中文）",
		  "voice.loading": "正在读取系统语音…",
		  "voice.empty": "未检测到系统语音",
		  "audioSource": "播报方式",
		  "audioSource.tts": "系统语音朗读",
		  "audioSource.custom": "自定义音频",
		  "audio.upload": "上传音频",
		  "audio.uploading": "上传中…",
		  "audio.uploadHint": "支持 wav / mp3 / m4a / wma，不超过 2MB；上传后自动切换为自定义音频",
		  "audio.current": "当前音频",
		  "audio.none": "尚未上传音频，将自动回退到系统语音朗读",
		  "audio.delete": "删除",
		  "audio.preview": "试听预览",
		  "test": "试听",
		  "testing": "试听中…",
		  "saving": "保存中…",
		  "saved": "已保存",
		  "loading": "加载中…",
		  "loadFailed": "设置加载失败，请刷新页面重试",
		  "saveFailed": "保存失败"
		};

		/** English dictionary, checked complete against the zh key set. */
		const en = {
		  "nav": "Voice Notifications",
		  "title": "Voice Notifications",
		  "subtitle": "Speak through Windows TTS when a task finishes or approval is needed",
		  "enabled": "Enable voice notifications",
		  "enabled.desc": "Master switch; nothing is spoken while off",
		  "onTurnEnd": "Announce when a task finishes",
		  "onTurnEnd.desc": "Speak at each turn end, by its reason (complete / error / interrupted)",
		  "onApproval": "Announce when approval is needed",
		  "onApproval.desc": "Speak when a tool requests privileged execution and waits for you",
		  "beep": "Play an attention beep first",
		  "beep.desc": "A short double beep before speaking",
		  "rate": "Speech rate",
		  "rate.slow": "Slow",
		  "rate.fast": "Fast",
		  "voice": "Voice",
		  "voice.default": "Follow system (Chinese preferred)",
		  "voice.loading": "Reading system voices…",
		  "voice.empty": "No system voices detected",
		  "audioSource": "Notice source",
		  "audioSource.tts": "Speak with system TTS",
		  "audioSource.custom": "Custom audio",
		  "audio.upload": "Upload audio",
		  "audio.uploading": "Uploading…",
		  "audio.uploadHint": "wav / mp3 / m4a / wma, up to 2 MB; switches to custom audio on upload",
		  "audio.current": "Current audio",
		  "audio.none": "No custom audio yet; falls back to system TTS",
		  "audio.delete": "Delete",
		  "audio.preview": "Preview",
		  "test": "Test",
		  "testing": "Testing…",
		  "saving": "Saving…",
		  "saved": "Saved",
		  "loading": "Loading…",
		  "loadFailed": "Failed to load settings. Refresh the page to retry.",
		  "saveFailed": "Failed to save"
		};

		// ── persistence transport ────────────────────────────────────────────────────

		const SETTINGS_PATH = "/api/task-voice/settings";
		const VOICES_PATH = "/api/task-voice/voices";
		const TEST_PATH = "/api/task-voice/test";
		const AUDIO_PATH = "/api/task-voice/audio";
		/** Client-side upload cap, mirrored from the host (2 MiB). */
		const AUDIO_MAX_BYTES = 2 * 1024 * 1024;

		/** Fetch JSON with a tiny error envelope; throws Error on failure. */
		async function fetchJson(path, init) {
		  const res = await fetch(path, { cache: "no-store", ...init });
		  let body = null;
		  try {
		    body = await res.json();
		  } catch {}
		  if (!res.ok || body === null || body.ok !== true) {
		    throw new Error((body && typeof body.message === "string" ? body.message : "HTTP " + res.status));
		  }
		  return body;
		}

		// ── section store ────────────────────────────────────────────────────────────

		/**
		 * Store handle for the section. The slots registration seat takes a HANDLE
		 * (the `defineStore` contract: `{ create() → instance }`); the slot runtime
		 * calls `handle.create()` per scope and hands the instance's actions to the
		 * entry's inject hook while the renderer wraps the instance with a selector
		 * hook (useStore). All mutations flow through the host routes.
		 */
		function createTaskVoiceStore() {
		  return {
		    create() {
		      let state = {
		        settings: null,
		        voices: [],
		        audio: null, // { name, size, url } | null
		        status: "loading", // loading | ready | error
		        saving: false,
		        testing: false,
		        uploading: false,
		        error: null
		      };
		      const listeners = new Set();
		      let saveTimer = null;

		      const publish = (patch) => {
		        state = { ...state, ...patch };
		        for (const fn of [...listeners]) fn();
		      };

		      /** POST the current full settings object (debounced by the caller). */
		      const flushSave = async () => {
		        try {
		          const body = await fetchJson(SETTINGS_PATH, {
		            method: "POST",
		            headers: { "content-type": "application/json" },
		            body: JSON.stringify({ settings: state.settings })
		          });
		          publish({ settings: body.settings, saving: false, error: null });
		        } catch (error) {
		          publish({ saving: false, error: String((error && error.message) || error) });
		        }
		      };

		      const actions = {
		        async load() {
		          publish({ status: "loading", error: null });
		          try {
		            const [settingsBody, voicesBody, audioBody] = await Promise.all([
		              fetchJson(SETTINGS_PATH),
		              fetchJson(VOICES_PATH),
		              fetchJson(AUDIO_PATH)
		            ]);
		            publish({
		              settings: settingsBody.settings,
		              voices: Array.isArray(voicesBody.voices) ? voicesBody.voices : [],
		              audio: audioBody.audio ?? null,
		              status: "ready",
		              error: null
		            });
		          } catch (error) {
		            publish({ status: "error", error: String((error && error.message) || error) });
		          }
		        },
		        /** Optimistic local update + debounced host save (250 ms). */
		        update(patch) {
		          if (state.settings === null) return;
		          publish({ settings: { ...state.settings, ...patch }, saving: true, error: null });
		          clearTimeout(saveTimer);
		          saveTimer = setTimeout(flushSave, 250);
		        },
		        async test() {
		          publish({ testing: true, error: null });
		          try {
		            await fetchJson(TEST_PATH, { method: "POST" });
		            publish({ testing: false });
		          } catch (error) {
		            publish({ testing: false, error: String((error && error.message) || error) });
		          }
		        },
		        /** Read a picked file as base64 and upload it; then switch to custom audio. */
		        async uploadAudio(file) {
		          if (file.size > AUDIO_MAX_BYTES) {
		            publish({ uploading: false, error: "音频文件不能超过 2MB" });
		            return;
		          }
		          publish({ uploading: true, error: null });
		          try {
		            const dataUrl = await new Promise((resolve, reject) => {
		              const reader = new FileReader();
		              reader.onload = () => resolve(reader.result);
		              reader.onerror = () => reject(reader.error);
		              reader.readAsDataURL(file);
		            });
		            const data = String(dataUrl).split(",")[1] ?? "";
		            const body = await fetchJson(AUDIO_PATH, {
		              method: "POST",
		              headers: { "content-type": "application/json" },
		              body: JSON.stringify({ name: file.name, data })
		            });
		            publish({ audio: body.audio, uploading: false, error: null });
		            actions.update({ audioSource: "custom" });
		          } catch (error) {
		            publish({ uploading: false, error: String((error && error.message) || error) });
		          }
		        },
		        async deleteAudio() {
		          publish({ error: null });
		          try {
		            await fetchJson(AUDIO_PATH, {
		              method: "POST",
		              headers: { "content-type": "application/json" },
		              body: JSON.stringify({ clear: true })
		            });
		            publish({ audio: null });
		          } catch (error) {
		            publish({ error: String((error && error.message) || error) });
		          }
		        }
		      };

		      return {
		        subscribe(listener) {
		          listeners.add(listener);
		          return () => {
		            listeners.delete(listener);
		          };
		        },
		        getSnapshot() {
		          return state;
		        },
		        actions
		      };
		    }
		  };
		}

		// ── section component ────────────────────────────────────────────────────────

		const sectionStyle = {
		  display: "flex",
		  flexDirection: "column",
		  width: "100%",
		  gap: 4
		};
		const headingStyle = {
		  color: "var(--dsw-alias-label-primary)",
		  fontSize: 18,
		  fontWeight: 600,
		  lineHeight: "26px",
		  margin: 0
		};
		const subtitleStyle = {
		  color: "var(--dsw-alias-label-secondary)",
		  fontSize: 13,
		  lineHeight: "20px",
		  margin: "0 0 16px"
		};
		const groupStyle = {
		  display: "flex",
		  flexDirection: "column",
		  gap: 2,
		  padding: "12px 0",
		  borderTop: "1px solid var(--dsw-alias-border-l2)"
		};
		const rowStyle = {
		  display: "flex",
		  alignItems: "center",
		  justifyContent: "space-between",
		  gap: 16,
		  minHeight: 40
		};
		const labelColStyle = {
		  display: "flex",
		  flexDirection: "column",
		  gap: 2,
		  minWidth: 0
		};
		const labelStyle = {
		  color: "var(--dsw-alias-label-primary)",
		  fontSize: 14,
		  fontWeight: 500,
		  lineHeight: "20px"
		};
		const descStyle = {
		  color: "var(--dsw-alias-label-secondary)",
		  fontSize: 12,
		  lineHeight: "18px"
		};
		const controlStyle = {
		  flex: "none",
		  color: "var(--dsw-alias-label-primary)",
		  accentColor: "var(--dsw-alias-brand-primary)"
		};
		const sliderRowStyle = {
		  display: "flex",
		  alignItems: "center",
		  gap: 10,
		  flex: "none",
		  minWidth: 240
		};
		const sliderStyle = {
		  flex: 1,
		  accentColor: "var(--dsw-alias-brand-primary)"
		};
		const sliderLabelStyle = {
		  flex: "none",
		  color: "var(--dsw-alias-label-secondary)",
		  fontSize: 12,
		  lineHeight: "18px",
		  width: 22,
		  textAlign: "center"
		};
		const selectStyle = {
		  flex: "none",
		  maxWidth: 280,
		  minWidth: 180,
		  padding: "4px 8px",
		  borderRadius: 8,
		  border: "1px solid var(--dsw-alias-border-l2)",
		  background: "var(--dsw-alias-bg-overlay)",
		  color: "var(--dsw-alias-label-primary)",
		  font: "inherit",
		  fontSize: 13
		};
		const fileInputStyle = {
		  flex: "none",
		  maxWidth: 260,
		  color: "var(--dsw-alias-label-secondary)",
		  fontSize: 12
		};
		const audioMetaStyle = {
		  color: "var(--dsw-alias-label-secondary)",
		  fontSize: 12,
		  lineHeight: "18px",
		  wordBreak: "break-all"
		};
		const audioElementStyle = {
		  width: "100%",
		  maxWidth: 320,
		  height: 32
		};
		const buttonStyle = {
		  flex: "none",
		  padding: "6px 14px",
		  borderRadius: 8,
		  border: "1px solid var(--dsw-alias-border-l2)",
		  background: "transparent",
		  color: "var(--dsw-alias-label-primary)",
		  font: "inherit",
		  fontSize: 13,
		  cursor: "pointer"
		};
		const buttonDisabledStyle = {
		  opacity: 0.5,
		  cursor: "default"
		};
		const statusStyle = {
		  color: "var(--dsw-alias-state-success-primary)",
		  fontSize: 12,
		  lineHeight: "18px",
		  minHeight: 18
		};
		const errorStyle = {
		  color: "var(--dsw-alias-state-error-primary)",
		  fontSize: 12,
		  lineHeight: "18px",
		  margin: "4px 0 0"
		};

		/**
		 * Render the voice-notification settings section.
		 * @param props - composed slot props (owner { close } + injected actions + store selectors).
		 * @returns the section element tree.
		 */
		function TaskVoiceSection({ t, useStore, load, update, test, uploadAudio, deleteAudio }) {
		  const { settings, voices, audio, status, saving, testing, uploading, error } = useStore((s) => s);
		  const started = useRef(false);
		  useEffect(() => {
		    if (started.current) return;
		    started.current = true;
		    load();
		  }, [load]);

		  const ready = status === "ready" && settings !== null;
		  const checkbox = (checked, onChange) => jsx("input", {
		    type: "checkbox",
		    style: controlStyle,
		    checked,
		    onChange: (e) => onChange(e.target.checked)
		  });

		  const voiceOptions = voices.filter((v) => v.enabled !== false);
		  const rate = ready ? (settings.rate ?? 0) : 0;
		  const customMode = settings?.audioSource === "custom";

		  return jsxs("div", {
		    style: sectionStyle,
		    children: [
		      jsx("h2", { style: headingStyle, children: t("title") }),
		      jsx("p", { style: subtitleStyle, children: t("subtitle") }),
		      status === "loading" && jsx("p", { style: descStyle, children: t("loading") }),
		      status === "error" && jsx("p", { style: errorStyle, children: t("loadFailed") }),

		      ready && jsxs(Fragment, {
		        children: [
		          jsxs("div", {
		            style: groupStyle,
		            children: [
		              jsxs("div", {
		                style: rowStyle,
		                children: [
		                  jsxs("div", {
		                    style: labelColStyle,
		                    children: [
		                      jsx("span", { style: labelStyle, children: t("enabled") }),
		                      jsx("span", { style: descStyle, children: t("enabled.desc") })
		                    ]
		                  }),
		                  checkbox(settings.enabled === true, (v) => update({ enabled: v }))
		                ]
		              }),
		              settings.enabled !== false && jsxs(Fragment, {
		                children: [
		                  jsxs("div", {
		                    style: rowStyle,
		                    children: [
		                      jsxs("div", {
		                        style: labelColStyle,
		                        children: [
		                          jsx("span", { style: labelStyle, children: t("onTurnEnd") }),
		                          jsx("span", { style: descStyle, children: t("onTurnEnd.desc") })
		                        ]
		                      }),
		                      checkbox(settings.onTurnEnd === true, (v) => update({ onTurnEnd: v }))
		                    ]
		                  }),
		                  jsxs("div", {
		                    style: rowStyle,
		                    children: [
		                      jsxs("div", {
		                        style: labelColStyle,
		                        children: [
		                          jsx("span", { style: labelStyle, children: t("onApproval") }),
		                          jsx("span", { style: descStyle, children: t("onApproval.desc") })
		                        ]
		                      }),
		                      checkbox(settings.onApproval === true, (v) => update({ onApproval: v }))
		                    ]
		                  }),
		                  jsxs("div", {
		                    style: rowStyle,
		                    children: [
		                      jsxs("div", {
		                        style: labelColStyle,
		                        children: [
		                          jsx("span", { style: labelStyle, children: t("beep") }),
		                          jsx("span", { style: descStyle, children: t("beep.desc") })
		                        ]
		                      }),
		                      checkbox(settings.beep === true, (v) => update({ beep: v }))
		                    ]
		                  }),
		                  jsxs("div", {
		                    style: rowStyle,
		                    children: [
		                      jsxs("div", {
		                        style: labelColStyle,
		                        children: [jsx("span", { style: labelStyle, children: t("rate") })]
		                      }),
		                      jsxs("div", {
		                        style: sliderRowStyle,
		                        children: [
		                          jsx("span", { style: sliderLabelStyle, children: t("rate.slow") }),
		                          jsx("input", {
		                            type: "range",
		                            style: sliderStyle,
		                            min: -10,
		                            max: 10,
		                            step: 1,
		                            value: rate,
		                            onChange: (e) => update({ rate: Number(e.target.value) })
		                          }),
		                          jsx("span", { style: sliderLabelStyle, children: t("rate.fast") }),
		                          jsx("span", { style: { ...sliderLabelStyle, width: 30, color: "var(--dsw-alias-label-primary)" }, children: rate > 0 ? "+" + rate : String(rate) })
		                        ]
		                      })
		                    ]
		                  }),
		                  jsxs("div", {
		                    style: rowStyle,
		                    children: [
		                      jsxs("div", {
		                        style: labelColStyle,
		                        children: [jsx("span", { style: labelStyle, children: t("voice") })]
		                      }),
		                      voices.length === 0
		                        ? jsx("span", { style: descStyle, children: t("voice.empty") })
		                        : jsx("select", {
		                            style: selectStyle,
		                            value: settings.voice ?? "",
		                            onChange: (e) => update({ voice: e.target.value }),
		                            children: [
		                              jsx("option", { value: "", children: t("voice.default") }),
		                              ...voiceOptions.map((v) => jsx("option", { value: v.name, children: v.name + (v.culture ? " (" + v.culture + ")" : "") }, v.name))
		                            ]
		                          })
		                    ]
		                  }),
		                  jsxs("div", {
		                    style: rowStyle,
		                    children: [
		                      jsxs("div", {
		                        style: labelColStyle,
		                        children: [jsx("span", { style: labelStyle, children: t("audioSource") })]
		                      }),
		                      jsx("select", {
		                        style: selectStyle,
		                        value: settings.audioSource ?? "tts",
		                        onChange: (e) => update({ audioSource: e.target.value }),
		                        children: [
		                          jsx("option", { value: "tts", children: t("audioSource.tts") }),
		                          jsx("option", { value: "custom", children: t("audioSource.custom") })
		                        ]
		                      })
		                    ]
		                  }),
		                  customMode && jsxs(Fragment, {
		                    children: [
		                      jsxs("div", {
		                        style: rowStyle,
		                        children: [
		                          jsxs("div", {
		                            style: labelColStyle,
		                            children: [
		                              jsx("span", { style: labelStyle, children: t("audio.upload") }),
		                              jsx("span", { style: descStyle, children: t("audio.uploadHint") })
		                            ]
		                          }),
		                          uploading
		                            ? jsx("span", { style: descStyle, children: t("audio.uploading") })
		                            : jsx("input", {
		                                type: "file",
		                                accept: "audio/*",
		                                style: fileInputStyle,
		                                onChange: (e) => {
		                                  const file = e.target.files && e.target.files[0];
		                                  if (file) {
		                                    uploadAudio(file);
		                                    e.target.value = "";
		                                  }
		                                }
		                              })
		                        ]
		                      }),
		                      audio !== null
		                        ? jsxs("div", {
		                            style: rowStyle,
		                            children: [
		                              jsxs("div", {
		                                style: labelColStyle,
		                                children: [
		                                  jsx("span", { style: labelStyle, children: t("audio.current") }),
		                                  jsx("span", { style: audioMetaStyle, children: audio.name + "（" + Math.max(1, Math.round(audio.size / 1024)) + " KB）" }),
		                                  jsx("audio", { controls: true, preload: "none", src: audio.url, style: audioElementStyle, "aria-label": t("audio.preview") })
		                                ]
		                              }),
		                              jsx("button", {
		                                type: "button",
		                                style: buttonStyle,
		                                onClick: deleteAudio,
		                                children: t("audio.delete")
		                              })
		                            ]
		                          })
		                        : jsx("p", { style: descStyle, children: t("audio.none") })
		                    ]
		                  }),
		                  jsxs("div", {
		                    style: rowStyle,
		                    children: [
		                      jsxs("div", {
		                        style: labelColStyle,
		                        children: [jsx("span", { style: labelStyle, children: t("test") })]
		                      }),
		                      jsx("button", {
		                        type: "button",
		                        style: Object.assign({}, buttonStyle, testing ? buttonDisabledStyle : {}),
		                        disabled: testing,
		                        onClick: test,
		                        children: testing ? t("testing") : t("test")
		                      })
		                    ]
		                  })
		                ]
		              })
		            ]
		          }),
		          saving && jsx("p", { style: statusStyle, children: t("saving") }),
		          error !== null && jsx("p", { style: errorStyle, children: error })
		        ]
		      })
		    ]
		  });
		}

		// ── plugin body ──────────────────────────────────────────────────────────────

		/** Required client services (cordis fiber inject). */
		const inject = ["slots", "locale"];

		/**
		 * Client plugin body: register the section's dictionaries and the
		 * settings.section entry.
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
		  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-task-voice: dictionaries");
		  ctx.slots.inject("settings.section", () => ctx.slots.register({
		    name: "settings.section",
		    id: "task-voice",
		    order: 30,
		    label: () => ctx.locale.bind(NS)("nav"),
		    locale: NS,
		    store: createTaskVoiceStore(),
		    inject: (actions) => actions
		  }, TaskVoiceSection));
		}

		exports.inject = inject;
		exports.apply = apply;

		return module.exports;
	}
});
