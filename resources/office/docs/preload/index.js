"use strict";
const electron = require("electron");
const AI_PROVIDERS = [
  {
    id: "genspark",
    label: "Genspark",
    // must stay within the proxy's served set (GET /api/llm_proxy/v1/models);
    // bare gpt-5.6 and the gemini family dropped off it (verified 2026-08-31).
    // DeepSeek goes by the proxy's hyphenated pool id; V4.1 Flash takes images
    // (live-verified 2026-09-15). gpt-6-astra: chat, tool call and image
    // input all live-verified through the proxy 2026-09-17
    models: [
      "claude-opus-4-7",
      "claude-opus-4-8",
      "claude-sonnet-4-6",
      "gpt-6-astra",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "deep-seek-v4.1-flash"
    ],
    defaultModel: "claude-opus-4-7",
    keyPlaceholder: "Not required - sign in to Genspark"
  },
  {
    id: "codex",
    label: "Codex CLI",
    // Populated at runtime from codex app-server model/list. Empty also lets
    // the CLI select the account's current default without a stale hardcode.
    models: [],
    defaultModel: "",
    keyPlaceholder: "",
    needsCliPath: true
  },
  {
    id: "anthropic",
    label: "Claude",
    // current-generation ids per platform.claude.com models overview (2026-08)
    models: [
      "claude-opus-5",
      "claude-sonnet-5",
      "claude-fable-5",
      "claude-opus-4-8",
      "claude-opus-4-7",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001"
    ],
    defaultModel: "claude-sonnet-5",
    keyPlaceholder: "sk-ant-api03-..."
  },
  {
    id: "gemini",
    label: "Gemini",
    // 3.x lineup per ai.google.dev/gemini-api/docs/models (2026-08). 3.7 Flash is
    // the current stable Flash; 3.1 Pro is still preview-only.
    models: [
      "gemini-3.7-flash",
      "gemini-3.1-pro-preview",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite"
    ],
    defaultModel: "gemini-3.7-flash",
    keyPlaceholder: "AIza..."
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    // exactly what GET api.deepseek.com/v1/models serves (2026-09-16):
    // `deepseek-flash` is V4.1 Flash with native vision. The legacy
    // `deepseek-v4-flash` still answers but the model behind it is retired;
    // indirect-route aliases such as `-openrouter` do not belong here either.
    models: ["deepseek-v4-pro", "deepseek-flash"],
    defaultModel: "deepseek-v4-pro",
    keyPlaceholder: "sk-..."
  },
  {
    id: "openai",
    label: "OpenAI",
    // GPT-5.6 naming: sol is the flagship (the bare `gpt-5.6` alias resolves to
    // it, but spell it out so the picker says which tier it is), terra balances
    // cost/intelligence, luna is the high-volume tier (2026-08). gpt-6-astra
    // is deliberately absent: OpenAI serves its tool calls only through the
    // Responses API, which has no protocol here (2026-09-17)
    models: ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4", "gpt-5.4-mini"],
    defaultModel: "gpt-5.6-terra",
    keyPlaceholder: "sk-..."
  },
  {
    id: "kimi",
    label: "Kimi",
    models: ["kimi-k3"],
    defaultModel: "kimi-k3",
    keyPlaceholder: "sk-..."
  },
  {
    id: "glm",
    label: "GLM",
    // bigmodel.cn text-model lineup (2026-08); 5.3 and 5.2 share a base model,
    // 5-Turbo is the cheap tier
    models: ["glm-5.3", "glm-5.2", "glm-5-turbo"],
    defaultModel: "glm-5.3",
    keyPlaceholder: "xxxxxxxx.xxxxxxxx"
  },
  {
    id: "qwen",
    label: "Qwen",
    // Versioned DashScope ids: the bare qwen-max alias still points at a
    // Qwen2.5-era snapshot, so name the 3.x tiers explicitly (2026-08)
    models: ["qwen3.8-max", "qwen3.7-plus", "qwen3.7-flash"],
    defaultModel: "qwen3.8-max",
    keyPlaceholder: "sk-..."
  },
  {
    id: "doubao",
    label: "Doubao",
    // Ark ids are dashed and date-pinned; it also accepts ep-... inference
    // endpoint ids in the model field
    models: ["doubao-seed-2-1-pro-260628", "doubao-seed-2-1-turbo-260628"],
    defaultModel: "doubao-seed-2-1-pro-260628",
    keyPlaceholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
  },
  {
    id: "minimax",
    label: "MiniMax",
    // M3 is the current agentic/tool-use model; M2.5 moved to the legacy tier
    models: ["MiniMax-M3", "MiniMax-M2.7"],
    defaultModel: "MiniMax-M3",
    keyPlaceholder: "eyJ..."
  },
  {
    id: "xai",
    label: "Grok",
    models: ["grok-4.6", "grok-4.5"],
    defaultModel: "grok-4.6",
    keyPlaceholder: "xai-..."
  },
  {
    id: "mistral",
    label: "Mistral",
    // `-latest` aliases track the newest GA snapshot. Medium 3.5 is Mistral's
    // agentic tier; codestral is a code-completion/FIM model, not an agent driver.
    models: ["mistral-medium-latest", "mistral-large-latest", "mistral-small-latest"],
    defaultModel: "mistral-medium-latest",
    keyPlaceholder: "API Key"
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    // vendor-prefixed slugs exactly as openrouter.ai/api/v1/models lists them —
    // there is no `openai/gpt-5.6` alias there, only the per-tier ids
    models: [
      "openrouter/auto",
      "anthropic/claude-sonnet-5",
      "openai/gpt-6-astra",
      "openai/gpt-5.6-sol",
      "moonshotai/kimi-k3"
    ],
    defaultModel: "openrouter/auto",
    keyPlaceholder: "sk-or-..."
  },
  {
    id: "requesty",
    label: "Requesty",
    // Managed policy ids exactly as GET router.requesty.ai/v1/models/managed
    // lists them (2026-09-11): short stable names Requesty routes across
    // providers, used as-is in the model field. The full vendor-prefixed
    // catalog (GET /v1/models, e.g. openai/gpt-4o-mini) works too when typed
    // in. Ids ending "@eu" route through EU providers only.
    models: [
      "claude-sonnet-5",
      "claude-opus-4-8",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gemini-3.7-flash",
      "deepseek-v4-pro",
      "kimi-k3"
    ],
    defaultModel: "claude-sonnet-5",
    keyPlaceholder: "sk-..."
  },
  {
    id: "opper",
    label: "Opper",
    // Pool ids exactly as GET api.opper.ai/v3/models lists them (2026-09-14):
    // a bare name is an Opper pool, and Opper picks the serving provider and
    // region per request. The vendor-prefixed catalog (anthropic/claude-sonnet-4-6,
    // azure/gpt-5, …) pins one provider and works as-is when typed in.
    // Full list at opper.ai/models.
    models: [
      "claude-sonnet-4-6",
      "claude-opus-5",
      "gpt-5.5",
      "gpt-5.4-mini",
      "gemini-3.8-flash",
      "deepseek-v4-pro",
      "kimi-k3",
      "mistral-large-2512"
    ],
    defaultModel: "claude-sonnet-4-6",
    keyPlaceholder: "API Key"
  },
  {
    id: "opencode-zen",
    label: "OpenCode Zen",
    // Pay-as-you-go gateway (opencode.ai/docs/zen); ids exactly as GET
    // /zen/v1/models lists them (2026-09-03). GPT-5.x, Grok and Muse Spark
    // are served only through the Responses API, which has no protocol here,
    // so they stay out until one exists.
    models: [
      "claude-sonnet-5",
      "claude-opus-5",
      "claude-fable-5-1",
      "claude-haiku-4-5",
      "gemini-3.7-flash",
      "gemini-3.1-pro",
      "kimi-k3",
      "kimi-k2.7-code",
      "deepseek-v4-pro",
      "deepseek-v4-flash",
      "glm-5.2",
      "minimax-m3",
      "qwen3.6-plus"
    ],
    defaultModel: "claude-sonnet-5",
    keyPlaceholder: "API Key"
  },
  {
    id: "opencode-go",
    label: "OpenCode Go",
    // $10/month subscription to open-weight coding models (opencode.ai/docs/go),
    // same key as Zen; ids exactly as GET /zen/go/v1/models lists them
    // (2026-09-03). GPT-5.6 Luna, Grok and Muse Spark are Responses-only and
    // left out for the same reason as above.
    models: [
      "kimi-k2.7-code",
      "kimi-k3",
      "glm-5.3",
      "glm-5.3-flash",
      "deepseek-v4-pro",
      "deepseek-v4-flash",
      "qwen3.8-max",
      "qwen3.8-flash",
      "minimax-m3",
      "mimo-v2.5-pro",
      "longcat-2.0"
    ],
    defaultModel: "kimi-k2.7-code",
    keyPlaceholder: "API Key"
  },
  {
    id: "custom",
    label: "Custom",
    models: [],
    defaultModel: "",
    keyPlaceholder: "API Key",
    needsBaseUrl: true
  }
];
function metaOf(id) {
  return AI_PROVIDERS.find((m) => m.id === id);
}
({
  genspark: {
    meta: metaOf("genspark")
  },
  codex: {
    meta: metaOf("codex")
  },
  anthropic: {
    meta: metaOf("anthropic")
  },
  gemini: {
    meta: metaOf("gemini")
  },
  deepseek: {
    meta: metaOf("deepseek")
  },
  openai: {
    meta: metaOf("openai")
  },
  kimi: {
    meta: metaOf("kimi")
  },
  glm: {
    meta: metaOf("glm")
  },
  qwen: {
    meta: metaOf("qwen")
  },
  doubao: {
    meta: metaOf("doubao")
  },
  minimax: {
    meta: metaOf("minimax")
  },
  xai: {
    meta: metaOf("xai")
  },
  mistral: {
    meta: metaOf("mistral")
  },
  openrouter: {
    meta: metaOf("openrouter")
  },
  requesty: {
    meta: metaOf("requesty")
  },
  opper: {
    meta: metaOf("opper")
  },
  "opencode-zen": {
    meta: metaOf("opencode-zen")
  },
  "opencode-go": {
    meta: metaOf("opencode-go")
  },
  custom: {
    meta: metaOf("custom")
  }
});
const VIEW_IMAGE_CHANNEL = "genoffice:view-image";
const DROP_OPEN_CHANNEL = "app:open-dropped-files";
const OPENABLE_DOC_RE = /\.(docx|xlsx|xlsm|xls|csv|pptx|pdf|md|markdown|html|htm)$/i;
const KNOWN_UNSUPPORTED_DOC_RE = /\.(doc|rtf|odt|ppt|pps|odp|ods|xlsb|pages|key|numbers)$/i;
const MAX_DROPPED_FILES = 20;
function tryResolvePath(file, getPathForFile) {
  try {
    return getPathForFile(file).trim();
  } catch {
    return "";
  }
}
function droppableFilePaths(ev, getPathForFile) {
  const transfer = ev.dataTransfer;
  if (!transfer || !transfer.types.includes("Files")) return null;
  const paths = [];
  for (const file of Array.from(transfer.files)) {
    const path = tryResolvePath(file, getPathForFile);
    if (path) paths.push(path);
  }
  return paths;
}
const INSTALLED = /* @__PURE__ */ Symbol.for("genoffice.drop-open-installed");
function installDropOpenBridge() {
  const holder = globalThis;
  if (typeof window === "undefined" || holder[INSTALLED]) return;
  holder[INSTALLED] = true;
  window.addEventListener("dragover", (ev) => {
    if (ev.defaultPrevented) return;
    if (!ev.dataTransfer?.types.includes("Files")) return;
    ev.preventDefault();
  });
  window.addEventListener("drop", (ev) => {
    if (ev.defaultPrevented) return;
    const paths = droppableFilePaths(ev, (file) => electron.webUtils.getPathForFile(file));
    if (!paths) return;
    const payload = paths.filter((p) => OPENABLE_DOC_RE.test(p) || KNOWN_UNSUPPORTED_DOC_RE.test(p));
    ev.preventDefault();
    if (payload.length === 0) return;
    electron.ipcRenderer.send(DROP_OPEN_CHANNEL, payload.slice(0, MAX_DROPPED_FILES));
  });
}
const api = {
  getLanguage: () => electron.ipcRenderer.invoke("app:get-language"),
  onLanguageChanged: (handler) => {
    const listener = (_event, lang) => handler(lang);
    electron.ipcRenderer.on("app:language-changed", listener);
    return () => electron.ipcRenderer.removeListener("app:language-changed", listener);
  },
  getTheme: () => electron.ipcRenderer.invoke("app:get-theme"),
  onThemeChanged: (handler) => {
    const listener = (_event, theme) => handler(theme);
    electron.ipcRenderer.on("app:theme-changed", listener);
    return () => electron.ipcRenderer.removeListener("app:theme-changed", listener);
  },
  getAutoSaveDefault: () => electron.ipcRenderer.invoke("app:get-auto-save-default"),
  onAutoSaveDefaultChanged: (handler) => {
    const listener = (_event, value) => handler(value);
    electron.ipcRenderer.on("app:auto-save-default-changed", listener);
    return () => electron.ipcRenderer.removeListener("app:auto-save-default-changed", listener);
  },
  getAiPanelPrefs: () => electron.ipcRenderer.invoke("app:get-ai-panel-prefs"),
  setAiPanelPrefs: (patch) => electron.ipcRenderer.invoke("app:set-ai-panel-prefs", patch),
  onAiPanelPrefsChanged: (handler) => {
    const listener = (_event, prefs) => handler(prefs);
    electron.ipcRenderer.on("app:ai-panel-prefs-changed", listener);
    return () => electron.ipcRenderer.removeListener("app:ai-panel-prefs-changed", listener);
  },
  onChromePressed: (handler) => {
    const listener = () => handler();
    electron.ipcRenderer.on("app:chrome-pressed", listener);
    return () => electron.ipcRenderer.removeListener("app:chrome-pressed", listener);
  },
  zoteroCommand: (command) => electron.ipcRenderer.invoke("zotero:command", command),
  onZoteroRequest: (handler) => {
    const listener = (_event, request) => handler(request);
    electron.ipcRenderer.on("zotero:request", listener);
    return () => electron.ipcRenderer.removeListener("zotero:request", listener);
  },
  respondToZotero: (response) => electron.ipcRenderer.send("zotero:response", response),
  openDocx: () => electron.ipcRenderer.invoke("docs:open"),
  openDocxPath: (path) => electron.ipcRenderer.invoke("docs:open-path", path),
  convertAltChunkHtml: (html) => electron.ipcRenderer.invoke("docs:altchunk-html-to-docx", html),
  openDocxDecrypt: (path, password) => electron.ipcRenderer.invoke("docs:open-decrypt", path, password),
  setDocPassword: (filePath, password) => electron.ipcRenderer.invoke("docs:set-password", filePath, password),
  docPasswordIntentRevision: async () => {
    const revision = await electron.ipcRenderer.invoke("docs:password-intent-revision");
    return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
  },
  discardDocPasswordIntents: (throughRevision) => electron.ipcRenderer.invoke("docs:discard-password-intents", throughRevision),
  consumePendingOpenDocx: () => electron.ipcRenderer.invoke("docs:consume-pending-open"),
  consumeNewBlankDoc: () => electron.ipcRenderer.invoke("docs:consume-new-blank"),
  consumeAiDocContent: () => electron.ipcRenderer.invoke("docs:consume-ai-doc-content"),
  consumeHeadlessExport: () => electron.ipcRenderer.invoke("docs:consume-headless-export"),
  headlessExportDone: (result) => electron.ipcRenderer.send("docs:headless-export-done", result),
  createDocument: (request) => electron.ipcRenderer.invoke("docs:create-document", request),
  onOpenDocx: (handler) => {
    const listener = (_event, result) => handler(result);
    electron.ipcRenderer.on("docs:opened", listener);
    return () => electron.ipcRenderer.removeListener("docs:opened", listener);
  },
  onRenamedDocx: (handler) => {
    const listener = (_event, paths) => handler(paths);
    electron.ipcRenderer.on("docs:renamed", listener);
    return () => electron.ipcRenderer.removeListener("docs:renamed", listener);
  },
  saveDocx: (path, data, auto) => electron.ipcRenderer.invoke("docs:save", path, data, auto === true),
  writeRecoveryCopy: (path, data) => electron.ipcRenderer.invoke("docs:write-recovery", path, data),
  onTeardown: (handler) => {
    const listener = () => handler();
    electron.ipcRenderer.on("docs:teardown", listener);
    return () => electron.ipcRenderer.removeListener("docs:teardown", listener);
  },
  respellKick: () => electron.ipcRenderer.invoke("docs:respell-kick"),
  spellDiag: (line) => electron.ipcRenderer.send("docs:spell-diag", line),
  saveDocxAs: (defaultName, data, sourcePath) => electron.ipcRenderer.invoke("docs:save-as", defaultName, data, sourcePath ?? null),
  saveDocxNew: (defaultName, data) => electron.ipcRenderer.invoke("docs:save-new", defaultName, data),
  saveDocxTo: (path, data, overwrite) => electron.ipcRenderer.invoke("docs:save-to", path, data, overwrite === true),
  onMcpCommand: (handler) => {
    const listener = (_event, message) => handler(message);
    electron.ipcRenderer.on("docs:mcp-command", listener);
    return () => electron.ipcRenderer.removeListener("docs:mcp-command", listener);
  },
  reportMcpResult: (result) => electron.ipcRenderer.send("docs:mcp-result", result),
  signalMcpReady: () => electron.ipcRenderer.send("docs:mcp-ready"),
  getRecentFiles: () => electron.ipcRenderer.invoke("docs:recent"),
  pickImage: () => electron.ipcRenderer.invoke("docs:pick-image"),
  fontMetrics: (family) => electron.ipcRenderer.invoke("docs:font-metrics", family),
  print: (scale) => electron.ipcRenderer.invoke("docs:print", scale),
  exportPdf: (defaultName, pageWidthTwips, pageHeightTwips, outPath, scale) => electron.ipcRenderer.invoke(
    "docs:export-pdf",
    defaultName,
    pageWidthTwips,
    pageHeightTwips,
    outPath,
    scale
  ),
  exportHtml: (defaultName, html, outPath) => electron.ipcRenderer.invoke("docs:export-html", defaultName, html, outPath),
  printPdfBuffer: (pageWidthTwips, pageHeightTwips, scale) => electron.ipcRenderer.invoke("docs:print-pdf-buffer", pageWidthTwips, pageHeightTwips, scale),
  saveMergedPdf: (defaultName, base64Parts, outPath) => electron.ipcRenderer.invoke("docs:save-merged-pdf", defaultName, base64Parts, outPath),
  pickExportImagesTarget: () => electron.ipcRenderer.invoke("docs:pick-export-images-target"),
  takeExportPdf: (pdfPath) => electron.ipcRenderer.invoke("docs:take-export-pdf", pdfPath),
  writeExportImage: (dir, fileName, pngBase64) => electron.ipcRenderer.invoke("docs:write-export-image", dir, fileName, pngBase64),
  saveImageAs: (src) => electron.ipcRenderer.invoke("docs:save-image-as", src),
  onViewImage: (handler) => {
    const listener = (_event, src) => handler(src);
    electron.ipcRenderer.on(VIEW_IMAGE_CHANNEL, listener);
    return () => electron.ipcRenderer.removeListener(VIEW_IMAGE_CHANNEL, listener);
  },
  getAiSettings: () => electron.ipcRenderer.invoke("ai:get-settings"),
  setAiSettings: (settings) => electron.ipcRenderer.invoke("ai:set-settings", settings),
  getAiModels: () => electron.ipcRenderer.invoke("ohino:ai-get-models"),
  selectAiModel: (id) => electron.ipcRenderer.invoke("ohino:ai-select-model", id),
  aiChat: (request) => electron.ipcRenderer.invoke("ai:chat", request),
  aiStream: (request) => electron.ipcRenderer.invoke("ai:stream", request),
  aiStreamCancel: (requestId) => electron.ipcRenderer.invoke("ai:stream-cancel", requestId),
  aiGskStatus: (withEmail) => electron.ipcRenderer.invoke("ai:gsk-status", withEmail),
  aiGskLogin: () => electron.ipcRenderer.invoke("ai:gsk-login"),
  webSearch: (query, maxResults) => electron.ipcRenderer.invoke("ai:web-search", query, maxResults),
  imageSearch: (query, maxResults) => electron.ipcRenderer.invoke("ai:image-search", query, maxResults),
  fetchImage: (url) => electron.ipcRenderer.invoke("ai:fetch-image", url),
  aiGenerateImage: (op) => electron.ipcRenderer.invoke("docs:ai-generate-image", op),
  pickAttachments: () => electron.ipcRenderer.invoke("files:pick"),
  addAttachmentPaths: (paths) => electron.ipcRenderer.invoke("files:add", paths),
  addPastedImage: (data, ext) => electron.ipcRenderer.invoke("files:add-pasted-image", data, ext),
  copyImageToClipboard: (dataUrl, metaJson) => electron.ipcRenderer.invoke("docs:copy-image-to-clipboard", dataUrl, metaJson),
  readAttachment: (path, offset, maxChars) => electron.ipcRenderer.invoke("files:read", path, offset, maxChars),
  readAttachmentImage: (path) => electron.ipcRenderer.invoke("files:read-image", path),
  getPathForFile: (file) => electron.webUtils.getPathForFile(file),
  openNewTab: (openPath) => electron.ipcRenderer.invoke("win:new", openPath ?? null),
  listDocsTabs: () => electron.ipcRenderer.invoke("win:list"),
  focusDocsTab: (id) => electron.ipcRenderer.invoke("win:focus", id),
  onAiStream: (handler) => {
    const listener = (_event, chunk) => handler(chunk);
    electron.ipcRenderer.on("ai:stream-chunk", listener);
    return () => electron.ipcRenderer.removeListener("ai:stream-chunk", listener);
  },
  onMenuCommand: (handler) => {
    const listener = (_event, command, payload) => handler(command, payload);
    electron.ipcRenderer.on("menu:command", listener);
    return () => electron.ipcRenderer.removeListener("menu:command", listener);
  },
  onCloseCheck: (handler) => {
    const listener = () => handler();
    electron.ipcRenderer.on("docs:close-check", listener);
    return () => electron.ipcRenderer.removeListener("docs:close-check", listener);
  },
  reportViewMenuState: (state) => electron.ipcRenderer.send("docs:view-menu-state", {
    aiSidebar: state?.aiSidebar === true,
    darkCanvas: state?.darkCanvas === true
  }),
  reportCloseCheck: (state) => electron.ipcRenderer.send("docs:close-check-result", {
    dirty: state?.dirty === true,
    autoSave: state?.autoSave === true,
    filePath: typeof state?.filePath === "string" ? state.filePath : null
  }),
  onCloseSaveRequest: (handler) => {
    const listener = () => handler();
    electron.ipcRenderer.on("docs:close-save-request", listener);
    return () => electron.ipcRenderer.removeListener("docs:close-save-request", listener);
  },
  reportCloseSaveResult: (ok) => electron.ipcRenderer.send("docs:close-save-result", ok === true)
};
const projectApi = {
  resolveChat: (args) => electron.ipcRenderer.invoke("project:resolveChat", args),
  appendChat: (args) => electron.ipcRenderer.invoke("project:appendChat", args),
  loadChat: (args) => electron.ipcRenderer.invoke("project:loadChat", args),
  rebindChat: (args) => electron.ipcRenderer.invoke("project:rebindChat", args)
};
electron.contextBridge.exposeInMainWorld("desktop", api);
electron.contextBridge.exposeInMainWorld("projectApi", projectApi);
installDropOpenBridge();

/* ohino-ai-model-selector-patch */
try {
  Promise.resolve(electron.webFrame.executeJavaScript("/* ohino patch: AI 对话框内的模型选择器 + 快捷提问引导。由 build-office.mjs 追加到各编辑器 preload 末尾。 */\n(() => {\n  if (typeof window === 'undefined' || window.__ohinoAiModelSelectorInstalled) return\n  window.__ohinoAiModelSelectorInstalled = true\n\n  const SELECT_ID = 'ohino-ai-model-select'\n  const CHIP_ID = 'ohino-ai-model-chip'\n  const CSS_ID = 'ohino-ai-composer-style'\n  const SUGGEST_ID = 'ohino-ai-suggestions'\n\n  // 各编辑器的 API 全局名不同：sheets=desktopApi / docs=desktop / slides=slidesApi\n  function aiApi() {\n    for (const name of ['desktopApi', 'desktop', 'slidesApi', 'pdfApi']) {\n      const api = window[name]\n      if (api && typeof api.getAiModels === 'function') return api\n    }\n    return null\n  }\n\n  function currentModels() {\n    const api = aiApi()\n    if (!api) return Promise.resolve(null)\n    return Promise.resolve(api.getAiModels()).then((r) => r).catch(() => null)\n  }\n\n  /* ---------------- 输入框整体美化（幂等注入一段作用域 CSS） ---------------- */\n  // 只作用于 AI 面板输入区，不碰编辑器其它部分；颜色/圆角/过渡全部复用原生变量。\n  const COMPOSER_CSS = `\n#${CHIP_ID} {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  height: 28px;\n  max-width: 190px;\n  padding: 0 8px 0 10px;\n  border: 1px solid var(--color-border-default);\n  border-radius: 999px;\n  background: var(--color-bg-subtle);\n  color: var(--color-text-secondary);\n  font-family: inherit;\n  font-size: var(--text-caption);\n  line-height: 1;\n  cursor: pointer;\n  flex-shrink: 0;\n  transition: background var(--transition-fast), border-color var(--transition-fast), box-shadow var(--transition-fast);\n}\n#${CHIP_ID}:hover {\n  background: var(--color-bg-page);\n  border-color: var(--color-border-strong);\n}\n#${CHIP_ID}:focus-within {\n  border-color: var(--accent, var(--color-border-strong));\n  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, var(--color-border-strong)) 18%, transparent);\n}\n#${CHIP_ID} .ohino-chip-dot {\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  background: var(--accent, var(--color-text-tertiary));\n  flex-shrink: 0;\n}\n#${SELECT_ID} {\n  appearance: none;\n  -webkit-appearance: none;\n  border: none;\n  outline: none;\n  background: transparent;\n  color: inherit;\n  font-family: inherit;\n  font-size: inherit;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  max-width: 140px;\n  padding: 0;\n  text-overflow: ellipsis;\n}\n#${CHIP_ID} .ohino-chip-caret {\n  font-size: 9px;\n  line-height: 1;\n  opacity: 0.7;\n  transform: translateY(-1px);\n}\n.ai-input-box:focus-within {\n  border-color: var(--accent, var(--color-border-strong)) !important;\n  box-shadow: 0 6px 30px rgb(0 0 0 / 10%), 0 0 0 1px var(--accent, var(--color-border-strong)) !important;\n}\n.ai-input-box textarea::placeholder {\n  color: var(--color-text-tertiary);\n  font-weight: 400;\n}\n.ai-input-box textarea {\n  margin: 9px 0 2px !important;\n  min-height: 40px !important;\n}\n.ai-input-footer {\n  gap: 8px;\n  padding-top: 2px !important;\n}\n`.replace(/\\n\\s*/g, ' ')\n\n  function injectComposerCss() {\n    if (document.getElementById(CSS_ID)) return\n    const style = document.createElement('style')\n    style.id = CSS_ID\n    style.textContent = COMPOSER_CSS\n    const head = document.head || (document.getElementsByTagName && document.getElementsByTagName('head')[0])\n    if (head) head.appendChild(style)\n  }\n\n  /* ---------------- 模型下拉框（精致 chip） ---------------- */\n  function buildSelect(models) {\n    if (!models || !Array.isArray(models.items) || !models.items.length) return null\n    const chip = document.createElement('span')\n    chip.id = CHIP_ID\n    const dot = document.createElement('span')\n    dot.className = 'ohino-chip-dot'\n    const select = document.createElement('select')\n    select.id = SELECT_ID\n    select.title = '选择 AI 模型'\n    select.setAttribute('aria-label', '选择 AI 模型')\n    for (const item of models.items) {\n      const opt = document.createElement('option')\n      opt.value = String(item.id || '')\n      const label = String(item.label || item.id || '')\n      opt.textContent = label.includes(' · ') ? label.split(' · ').pop() : label\n      if (item.id === models.currentId) opt.selected = true\n      select.appendChild(opt)\n    }\n    select.addEventListener('change', () => {\n      const api = aiApi()\n      if (api && typeof api.selectAiModel === 'function') {\n        Promise.resolve(api.selectAiModel(select.value)).catch(() => {})\n      }\n    })\n    const caret = document.createElement('span')\n    caret.className = 'ohino-chip-caret'\n    caret.textContent = '▾'\n    chip.appendChild(dot)\n    chip.appendChild(select)\n    chip.appendChild(caret)\n    return chip\n  }\n\n  /* ---------------- 快捷提问引导（模型按当前表格动态生成） ---------------- */\n  // 固定兜底：拿不到表格上下文或模型调用失败时才用，保证永远有可用引导。\n  const FALLBACK_SUGGESTIONS = [\n    { icon: '📊', label: '分析数据', prompt: '分析这个表格的数据，总结关键发现、趋势和异常' },\n    { icon: '🔍', label: '校验表格', prompt: '检查这个表格的问题：公式错误、引用范围没覆盖全部数据、合计行漏加列；同一列数字和文本混用、日期格式不统一、异常值和重复行；合计与明细对不上。列出发现的问题并给出修复建议' },\n    { icon: '🔢', label: '统计汇总', prompt: '按关键字段分组统计，列出数值最高/最低的前几项，并说明分布特征' },\n  ]\n  const SUGGEST_CACHE = {} // key: 采集到的表格指纹 -> 动态推荐，避免重复调用模型\n  const ICONS = ['📊', '🔍', '🔢', '📈', '🧮', '🕳️']\n\n  /**\n   * 采集当前文档上下文。用 preload 暴露的全局 API 名判定编辑器（与 aiApi 一致），\n   * 比 DOM class 可靠：sheets=desktopApi / docs=desktop / slides=slidesApi。\n   * sheets/slides：__genofficeControl({cmd:'context'}) 读表头样本 / 前几页文本（由 patch-* 注入）。\n   * docs：selection 命令读选中文本；无选区时退化为空上下文。\n   */\n  function editorKind() {\n    for (const [name, kind] of [['slidesApi', 'slides'], ['desktopApi', 'sheets'], ['desktop', 'docs']]) {\n      const api = window[name]\n      if (api && typeof api.getAiModels === 'function') return kind\n    }\n    return document.querySelector('.sheet-body, .sheets-app, [class*=\"sheet\"]') ? 'sheets' : 'docs'\n  }\n\n  function collectContextOnce() {\n    const control = window.__genofficeControl\n    if (typeof control !== 'function') return null\n    const kind = editorKind()\n    if (kind === 'slides') {\n      const res = control({ cmd: 'context', slides: 3 })\n      if (!res || res.status !== 'ok' || !res.result) return null\n      const r = res.result\n      if (!Array.isArray(r.decks) || !r.decks.length) return null\n      return { kind: 'slides', total: r.total, current: r.current, decks: r.decks }\n    }\n    if (kind === 'sheets') {\n      const res = control({ cmd: 'context', rows: 8, cols: 12 })\n      if (!res || res.status !== 'ok' || !res.result) return null\n      const r = res.result\n      if (!Array.isArray(r.values) || !r.values.length) return null\n      return { kind: 'sheets', sheet: r.sheet, sheets: r.sheetNames, values: r.values }\n    }\n    const res = control({ cmd: 'selection' })\n    if (!res || res.status !== 'ok' || !res.result || !res.result.text) return null\n    return { kind: 'docs', text: String(res.result.text).slice(0, 2000) }\n  }\n\n  // 注入脚本在 preload 阶段执行，__genofficeControl 由 renderer mount 后才挂到 window；\n  // 且打开工作簿需要时间。轮询等待，拿到上下文或超时后再决定是否用固定兜底。\n  function collectContext(attempt = 0) {\n    try {\n      const ctx = collectContextOnce()\n      if (ctx) return Promise.resolve(ctx)\n    } catch { /* control 抛错视为未就绪 */ }\n    if (attempt >= 40) return Promise.resolve(null) // 约 8 秒后放弃\n    return new Promise((resolve) => setTimeout(() => resolve(collectContext(attempt + 1)), 200))\n  }\n\n  function contextFingerprint(ctx) {\n    if (!ctx) return ''\n    try {\n      const payload = ctx.values || ctx.decks || ctx.text || ''\n      return `${ctx.kind}|${ctx.sheet || ctx.total || ''}|${JSON.stringify(payload).slice(0, 400)}`\n    } catch { return '' }\n  }\n\n  const SUGGEST_SYSTEM = [\n    '你是表格/文档/演示文稿助手的快捷操作生成器。',\n    '根据用户给出的表格表头样本、文档片段或演示文稿文本，生成恰好 3 条最贴合这份内容的快捷操作建议；演示文稿的建议应围绕内容梳理、要点提炼、排版与表达优化。',\n    '每条是一个 JSON 对象：{\"label\":\"≤10字的简短标题\",\"prompt\":\"点击后发送给AI的完整指令\"}。',\n    'prompt 必须具体引用真实存在的列名/字段或页面内容，且是用户在这份内容上真正会做的分析、校验、统计或编辑；不要输出与内容无关的泛泛建议。',\n    '只输出 JSON 数组，不要任何解释、代码块标记或多余文字。',\n  ].join('\\n')\n\n  /** 走主进程 ai:chat 通道让模型生成 3 条推荐；失败返回 null（调用方降级）。 */\n  function generateSuggestions(ctx) {\n    const api = aiApi()\n    if (!api || typeof api.aiChat !== 'function') return Promise.resolve(null)\n    if (!ctx) return Promise.resolve(null)\n    const header = Array.isArray(ctx.values) ? (ctx.values[0] || []).join(' | ') : ''\n    const sample = Array.isArray(ctx.values) ? ctx.values.slice(1, 6).map((r) => r.join(' | ')).join('\\n') : ''\n    let user\n    if (ctx.kind === 'sheets') {\n      user = `工作表：${ctx.sheet || '未命名'}\\n全部工作表：${(ctx.sheets || []).join('、')}\\n表头：${header}\\n样本行：\\n${sample}`\n    } else if (ctx.kind === 'slides') {\n      const pages = (ctx.decks || []).map((d) => `第${Number(d.index) + 1}页：${String(d.text || '').slice(0, 600)}`).join('\\n')\n      user = `演示文稿共 ${ctx.total || '?'} 页，当前第 ${Number(ctx.current) + 1} 页。前几页文本：\\n${pages}`\n    } else {\n      user = `文档片段：${ctx.text}`\n    }\n    const fp = contextFingerprint(ctx)\n    if (SUGGEST_CACHE[fp]) return Promise.resolve(SUGGEST_CACHE[fp])\n    return Promise.resolve()\n      .then(() => api.aiChat({ system: SUGGEST_SYSTEM, user, tier: 'fast' }))\n      .then((res) => {\n        const text = res && typeof res.content === 'string' ? res.content : (typeof res === 'string' ? res : '')\n        if (!text) return null\n        const list = parseSuggestions(text)\n        if (list.length === 3) {\n          SUGGEST_CACHE[fp] = list\n          return list\n        }\n        return null\n      })\n      .catch(() => null)\n  }\n\n  /** 从模型输出里稳健解析 3 条 {label,prompt}：容忍代码块围栏和前后文字。 */\n  function parseSuggestions(text) {\n    let s = String(text || '').trim()\n    s = s.replace(/^```(?:json)?\\s*/i, '').replace(/\\s*```$/, '')\n    const start = s.indexOf('[')\n    const end = s.lastIndexOf(']')\n    if (start < 0 || end <= start) return []\n    let arr\n    try { arr = JSON.parse(s.slice(start, end + 1)) } catch { return [] }\n    if (!Array.isArray(arr)) return []\n    const out = []\n    for (const item of arr.slice(0, 3)) {\n      const label = String(item && item.label || '').trim().slice(0, 12)\n      const prompt = String(item && item.prompt || '').trim().slice(0, 400)\n      if (!label || !prompt) continue\n      out.push({ icon: ICONS[out.length % ICONS.length], label, prompt })\n    }\n    return out.length === 3 ? out : []\n  }\n\n  function fillAndSend(text) {\n    const ta = document.querySelector('.ai-input-box textarea')\n    if (!ta) return\n    // React 受控组件：用原生 setter 绕过 value 追踪，再派发 input 事件\n    const proto = Object.getPrototypeOf(ta)\n    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set\n    if (setter) setter.call(ta, text)\n    else ta.value = text\n    ta.dispatchEvent(new Event('input', { bubbles: true }))\n    // 等 React state 更新后触发 Enter 发送（编辑器 onKeyDown: Enter && !shiftKey 发送）\n    setTimeout(() => {\n      ta.dispatchEvent(new KeyboardEvent('keydown', {\n        key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,\n      }))\n    }, 60)\n  }\n\n  function makeCard(s) {\n    const card = document.createElement('button')\n    card.type = 'button'\n    Object.assign(card.style, {\n      display: 'flex',\n      alignItems: 'center',\n      gap: '10px',\n      width: '100%',\n      padding: '10px 12px',\n      border: '1px solid var(--color-border-default)',\n      borderRadius: 'var(--radius-8)',\n      background: 'var(--color-bg-subtle)',\n      color: 'var(--color-text-primary)',\n      fontFamily: 'inherit',\n      fontSize: 'var(--text-small)',\n      textAlign: 'left',\n      cursor: 'pointer',\n      transition: 'all var(--transition-fast)',\n    })\n    // 用 DOM 节点拼装，避免把模型返回的文本当 HTML 解析（防注入）\n    const icon = document.createElement('span')\n    icon.style.cssText = 'font-size:16px;line-height:1'\n    icon.textContent = s.icon || '✨'\n    const label = document.createElement('span')\n    label.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'\n    label.textContent = s.label\n    const arrow = document.createElement('span')\n    arrow.style.cssText = `color:var(--color-text-tertiary);font-size:var(--text-caption)`\n    arrow.textContent = '→'\n    card.appendChild(icon)\n    card.appendChild(label)\n    card.appendChild(arrow)\n    card.addEventListener('mouseenter', () => {\n      card.style.borderColor = 'var(--color-border-strong)'\n      card.style.background = 'var(--color-bg-page)'\n    })\n    card.addEventListener('mouseleave', () => {\n      card.style.borderColor = 'var(--color-border-default)'\n      card.style.background = 'var(--color-bg-subtle)'\n    })\n    card.addEventListener('click', () => fillAndSend(s.prompt))\n    return card\n  }\n\n  function renderSuggestions(box, list) {\n    // 先清空旧卡片（用 children 副本，避免边删边遍历）\n    for (const child of [...box.children]) child.remove && child.remove()\n    for (const s of list) box.appendChild(makeCard(s))\n  }\n\n  function buildSuggestions() {\n    const box = document.createElement('div')\n    box.id = SUGGEST_ID\n    Object.assign(box.style, {\n      display: 'grid',\n      gridTemplateColumns: '1fr',\n      gap: '8px',\n      margin: '20px 10px 0',\n      textAlign: 'left',\n    })\n    renderSuggestions(box, FALLBACK_SUGGESTIONS)\n\n    // 异步：采集表格上下文 → 模型生成 → 替换。失败则保留固定兜底。\n    collectContext()\n      .then((ctx) => {\n        if (!ctx || !box.isConnected) return null\n        return generateSuggestions(ctx)\n      })\n      .then((list) => {\n        if (list && list.length === 3 && box.isConnected) renderSuggestions(box, list)\n      })\n      .catch(() => { /* 保留固定兜底 */ })\n    return box\n  }\n\n  /* ---------------- 挂载 ---------------- */\n  function insertSelect() {\n    if (document.getElementById(CHIP_ID)) return\n    const footers = document.querySelectorAll('.ai-input-footer')\n    if (!footers.length) return\n    const footer = footers[footers.length - 1]\n    currentModels().then((models) => {\n      if (document.getElementById(CHIP_ID)) return\n      const chip = buildSelect(models)\n      if (!chip) return\n      footer.insertBefore(chip, footer.firstChild)\n    })\n  }\n\n  function insertSuggestions() {\n    const empty = document.querySelector('.ai-chat-empty')\n    const existing = document.getElementById(SUGGEST_ID)\n    if (!empty) {\n      // 对话已开始，空状态消失 → 移除引导卡片，避免残留\n      if (existing) existing.remove()\n      return\n    }\n    if (existing) return\n    // 只在空状态（无对话）时显示\n    empty.parentNode.insertBefore(buildSuggestions(), empty.nextSibling)\n  }\n\n  function attach() {\n    injectComposerCss()\n    insertSelect()\n    insertSuggestions()\n  }\n\n  const start = () => {\n    attach()\n    const observer = new MutationObserver(() => attach())\n    observer.observe(document.documentElement, { childList: true, subtree: true })\n    window.addEventListener('ohino:ai-models-changed', attach)\n  }\n\n  if (document.readyState === 'loading') {\n    document.addEventListener('DOMContentLoaded', start, { once: true })\n  } else {\n    start()\n  }\n})()\n")).catch((e) => console.warn('[ohino] ai model selector inject failed:', e));
} catch (e) { console.warn('[ohino] ai model selector inject failed:', e); }
