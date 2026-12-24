import {
  MAX_DRAFT_CHARS,
  MAX_NOTES_CHARS,
  PrmptdClient,
  computeLineDiff,
  type DaemonSettingsResponse,
  type FramingMode,
  type ManagedPolicy,
  type ProviderName,
  type RewriteResponse,
  type SettingsProviderKey,
  type SuggestedEdit,
  type TargetSelection,
  type WorkspacePreset
} from "@prmptd/shared";

const STORAGE_KEY = "prmptd_sidepanel_state_v1";

const COPY_SVG_PATH =
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.6" stroke="currentColor" stroke-width="1.4" />' +
  '<path d="M10.5 5.5V3.9A1.4 1.4 0 0 0 9.1 2.5H3.9A1.4 1.4 0 0 0 2.5 3.9v5.2a1.4 1.4 0 0 0 1.4 1.4h1.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />';
const CHECK_SVG_PATH =
  '<path d="M3.25 8.5L6.5 11.75L12.75 4.75" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />';

type ThemeMode = "system" | "light" | "dark";

interface PersistedState {
  framing: FramingMode;
  theme?: ThemeMode;
  draft: string;
  notes: string;
  humanize: boolean;
  presets: WorkspacePreset[];
  lastResponse?: RewriteResponse;
}

const daemonStatusEl = document.getElementById("daemonStatus") as HTMLSpanElement;
const themeBtnEl = document.getElementById("themeBtn") as HTMLButtonElement;
const themeIconEl = document.getElementById("themeIcon") as unknown as SVGSVGElement;
const optionsBtnEl = document.getElementById("optionsBtn") as HTMLButtonElement;
const optionsDrawerEl = document.getElementById("optionsDrawer") as HTMLElement;
const offlineBannerEl = document.getElementById("offlineBanner") as HTMLParagraphElement;
const diagBtnEl = document.getElementById("diagBtn") as HTMLButtonElement;
const settingsBtnEl = document.getElementById("settingsBtn") as HTMLButtonElement;
const settingsPanelEl = document.getElementById("settingsPanel") as HTMLElement;
const settingsBackBtnEl = document.getElementById("settingsBackBtn") as HTMLButtonElement;
const settingsPreferredSelectEl = document.getElementById("settingsPreferredSelect") as HTMLSelectElement;
const settingsProviderSelectEl = document.getElementById("settingsProviderSelect") as HTMLSelectElement;
const settingsKeyBadgeEl = document.getElementById("settingsKeyBadge") as HTMLSpanElement;
const settingsModelInputEl = document.getElementById("settingsModelInput") as HTMLInputElement;
const settingsApiKeyInputEl = document.getElementById("settingsApiKeyInput") as HTMLInputElement;
const settingsSessionOnlyEl = document.getElementById("settingsSessionOnly") as HTMLInputElement;
const settingsSaveBtnEl = document.getElementById("settingsSaveBtn") as HTMLButtonElement;
const settingsTestBtnEl = document.getElementById("settingsTestBtn") as HTMLButtonElement;
const settingsClearKeyBtnEl = document.getElementById("settingsClearKeyBtn") as HTMLButtonElement;
const settingsStatusEl = document.getElementById("settingsStatus") as HTMLParagraphElement;
const settingsStorageHintEl = document.getElementById("settingsStorageHint") as HTMLSpanElement;
const mainShellEl = document.getElementById("mainShell") as HTMLElement;
const policyBannerEl = document.getElementById("policyBanner") as HTMLParagraphElement;
const modePillBtnEl = document.getElementById("modePillBtn") as HTMLButtonElement;
const modePillDotEl = document.getElementById("modePillDot") as HTMLSpanElement;
const modePillLabelEl = document.getElementById("modePillLabel") as HTMLSpanElement;
const modePopoverEl = document.getElementById("modePopover") as HTMLDivElement;
const framingSegmentedEl = document.getElementById("framingSegmented") as HTMLDivElement;
const routeReceiptEl = document.getElementById("routeReceipt") as HTMLSpanElement;
const draftInputEl = document.getElementById("draftInput") as HTMLTextAreaElement;
const notesInputEl = document.getElementById("notesInput") as HTMLTextAreaElement;
const presetsRowEl = document.getElementById("presetsRow") as HTMLDivElement;
const presetSelectEl = document.getElementById("presetSelect") as HTMLSelectElement;
const savePresetBtnEl = document.getElementById("savePresetBtn") as HTMLButtonElement;
const humanizeToggleEl = document.getElementById("humanizeToggle") as HTMLInputElement;
const rewriteBtnEl = document.getElementById("rewriteBtn") as HTMLButtonElement;
const rewriteBtnLabelEl = document.getElementById("rewriteBtnLabel") as HTMLSpanElement;
const clearBtnEl = document.getElementById("clearBtn") as HTMLButtonElement;
const statusMessageEl = document.getElementById("statusMessage") as HTMLParagraphElement;
const errorMessageEl = document.getElementById("errorMessage") as HTMLParagraphElement;
const emptyStateEl = document.getElementById("emptyState") as HTMLElement;
const resultSectionEl = document.getElementById("resultSection") as HTMLElement;
const viewPromptBtnEl = document.getElementById("viewPromptBtn") as HTMLButtonElement;
const viewDiffBtnEl = document.getElementById("viewDiffBtn") as HTMLButtonElement;
const metaBadgeEl = document.getElementById("metaBadge") as HTMLSpanElement;
const rewrittenOutputEl = document.getElementById("rewrittenOutput") as HTMLTextAreaElement;
const diffOutputEl = document.getElementById("diffOutput") as HTMLDivElement;
const warningsBoxEl = document.getElementById("warningsBox") as HTMLDivElement;
const warningsListEl = document.getElementById("warningsList") as HTMLUListElement;
const patchNoteBoxEl = document.getElementById("patchNoteBox") as HTMLDivElement;
const patchNoteTextEl = document.getElementById("patchNoteText") as HTMLParagraphElement;
const questionsBoxEl = document.getElementById("questionsBox") as HTMLDetailsElement;
const questionsCountEl = document.getElementById("questionsCount") as HTMLSpanElement;
const questionsListEl = document.getElementById("questionsList") as HTMLUListElement;
const editsBoxEl = document.getElementById("editsBox") as HTMLDetailsElement;
const editsCountEl = document.getElementById("editsCount") as HTMLSpanElement;
const editsListEl = document.getElementById("editsList") as HTMLDivElement;
const copyBtnEl = document.getElementById("copyBtn") as HTMLButtonElement;
const copyIconEl = document.getElementById("copyIcon") as unknown as SVGSVGElement;
const copyBtnLabelEl = document.getElementById("copyBtnLabel") as HTMLSpanElement;

let managedPolicy: ManagedPolicy = {};
let lastHealthSummary: Record<string, unknown> = {};
let showingDiff = false;
let daemonSettings: DaemonSettingsResponse | undefined;
// Strictly in-memory session-only overrides — never written to chrome.storage or Diag
const sessionKeys: Partial<Record<SettingsProviderKey, string>> = {};
const sessionModels: Partial<Record<SettingsProviderKey, string>> = {};

const client = new PrmptdClient({
  baseUrl: "http://127.0.0.1:4318",
  getAuthToken: () => managedPolicy.authToken
});

let state: PersistedState = {
  framing: "auto",
  theme: "system",
  draft: "",
  notes: "",
  humanize: false,
  presets: []
};

const THEME_ICONS: Record<ThemeMode, string> = {
  system:
    '<circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.4" /><path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" />',
  light:
    '<circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.4" /><path d="M8 1.75v1.35M8 12.9v1.35M1.75 8h1.35M12.9 8h1.35M3.58 3.58l.95.95M11.47 11.47l.95.95M12.42 3.58l-.95.95M4.53 11.47l-.95.95" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />',
  dark:
    '<path d="M12.9 10.1A5.25 5.25 0 0 1 5.9 3.1a5.5 5.5 0 1 0 7 7Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />'
};

function applyTheme(mode: ThemeMode): void {
  const normalized: ThemeMode = mode === "light" || mode === "dark" ? mode : "system";
  state.theme = normalized;
  if (normalized === "system") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", normalized);
  }
  const label = normalized === "system" ? "Auto" : normalized === "light" ? "Light" : "Dark";
  themeBtnEl.title = `Theme: ${label}`;
  themeBtnEl.setAttribute("aria-label", `Theme: ${label} (click to switch)`);
  themeIconEl.innerHTML = THEME_ICONS[normalized];
}

let statusTimer: number | undefined;
let copyTimer: number | undefined;

function setStatus(msg: string): void {
  if (statusTimer) window.clearTimeout(statusTimer);
  if (!msg) {
    statusMessageEl.textContent = "";
    statusMessageEl.hidden = true;
    return;
  }
  statusMessageEl.textContent = msg;
  statusMessageEl.hidden = false;
  statusTimer = window.setTimeout(() => {
    statusMessageEl.textContent = "";
    statusMessageEl.hidden = true;
  }, 2600);
}

function setError(msg: string | null): void {
  if (!msg) {
    errorMessageEl.hidden = true;
    errorMessageEl.textContent = "";
    return;
  }
  errorMessageEl.textContent = msg;
  errorMessageEl.hidden = false;
}

function setContextOpen(open: boolean): void {
  optionsDrawerEl.hidden = !open;
  optionsBtnEl.setAttribute("aria-expanded", String(open));
}

function setModePopoverOpen(open: boolean): void {
  modePopoverEl.hidden = !open;
  modePillBtnEl.setAttribute("aria-expanded", String(open));
}

function setViewMode(diff: boolean): void {
  showingDiff = diff;
  rewrittenOutputEl.hidden = diff;
  diffOutputEl.hidden = !diff;
  viewPromptBtnEl.setAttribute("aria-selected", String(!diff));
  viewDiffBtnEl.setAttribute("aria-selected", String(diff));
}

function updateFramingUi(): void {
  const buttons = Array.from(framingSegmentedEl.querySelectorAll<HTMLButtonElement>(".seg-btn"));
  for (const btn of buttons) {
    const selected = btn.dataset.framing === state.framing;
    btn.setAttribute("aria-checked", String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
  modePillLabelEl.textContent =
    state.framing === "auto" ? "Auto" : state.framing === "web" ? "Chat" : "Adv";
  modePillDotEl.hidden = !state.humanize;
  if (state.lastResponse?.meta.intent) {
    const prefix = state.lastResponse.meta.autoRouted ? "auto" : state.lastResponse.meta.target;
    routeReceiptEl.textContent = `${prefix} · ${state.lastResponse.meta.intent}`;
  } else {
    routeReceiptEl.textContent = state.framing === "auto" ? "auto" : state.framing;
  }
}

function wireFramingButtons(): void {
  const buttons = Array.from(framingSegmentedEl.querySelectorAll<HTMLButtonElement>(".seg-btn"));
  buttons.forEach((btn, idx) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.framing as FramingMode;
      if (mode === "auto" || mode === "web" || mode === "ai") {
        state.framing = mode;
        updateFramingUi();
        void saveState();
      }
    });
    btn.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const nextBtn = buttons[(idx + delta + buttons.length) % buttons.length];
      const mode = nextBtn.dataset.framing as FramingMode;
      if (mode === "auto" || mode === "web" || mode === "ai") {
        state.framing = mode;
        updateFramingUi();
        void saveState();
        nextBtn.focus();
      }
    });
  });
}

function effectiveTarget(): TargetSelection {
  if (managedPolicy.lockedTargets?.length === 1) {
    return managedPolicy.lockedTargets[0];
  }
  return "auto";
}

function populatePresets(): void {
  presetsRowEl.hidden = Boolean(managedPolicy.disablePresets);
  presetSelectEl.innerHTML = '<option value="">Saved presets</option>';
  for (const preset of state.presets) {
    const opt = document.createElement("option");
    opt.value = preset.id;
    opt.textContent = preset.name;
    presetSelectEl.appendChild(opt);
  }
}

function hasChromeStorage(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome.storage);
}

async function loadManagedPolicy(): Promise<void> {
  if (!hasChromeStorage()) return;
  try {
    const managed = (await chrome.storage.managed?.get(null)) as ManagedPolicy | undefined;
    if (managed && typeof managed === "object") {
      managedPolicy = managed;
      if (managed.daemonUrl) client.setBaseUrl(managed.daemonUrl);
      const notes: string[] = [];
      if (managed.lockedTargets?.length) notes.push(`targets: ${managed.lockedTargets.join(", ")}`);
      if (managed.forceHumanize) notes.push("humanize enforced");
      if (managed.disablePresets) notes.push("presets disabled");
      if (notes.length > 0) {
        policyBannerEl.textContent = `Managed policy · ${notes.join(" · ")}`;
        policyBannerEl.hidden = false;
      }
    }
  } catch {
    // Unmanaged browser install
  }
}

async function saveState(): Promise<void> {
  if (!hasChromeStorage()) return;
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
  } catch {
    // Ignore storage quota/permission errors
  }
}

async function loadState(): Promise<void> {
  await loadManagedPolicy();
  wireFramingButtons();

  if (hasChromeStorage()) {
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      const saved = stored[STORAGE_KEY] as Partial<PersistedState> | undefined;
      if (saved) {
        if (saved.framing === "auto" || saved.framing === "web" || saved.framing === "ai") {
          state.framing = saved.framing;
        }
        if (saved.theme === "system" || saved.theme === "light" || saved.theme === "dark") {
          state.theme = saved.theme;
        }
        if (typeof saved.draft === "string") state.draft = saved.draft;
        if (typeof saved.notes === "string") state.notes = saved.notes;
        if (typeof saved.humanize === "boolean") state.humanize = saved.humanize;
        if (Array.isArray(saved.presets)) state.presets = saved.presets;
        if (saved.lastResponse) state.lastResponse = saved.lastResponse;
      }
    } catch {
      // Ignore storage errors on init
    }
  }

  if (managedPolicy.forceHumanize) {
    state.humanize = true;
    humanizeToggleEl.disabled = true;
  }

  applyTheme(state.theme ?? "system");
  updateFramingUi();
  humanizeToggleEl.checked = state.humanize;
  humanizeToggleEl.setAttribute("aria-checked", String(state.humanize));
  draftInputEl.value = state.draft;
  notesInputEl.value = state.notes;
  setContextOpen(state.notes.trim().length > 0);
  populatePresets();

  if (state.lastResponse) {
    renderResponse(state.lastResponse);
  }
}

function renderDiff(before: string, after: string): void {
  diffOutputEl.innerHTML = "";
  const lines = computeLineDiff(before, after);
  for (const entry of lines) {
    const row = document.createElement("div");
    row.className = `diff-line diff-${entry.type}`;
    const prefix = entry.type === "add" ? "+ " : entry.type === "remove" ? "- " : "  ";
    row.textContent = `${prefix}${entry.line}`;
    diffOutputEl.appendChild(row);
  }
}

function renderEdits(edits: SuggestedEdit[]): void {
  editsListEl.innerHTML = "";
  editsCountEl.textContent = String(edits.length);
  editsBoxEl.open = false;

  if (edits.length === 0) {
    editsBoxEl.hidden = true;
    return;
  }
  editsBoxEl.hidden = false;

  for (const edit of edits) {
    const card = document.createElement("div");
    card.className = "edit-card";

    const head = document.createElement("div");
    head.className = "edit-card-head";

    const title = document.createElement("strong");
    title.textContent = edit.title;

    const targetLabel = document.createElement("span");
    targetLabel.className = "edit-target";
    targetLabel.textContent = edit.target.replace("_", " ");

    head.appendChild(title);
    head.appendChild(targetLabel);

    const rationale = document.createElement("p");
    rationale.className = "edit-rationale";
    rationale.textContent = edit.rationale;

    const after = document.createElement("pre");
    after.className = "edit-after";
    after.textContent = edit.after;

    card.appendChild(head);
    card.appendChild(rationale);
    card.appendChild(after);

    if (edit.target === "draft") {
      const applyBtn = document.createElement("button");
      applyBtn.type = "button";
      applyBtn.className = "btn-subtle";
      applyBtn.textContent = "Apply to draft";
      applyBtn.addEventListener("click", () => {
        draftInputEl.value = edit.after;
        state.draft = edit.after;
        void saveState();
        setStatus("Applied suggested edit to draft.");
      });
      card.appendChild(applyBtn);
    }

    editsListEl.appendChild(card);
  }
}

function renderResponse(res: RewriteResponse): void {
  emptyStateEl.hidden = true;
  resultSectionEl.hidden = false;

  const cleanedOutput = res.rewrittenPrompt.replace(/(?:\r?\n\s*-\s*)+$/g, "").trim();
  rewrittenOutputEl.value = cleanedOutput;
  renderDiff(state.draft, cleanedOutput);
  setViewMode(showingDiff);

  const flags: string[] = [];
  if (res.meta.humanized) flags.push("humanized");
  if (res.meta.cacheHit) flags.push("cached");
  if (
    res.meta.fallbackUsed &&
    res.meta.provider === "local" &&
    res.meta.fallbackReason &&
    res.meta.fallbackReason !== "no_provider_api_key"
  ) {
    flags.push("fallback");
  }
  const routePart = res.meta.autoRouted && res.meta.intent ? `auto · ${res.meta.intent}` : res.meta.target;
  routeReceiptEl.textContent = routePart;
  const badgeParts = [routePart, res.meta.provider, `${res.meta.latencyMs}ms`, ...flags];
  metaBadgeEl.textContent = badgeParts.join(" · ");
  metaBadgeEl.title = [
    `${res.meta.provider} · ${res.meta.model}`,
    `req=${res.meta.requestId}`,
    `latency=${res.meta.latencyMs}ms`,
    res.meta.redactionsApplied ? `redacted=${res.meta.redactionsApplied}` : null,
    res.meta.fallbackReason ? `reason=${res.meta.fallbackReason}` : null
  ]
    .filter(Boolean)
    .join(" | ");

  warningsListEl.innerHTML = "";
  const warnings = res.warnings ?? [];
  if (warnings.length > 0) {
    warningsBoxEl.hidden = false;
    for (const w of warnings) {
      const li = document.createElement("li");
      li.textContent = w.message;
      warningsListEl.appendChild(li);
    }
  } else {
    warningsBoxEl.hidden = true;
  }

  if (res.instructionPatchNote) {
    patchNoteBoxEl.hidden = false;
    patchNoteTextEl.textContent = res.instructionPatchNote;
  } else {
    patchNoteBoxEl.hidden = true;
    patchNoteTextEl.textContent = "";
  }

  questionsListEl.innerHTML = "";
  questionsCountEl.textContent = String(res.clarifyingQuestions.length);
  questionsBoxEl.open = false;

  if (res.clarifyingQuestions.length > 0) {
    questionsBoxEl.hidden = false;
    for (const q of res.clarifyingQuestions) {
      const li = document.createElement("li");
      li.textContent = q;
      questionsListEl.appendChild(li);
    }
  } else {
    questionsBoxEl.hidden = true;
  }

  renderEdits(res.suggestedEdits);
}

async function checkDaemonHealth(): Promise<void> {
  const result = await client.checkHealth();
  lastHealthSummary = { status: result.status, health: result.health, error: result.error };

  if (result.status === "online" && result.health) {
    const mode = result.health.airGapped ? "air-gapped" : result.health.defaultProvider;
    daemonStatusEl.textContent = mode;
    daemonStatusEl.className = "status-pill online";
    daemonStatusEl.title = `online · v${result.health.version} (${result.health.apiVersion})`;
    offlineBannerEl.hidden = true;
  } else if (result.status === "degraded") {
    daemonStatusEl.textContent = "degraded";
    daemonStatusEl.className = "status-pill degraded";
    daemonStatusEl.title = result.error || "One or more provider circuits are open";
    offlineBannerEl.textContent =
      "Daemon degraded: a provider circuit is open. Local fallback remains available.";
    offlineBannerEl.className = "offline-banner";
    offlineBannerEl.hidden = false;
  } else {
    daemonStatusEl.textContent = "offline";
    daemonStatusEl.className = "status-pill offline";
    daemonStatusEl.title = result.error || "Daemon unreachable";
    offlineBannerEl.textContent =
      `Local daemon unreachable at ${client.getBaseUrl()}. Start it with: npm run dev:daemon`;
    offlineBannerEl.className = "offline-banner err";
    offlineBannerEl.hidden = false;
  }
}

function setSettingsStatus(msg: string | null, tone: "info" | "ok" | "err" = "info"): void {
  if (!msg) {
    settingsStatusEl.hidden = true;
    settingsStatusEl.textContent = "";
    settingsStatusEl.className = "settings-status";
    return;
  }
  settingsStatusEl.hidden = false;
  settingsStatusEl.textContent = msg;
  settingsStatusEl.className = tone === "info" ? "settings-status" : `settings-status ${tone}`;
}

function renderSettingsProviderStatus(): void {
  const provider = settingsProviderSelectEl.value as SettingsProviderKey;
  const sessionKey = sessionKeys[provider];
  const info = daemonSettings?.providers[provider];

  if (sessionKey) {
    settingsKeyBadgeEl.textContent = `Session · ••••${sessionKey.slice(-4)}`;
    settingsKeyBadgeEl.title = "Held in memory only; cleared when panel closes";
  } else if (info?.configured) {
    settingsKeyBadgeEl.textContent = `${info.source === "env" ? "env" : "stored"} · ${info.masked ?? "set"}`;
    settingsKeyBadgeEl.title = `Configured via ${info.source}`;
  } else {
    settingsKeyBadgeEl.textContent = "Not set";
    settingsKeyBadgeEl.title = "No key configured";
  }

  settingsModelInputEl.value = sessionModels[provider] ?? info?.model ?? "";
  settingsApiKeyInputEl.value = "";
}

async function openSettings(): Promise<void> {
  mainShellEl.hidden = true;
  settingsPanelEl.hidden = false;
  settingsBtnEl.setAttribute("aria-expanded", "true");
  setSettingsStatus(null);
  try {
    daemonSettings = await client.getSettings();
    settingsPreferredSelectEl.value = daemonSettings.preferredProvider;
    settingsStorageHintEl.textContent = daemonSettings.storagePath;
    renderSettingsProviderStatus();
  } catch (err) {
    setSettingsStatus(
      `Could not load daemon settings: ${err instanceof Error ? err.message : String(err)}`,
      "err"
    );
  }
}

function closeSettings(): void {
  settingsApiKeyInputEl.value = "";
  settingsPanelEl.hidden = true;
  mainShellEl.hidden = false;
  settingsBtnEl.setAttribute("aria-expanded", "false");
}

function activeSessionOverride(): { sessionApiKey?: string; sessionProvider?: ProviderName } | undefined {
  const pref = daemonSettings?.preferredProvider;
  if (pref && pref !== "auto" && pref !== "local" && sessionKeys[pref]) {
    return { sessionProvider: pref, sessionApiKey: sessionKeys[pref] };
  }
  for (const p of ["openai", "gemini", "anthropic"] as const) {
    if (sessionKeys[p]) {
      return { sessionProvider: p, sessionApiKey: sessionKeys[p] };
    }
  }
  return undefined;
}

async function runRewrite(): Promise<void> {
  setError(null);
  const draft = draftInputEl.value.trim();
  if (!draft) {
    setError("Enter a draft prompt first.");
    draftInputEl.focus();
    return;
  }
  if (draft.length > MAX_DRAFT_CHARS) {
    setError(`Draft exceeds ${MAX_DRAFT_CHARS.toLocaleString()} character limit.`);
    return;
  }

  const notes = notesInputEl.value.trim();
  if (notes.length > MAX_NOTES_CHARS) {
    setError(`Context notes exceed ${MAX_NOTES_CHARS.toLocaleString()} character limit.`);
    return;
  }
  const humanize = managedPolicy.forceHumanize ? true : humanizeToggleEl.checked;

  state.draft = draftInputEl.value;
  state.notes = notesInputEl.value;
  state.humanize = humanize;
  await saveState();
  setModePopoverOpen(false);

  rewriteBtnEl.disabled = true;
  rewriteBtnLabelEl.textContent = "Scoping…";

  try {
    const data = await client.rewrite(
      {
        target: effectiveTarget(),
        framing: state.framing,
        draft,
        humanize,
        ...(notes ? { context: { notes } } : {})
      },
      activeSessionOverride()
    );

    state.lastResponse = data;
    await saveState();
    renderResponse(data);
    if (data.meta.cacheHit) {
      setStatus("Returned from local cache.");
    }
    void checkDaemonHealth();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    setError(`Rewrite failed: ${detail}`);
  } finally {
    rewriteBtnEl.disabled = false;
    rewriteBtnLabelEl.textContent = "Improve";
  }
}

async function copyOutput(): Promise<void> {
  const text = rewrittenOutputEl.value;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (copyTimer) window.clearTimeout(copyTimer);
    copyBtnEl.classList.add("copied");
    copyBtnLabelEl.textContent = "Copied";
    copyIconEl.innerHTML = CHECK_SVG_PATH;
    copyTimer = window.setTimeout(() => {
      copyBtnEl.classList.remove("copied");
      copyBtnLabelEl.textContent = "Copy prompt";
      copyIconEl.innerHTML = COPY_SVG_PATH;
    }, 1600);
  } catch {
    setError("Clipboard write failed. Select the text and copy manually.");
  }
}

humanizeToggleEl.addEventListener("change", () => {
  state.humanize = humanizeToggleEl.checked;
  humanizeToggleEl.setAttribute("aria-checked", String(state.humanize));
  updateFramingUi();
  void saveState();
});

modePillBtnEl.addEventListener("click", (event) => {
  event.stopPropagation();
  setModePopoverOpen(modePopoverEl.hidden);
});

document.addEventListener("click", (event) => {
  if (modePopoverEl.hidden) return;
  const target = event.target as Node | null;
  if (target && !modePopoverEl.contains(target) && !modePillBtnEl.contains(target)) {
    setModePopoverOpen(false);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !modePopoverEl.hidden) {
    setModePopoverOpen(false);
    modePillBtnEl.focus();
  }
});

optionsBtnEl.addEventListener("click", () => {
  setContextOpen(optionsDrawerEl.hidden);
});

draftInputEl.addEventListener("input", () => {
  state.draft = draftInputEl.value;
  void saveState();
});

notesInputEl.addEventListener("input", () => {
  state.notes = notesInputEl.value;
  void saveState();
});

presetSelectEl.addEventListener("change", () => {
  const found = state.presets.find((p) => p.id === presetSelectEl.value);
  if (!found) return;
  if (found.framing === "auto" || found.framing === "web" || found.framing === "ai") {
    state.framing = found.framing;
  }
  state.humanize = managedPolicy.forceHumanize ? true : found.humanize;
  state.notes = found.notes ?? "";
  applyTheme(state.theme ?? "system");
  updateFramingUi();
  humanizeToggleEl.checked = state.humanize;
  humanizeToggleEl.setAttribute("aria-checked", String(state.humanize));
  notesInputEl.value = state.notes;
  void saveState();
  setStatus(`Loaded preset "${found.name}".`);
});

savePresetBtnEl.addEventListener("click", () => {
  const name = window.prompt("Preset name:");
  if (!name?.trim()) return;
  const preset: WorkspacePreset = {
    id: `p_${Date.now().toString(36)}`,
    name: name.trim().slice(0, 60),
    target: effectiveTarget(),
    framing: state.framing,
    humanize: humanizeToggleEl.checked,
    notes: notesInputEl.value.trim() || undefined
  };
  state.presets = [...state.presets.filter((p) => p.name !== preset.name), preset].slice(0, 20);
  populatePresets();
  void saveState();
  setStatus(`Saved preset "${preset.name}".`);
});

viewPromptBtnEl.addEventListener("click", () => setViewMode(false));
viewDiffBtnEl.addEventListener("click", () => setViewMode(true));

diagBtnEl.addEventListener("click", async () => {
  const payload = client.buildRedactedDiagnostics({
    surface: "chrome-ext",
    framing: state.framing,
    humanize: state.humanize,
    presetCount: state.presets.length,
    health: lastHealthSummary,
    lastMeta: state.lastResponse?.meta ?? null
  });
  try {
    await navigator.clipboard.writeText(payload);
    setStatus("Copied redacted diagnostics.");
  } catch {
    setError("Could not copy diagnostics to clipboard.");
  }
});

draftInputEl.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    void runRewrite();
  }
});

rewriteBtnEl.addEventListener("click", () => {
  void runRewrite();
});

clearBtnEl.addEventListener("click", () => {
  state.draft = "";
  state.notes = "";
  state.lastResponse = undefined;
  draftInputEl.value = "";
  notesInputEl.value = "";
  setContextOpen(false);
  setModePopoverOpen(false);
  setViewMode(false);
  emptyStateEl.hidden = false;
  resultSectionEl.hidden = true;
  updateFramingUi();
  setError(null);
  void saveState();
});

copyBtnEl.addEventListener("click", () => {
  void copyOutput();
});

settingsBtnEl.addEventListener("click", () => {
  if (settingsPanelEl.hidden) {
    void openSettings();
  } else {
    closeSettings();
  }
});

settingsBackBtnEl.addEventListener("click", () => closeSettings());

settingsProviderSelectEl.addEventListener("change", () => {
  setSettingsStatus(null);
  renderSettingsProviderStatus();
});

settingsSaveBtnEl.addEventListener("click", async () => {
  const provider = settingsProviderSelectEl.value as SettingsProviderKey;
  const preferredProvider = settingsPreferredSelectEl.value as "auto" | ProviderName;
  const model = settingsModelInputEl.value.trim();
  const apiKey = settingsApiKeyInputEl.value.trim();
  const sessionOnly = settingsSessionOnlyEl.checked;

  setSettingsStatus(null);
  settingsSaveBtnEl.disabled = true;

  try {
    if (sessionOnly) {
      if (apiKey) sessionKeys[provider] = apiKey;
      if (model) sessionModels[provider] = model;
      settingsApiKeyInputEl.value = "";
      renderSettingsProviderStatus();
      setSettingsStatus("Kept in memory for this session only (not written to disk).", "ok");
      return;
    }

    daemonSettings = await client.updateSettings({
      preferredProvider,
      provider,
      ...(apiKey ? { apiKey } : {}),
      model
    });
    if (apiKey) delete sessionKeys[provider];
    if (model) delete sessionModels[provider];
    settingsApiKeyInputEl.value = "";
    renderSettingsProviderStatus();
    setSettingsStatus("Settings saved on local daemon.", "ok");
    void checkDaemonHealth();
  } catch (err) {
    setSettingsStatus(`Save failed: ${err instanceof Error ? err.message : String(err)}`, "err");
  } finally {
    settingsSaveBtnEl.disabled = false;
  }
});

settingsTestBtnEl.addEventListener("click", async () => {
  const provider = settingsProviderSelectEl.value as SettingsProviderKey;
  const apiKey = settingsApiKeyInputEl.value.trim() || sessionKeys[provider];
  const model = settingsModelInputEl.value.trim() || sessionModels[provider];

  setSettingsStatus("Testing connection…");
  settingsTestBtnEl.disabled = true;
  try {
    const result = await client.testConnection({
      provider,
      ...(apiKey ? { apiKey } : {}),
      ...(model ? { model } : {})
    });
    setSettingsStatus(result.message, result.ok ? "ok" : "err");
  } catch (err) {
    setSettingsStatus(`Test failed: ${err instanceof Error ? err.message : String(err)}`, "err");
  } finally {
    settingsTestBtnEl.disabled = false;
  }
});

settingsClearKeyBtnEl.addEventListener("click", async () => {
  const provider = settingsProviderSelectEl.value as SettingsProviderKey;
  delete sessionKeys[provider];
  delete sessionModels[provider];
  settingsApiKeyInputEl.value = "";
  setSettingsStatus(null);
  settingsClearKeyBtnEl.disabled = true;
  try {
    daemonSettings = await client.updateSettings({ provider, clearKey: true });
    renderSettingsProviderStatus();
    setSettingsStatus(`Cleared stored key for ${provider}.`, "ok");
    void checkDaemonHealth();
  } catch (err) {
    setSettingsStatus(`Clear failed: ${err instanceof Error ? err.message : String(err)}`, "err");
  } finally {
    settingsClearKeyBtnEl.disabled = false;
  }
});

themeBtnEl.addEventListener("click", () => {
  const current = state.theme ?? "system";
  const next: ThemeMode = current === "system" ? "light" : current === "light" ? "dark" : "system";
  applyTheme(next);
  void saveState();
});

if (hasChromeStorage()) {
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes[STORAGE_KEY]) return;
    const next = changes[STORAGE_KEY].newValue as Partial<PersistedState> | undefined;
    if (
      next?.theme &&
      (next.theme === "system" || next.theme === "light" || next.theme === "dark") &&
      next.theme !== state.theme
    ) {
      applyTheme(next.theme);
    }
  });
}

void loadState().then(() => checkDaemonHealth());
