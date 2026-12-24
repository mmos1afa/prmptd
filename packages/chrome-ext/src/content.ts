import {
  MAX_DRAFT_CHARS,
  applySelectionReplacement,
  clampPillPosition,
  computeLineDiff,
  revertSnapshot,
  type FramingMode,
  type RewriteResponse,
  type TextSnapshot
} from "@prmptd/shared";

const STORAGE_KEY = "prmptd_sidepanel_state_v1";
const HOST_ATTR = "data-prmptd-host";
const TOAST_ATTR = "data-prmptd-toast";
const WARN_ATTR = "data-prmptd-warn";
const DIFF_ATTR = "data-prmptd-diff";
const VIEWPORT_MARGIN = 10;
const POPOVER_GAP = 7;

const COMPOSER_SELECTORS = [
  "#prompt-textarea",
  'rich-textarea .ql-editor[contenteditable="true"]',
  'rich-textarea [contenteditable="true"]',
  'div.ql-editor[contenteditable="true"]',
  'div.ProseMirror[contenteditable="true"]',
  '[role="textbox"][contenteditable="true"]',
  '[contenteditable="true"][data-placeholder]',
  'textarea[placeholder]'
];

const ANCHOR_CONTAINER_SELECTORS = [
  "input-area-v2",
  ".input-area-container",
  "rich-textarea",
  '[data-testid="composer"]',
  "fieldset",
  "form"
];

type ThemeMode = "system" | "light" | "dark";

const THEME_TOKENS = `
  :host {
    --ease: cubic-bezier(0.23, 1, 0.32, 1);
    --bg: rgba(17, 17, 20, 0.96);
    --bg-solid: #111114;
    --bg-head: #151519;
    --bg-inset: #0b0b0e;
    --bg-hover: rgba(255, 255, 255, 0.09);
    --line: rgba(255, 255, 255, 0.11);
    --line-strong: rgba(255, 255, 255, 0.18);
    --hi: rgba(255, 255, 255, 0.06);
    --ink: #f4f4f5;
    --ink-2: #d4d4d8;
    --ink-muted: #a1a1aa;
    --ink-faint: #71717a;
    --cta-bg: #f4f4f5;
    --cta-hover: #e4e4e7;
    --cta-ink: #09090b;
    --ok: #34d399;
    --err: #fb7185;
    --warn-bg: rgba(24, 19, 12, 0.96);
    --warn-line: rgba(245, 158, 11, 0.34);
    --warn-title: #fcd34d;
    --warn-ink: #fde68a;
    --warn-soft: rgba(245, 158, 11, 0.14);
    --warn-hover: rgba(245, 158, 11, 0.24);
    --add-bg: rgba(16, 185, 129, 0.13);
    --add-ink: rgba(52, 211, 153, 0.85);
    --rem-bg: rgba(244, 63, 94, 0.13);
    --rem-ink: rgba(251, 113, 133, 0.85);
    --pad-bg: rgba(255, 255, 255, 0.025);
    --track: rgba(255, 255, 255, 0.2);
    --ring: rgba(244, 244, 245, 0.55);
    --backdrop: rgba(0, 0, 0, 0.56);
    --sh-pill: 0 8px 24px rgba(0, 0, 0, 0.38), 0 2px 6px rgba(0, 0, 0, 0.24), inset 0 1px 0 var(--hi);
    --sh-pop: 0 18px 42px rgba(0, 0, 0, 0.54), 0 4px 12px rgba(0, 0, 0, 0.32), inset 0 1px 0 var(--hi);
  }
  :host([data-theme="light"]) {
    --bg: rgba(255, 255, 255, 0.97);
    --bg-solid: #ffffff;
    --bg-head: #f5f5f7;
    --bg-inset: #efeff2;
    --bg-hover: rgba(9, 9, 11, 0.065);
    --line: rgba(9, 9, 11, 0.1);
    --line-strong: rgba(9, 9, 11, 0.18);
    --hi: rgba(255, 255, 255, 0.9);
    --ink: #09090b;
    --ink-2: #27272a;
    --ink-muted: #52525b;
    --ink-faint: #71717a;
    --cta-bg: #09090b;
    --cta-hover: #27272a;
    --cta-ink: #ffffff;
    --ok: #059669;
    --err: #e11d48;
    --warn-bg: rgba(255, 251, 235, 0.98);
    --warn-line: rgba(217, 119, 6, 0.34);
    --warn-title: #b45309;
    --warn-ink: #92400e;
    --warn-soft: rgba(217, 119, 6, 0.11);
    --warn-hover: rgba(217, 119, 6, 0.19);
    --add-bg: rgba(16, 185, 129, 0.13);
    --add-ink: #047857;
    --rem-bg: rgba(244, 63, 94, 0.11);
    --rem-ink: #be123c;
    --pad-bg: rgba(9, 9, 11, 0.025);
    --track: rgba(9, 9, 11, 0.18);
    --ring: rgba(9, 9, 11, 0.32);
    --backdrop: rgba(9, 9, 11, 0.34);
    --sh-pill: 0 8px 24px rgba(9, 9, 11, 0.12), 0 2px 6px rgba(9, 9, 11, 0.07);
    --sh-pop: 0 18px 42px rgba(9, 9, 11, 0.16), 0 4px 12px rgba(9, 9, 11, 0.08);
  }
  @media (prefers-color-scheme: light) {
    :host(:not([data-theme="dark"])) {
      --bg: rgba(255, 255, 255, 0.97);
      --bg-solid: #ffffff;
      --bg-head: #f5f5f7;
      --bg-inset: #efeff2;
      --bg-hover: rgba(9, 9, 11, 0.065);
      --line: rgba(9, 9, 11, 0.1);
      --line-strong: rgba(9, 9, 11, 0.18);
      --hi: rgba(255, 255, 255, 0.9);
      --ink: #09090b;
      --ink-2: #27272a;
      --ink-muted: #52525b;
      --ink-faint: #71717a;
      --cta-bg: #09090b;
      --cta-hover: #27272a;
      --cta-ink: #ffffff;
      --ok: #059669;
      --err: #e11d48;
      --warn-bg: rgba(255, 251, 235, 0.98);
      --warn-line: rgba(217, 119, 6, 0.34);
      --warn-title: #b45309;
      --warn-ink: #92400e;
      --warn-soft: rgba(217, 119, 6, 0.11);
      --warn-hover: rgba(217, 119, 6, 0.19);
      --add-bg: rgba(16, 185, 129, 0.13);
      --add-ink: #047857;
      --rem-bg: rgba(244, 63, 94, 0.11);
      --rem-ink: #be123c;
      --pad-bg: rgba(9, 9, 11, 0.025);
      --track: rgba(9, 9, 11, 0.18);
      --ring: rgba(9, 9, 11, 0.32);
      --backdrop: rgba(9, 9, 11, 0.34);
      --sh-pill: 0 8px 24px rgba(9, 9, 11, 0.12), 0 2px 6px rgba(9, 9, 11, 0.07);
      --sh-pop: 0 18px 42px rgba(9, 9, 11, 0.16), 0 4px 12px rgba(9, 9, 11, 0.08);
    }
  }
`;

const PILL_STYLES = THEME_TOKENS + `
  :host {
    all: initial;
    position: fixed;
    z-index: 2147483647;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    color: var(--ink);
    pointer-events: none;
    -webkit-font-smoothing: antialiased;
  }

  * { box-sizing: border-box; }

  .anchor {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 3px;
    border-radius: 999px;
    border: 1px solid var(--line-strong);
    background: var(--bg);
    backdrop-filter: blur(10px);
    box-shadow: var(--sh-pill);
    pointer-events: auto;
    user-select: none;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 11px;
    font-weight: 550;
    cursor: pointer;
    white-space: nowrap;
    transition: background 140ms var(--ease), color 140ms var(--ease), transform 110ms var(--ease);
  }

  .btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--ink); }
  .btn:active:not(:disabled) { transform: scale(0.96); }
  .btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  .btn:disabled { opacity: 0.52; cursor: not-allowed; }
  .btn[hidden] { display: none; }

  .btn-primary {
    background: var(--cta-bg);
    color: var(--cta-ink);
    font-weight: 600;
    padding: 0 11px;
  }
  .btn-primary:hover:not(:disabled) { background: var(--cta-hover); color: var(--cta-ink); }

  .btn-warn-badge {
    color: var(--warn-title);
    background: var(--warn-soft);
    border: 1px solid var(--warn-line);
    padding: 0 7px;
    font-weight: 600;
  }
  .btn-warn-badge:hover:not(:disabled) { background: var(--warn-hover); color: var(--warn-ink); }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ok);
    flex-shrink: 0;
  }
  .dot[hidden] { display: none; }

  .caret { opacity: 0.65; transition: transform 150ms var(--ease); }
  .btn[aria-expanded="true"] .caret { transform: rotate(180deg); }

  .popover {
    position: absolute;
    right: 0;
    bottom: calc(100% + 8px);
    min-width: 224px;
    max-width: min(272px, calc(100vw - 20px));
    max-height: calc(100vh - 24px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 9px;
    border-radius: 12px;
    border: 1px solid var(--line-strong);
    background: var(--bg);
    backdrop-filter: blur(12px);
    box-shadow: var(--sh-pop);
    display: flex;
    flex-direction: column;
    gap: 8px;
    pointer-events: auto;
    transform-origin: bottom right;
    animation: popIn 150ms var(--ease);
  }

  .popover.dir-down {
    bottom: auto;
    top: calc(100% + 8px);
    transform-origin: top right;
  }

  .popover[hidden] { display: none; }

  @keyframes popIn {
    from { opacity: 0; transform: translateY(4px) scale(0.96); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }

  .modes {
    display: flex;
    gap: 2px;
    padding: 2px;
    border-radius: 8px;
    background: var(--bg-inset);
    border: 1px solid var(--line);
  }

  .seg {
    flex: 1;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-muted);
    font: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    transition: background 140ms var(--ease), color 140ms var(--ease), transform 110ms var(--ease);
  }
  .seg:hover:not([aria-checked="true"]) { color: var(--ink); }
  .seg:active { transform: scale(0.96); }
  .seg[aria-checked="true"] { background: var(--cta-bg); color: var(--cta-ink); font-weight: 600; }
  .seg:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--ink-2);
    cursor: pointer;
    user-select: none;
  }

  .sr-only {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
    margin: 0;
    pointer-events: none;
  }

  .switch-track {
    position: relative;
    width: 32px;
    height: 18px;
    border-radius: 999px;
    background: var(--track);
    transition: background 190ms var(--ease);
    flex-shrink: 0;
  }

  .switch-thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #ffffff;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.32);
    transition: transform 190ms var(--ease);
  }

  .row:has(input:checked) .switch-track { background: #34d399; }
  .row:has(input:checked) .switch-thumb { transform: translateX(14px); }
  .row:has(input:focus-visible) .switch-track { outline: 2px solid var(--ring); outline-offset: 2px; }
  .row:has(input:disabled) { opacity: 0.55; cursor: not-allowed; }

  .divider { height: 1px; background: var(--line); }

  .panel-btn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    height: 29px;
    padding: 0 9px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 11px;
    font-weight: 550;
    cursor: pointer;
    transition: background 140ms var(--ease), border-color 140ms var(--ease), color 140ms var(--ease), transform 110ms var(--ease);
  }
  .panel-btn:hover { background: var(--bg-hover); border-color: var(--line-strong); color: var(--ink); }
  .panel-btn:active { transform: scale(0.98); }
  .panel-btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }

  .panel-status { font-size: 10px; font-weight: 600; color: var(--ink-faint); white-space: nowrap; }
  .panel-status.ready { color: var(--ok); }
  .panel-status.offline { color: var(--err); }

  .status {
    font-size: 10.5px;
    font-weight: 500;
    color: var(--ink-muted);
    padding: 3px 8px 0;
    text-align: right;
    pointer-events: none;
  }
  .status.ok { color: var(--ok); }
  .status.err { color: var(--err); }
  .status[hidden] { display: none; }

  @media (prefers-reduced-motion: reduce) {
    .popover { animation: none; }
    * { transition: none !important; }
  }
`;

const TOAST_STYLES = THEME_TOKENS + `
  :host {
    all: initial;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    color: var(--ink);
    pointer-events: none;
  }
  * { box-sizing: border-box; }
  .toast {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 6px 6px 11px;
    border-radius: 999px;
    border: 1px solid var(--line-strong);
    background: var(--bg);
    backdrop-filter: blur(10px);
    box-shadow: var(--sh-pop);
    pointer-events: auto;
    user-select: none;
    animation: toastIn 160ms var(--ease);
  }
  @keyframes toastIn {
    from { opacity: 0; transform: translateY(6px) scale(0.96); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .toast-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); flex-shrink: 0; }
  .toast-msg { font-size: 11.5px; font-weight: 550; color: var(--ink-2); white-space: nowrap; }
  .toast-action {
    height: 24px;
    padding: 0 10px;
    border: 1px solid var(--warn-line);
    border-radius: 999px;
    background: var(--warn-soft);
    color: var(--warn-title);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background 140ms var(--ease), transform 110ms var(--ease);
  }
  .toast-action:hover { background: var(--warn-hover); }
  .toast-action:active { transform: scale(0.96); }
  .toast-action:focus-visible { outline: 2px solid var(--warn-line); outline-offset: 1px; }
  .toast-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--ink-muted);
    font: inherit;
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
    transition: background 140ms var(--ease), color 140ms var(--ease), transform 110ms var(--ease);
  }
  .toast-close:hover { background: var(--bg-hover); color: var(--ink); }
  .toast-close:active { transform: scale(0.92); }
  .toast-close:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  @media (prefers-reduced-motion: reduce) {
    .toast { animation: none; }
    * { transition: none !important; }
  }
`;

const WARN_STYLES = THEME_TOKENS + `
  :host {
    all: initial;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    color: var(--warn-ink);
    pointer-events: none;
  }
  * { box-sizing: border-box; }
  .warn-card {
    width: min(344px, calc(100vw - 32px));
    border-radius: 12px;
    border: 1px solid var(--warn-line);
    background: var(--warn-bg);
    backdrop-filter: blur(10px);
    box-shadow: var(--sh-pop);
    padding: 11px 13px;
    pointer-events: auto;
    animation: warnIn 160ms var(--ease);
  }
  @keyframes warnIn {
    from { opacity: 0; transform: translateY(6px) scale(0.97); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .warn-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 5px; }
  .warn-title { font-size: 11.5px; font-weight: 600; letter-spacing: 0.01em; color: var(--warn-title); }
  .warn-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--warn-title);
    font: inherit;
    font-size: 15px;
    line-height: 1;
    cursor: pointer;
    transition: background 140ms var(--ease), transform 110ms var(--ease);
  }
  .warn-close:hover { background: var(--warn-soft); }
  .warn-close:active { transform: scale(0.92); }
  .warn-close:focus-visible { outline: 2px solid var(--warn-line); outline-offset: 1px; }
  .warn-list { margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 4px; font-size: 11.5px; line-height: 1.45; color: var(--warn-ink); }
  @media (prefers-reduced-motion: reduce) {
    .warn-card { animation: none; }
    * { transition: none !important; }
  }
`;

const DIFF_STYLES = THEME_TOKENS + `
  :host {
    all: initial;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    font-size: 12.5px;
    color: var(--ink);
  }
  * { box-sizing: border-box; }
  .backdrop {
    position: fixed;
    inset: 0;
    background: var(--backdrop);
    backdrop-filter: blur(6px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    pointer-events: auto;
    animation: fadeIn 140ms ease;
  }
  @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
  .panel {
    width: min(880px, calc(100vw - 32px));
    max-height: min(76vh, 600px);
    display: flex;
    flex-direction: column;
    border-radius: 14px;
    border: 1px solid var(--line-strong);
    background: var(--bg-solid);
    box-shadow: var(--sh-pop);
    overflow: hidden;
    animation: panelIn 170ms var(--ease);
  }
  @keyframes panelIn {
    from { opacity: 0; transform: translateY(6px) scale(0.975); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .head {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 14px;
    background: var(--bg-head);
    border-bottom: 1px solid var(--line);
  }
  .head-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }
  .title { font-size: 12.5px; font-weight: 600; color: var(--ink); }
  .stat { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; font-variant-numeric: tabular-nums; }
  .stat-rem { color: var(--rem-ink); }
  .stat-add { color: var(--add-ink); }
  .meta { font-size: 11px; color: var(--ink-faint); white-space: nowrap; }
  .head-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .copy-btn {
    height: 27px;
    padding: 0 11px;
    border-radius: 7px;
    border: 0;
    background: var(--cta-bg);
    color: var(--cta-ink);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background 140ms var(--ease), transform 110ms var(--ease);
  }
  .copy-btn:hover { background: var(--cta-hover); }
  .copy-btn:active { transform: scale(0.96); }
  .copy-btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  .close-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 27px;
    height: 27px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: transparent;
    color: var(--ink-muted);
    font: inherit;
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    transition: background 140ms var(--ease), color 140ms var(--ease), transform 110ms var(--ease);
  }
  .close-btn:hover { background: var(--bg-hover); color: var(--ink); }
  .close-btn:active { transform: scale(0.94); }
  .close-btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  .col-head {
    flex-shrink: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    background: var(--bg-inset);
    border-bottom: 1px solid var(--line);
  }
  .col-title { padding: 6px 12px; font-size: 11px; font-weight: 600; color: var(--ink-muted); }
  .col-title + .col-title { border-left: 1px solid var(--line); }
  .rows {
    flex: 1;
    overflow: auto;
    overscroll-behavior: contain;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    line-height: 1.55;
  }
  .row { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid var(--line); }
  .row:last-child { border-bottom: 0; }
  .cell { display: grid; grid-template-columns: 38px 1fr; min-width: 0; }
  .cell + .cell { border-left: 1px solid var(--line); }
  .num { padding: 2px 8px 2px 6px; text-align: right; font-size: 10.5px; color: var(--ink-faint); user-select: none; font-variant-numeric: tabular-nums; }
  .text { padding: 2px 12px 2px 4px; white-space: pre-wrap; word-break: break-word; color: var(--ink); }
  .cell-remove { background: var(--rem-bg); }
  .cell-remove .num { color: var(--rem-ink); }
  .cell-add { background: var(--add-bg); }
  .cell-add .num { color: var(--add-ink); }
  .cell-pad { background: var(--pad-bg); }
  @media (max-width: 700px) {
    .col-head, .row { grid-template-columns: 1fr; }
    .col-title + .col-title, .cell + .cell { border-left: 0; border-top: 1px solid var(--line); }
  }
  @media (prefers-reduced-motion: reduce) {
    .backdrop, .panel { animation: none; }
    * { transition: none !important; }
  }
`;

function framingLabel(mode: FramingMode): string {
  if (mode === "web") return "Chat";
  if (mode === "ai") return "Adv";
  return "Auto";
}

// Build Shadow DOM purely via createElement/createElementNS so Trusted Types CSP
// (enforced by gemini.google.com) never blocks script initialization.
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

let framing: FramingMode = "auto";
let theme: ThemeMode = "system";
let humanize = false;
let forceHumanize = false;
let activeComposer: HTMLElement | null = null;
let observedTargets: HTMLElement[] = [];
let resizeObserver: ResizeObserver | null = null;
let rafId = 0;
let statusTimer = 0;
let toastTimer = 0;
let busy = false;
let lastUndo: { target: HTMLElement; snapshot: TextSnapshot } | null = null;
let lastWarnings: string[] = [];
let lastDiffPair: { before: string; after: string; meta: string } | null = null;
let warnVisible = false;
let diffVisible = false;
let diffCopyTimer = 0;

const host = document.createElement("div");
host.setAttribute(HOST_ATTR, "1");
host.style.cssText =
  "position:fixed!important;z-index:2147483647!important;display:none!important;pointer-events:none!important;width:auto!important;height:auto!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;";
const shadow = host.attachShadow({ mode: "open" });

const styleEl = el("style");
styleEl.textContent = PILL_STYLES;
shadow.appendChild(styleEl);

const wrapper = el("div");
const anchorEl = el("div", { class: "anchor" });

const popoverEl = el("div", {
  id: "popover",
  class: "popover",
  role: "dialog",
  "aria-label": "prmptd options",
  hidden: ""
});

const modesEl = el("div", { class: "modes", role: "radiogroup", "aria-label": "Framing mode" });
const segButtons: HTMLButtonElement[] = (
  [
    ["auto", "Auto", "true"],
    ["web", "Chat", "false"],
    ["ai", "Adv", "false"]
  ] as const
).map(([id, label, checked]) => {
  const btn = el(
    "button",
    { class: "seg", type: "button", role: "radio", "data-framing": id, "aria-checked": checked },
    label
  );
  modesEl.appendChild(btn);
  return btn;
});

const humanizeRow = el("label", { class: "row" });
const humanizeEl = el("input", { id: "humanize", class: "sr-only", type: "checkbox" });
const switchTrackEl = el("span", { class: "switch-track", "aria-hidden": "true" });
switchTrackEl.appendChild(el("span", { class: "switch-thumb" }));
humanizeRow.append(el("span", {}, "Humanize"), humanizeEl, switchTrackEl);

const themeModesEl = el("div", { class: "modes", role: "radiogroup", "aria-label": "Theme" });
const themeSegButtons: HTMLButtonElement[] = (
  [
    ["system", "Auto", "true"],
    ["light", "Light", "false"],
    ["dark", "Dark", "false"]
  ] as const
).map(([id, label, checked]) => {
  const btn = el(
    "button",
    { class: "seg", type: "button", role: "radio", "data-theme-mode": id, "aria-checked": checked },
    label
  );
  themeModesEl.appendChild(btn);
  return btn;
});

const openPanelEl = el("button", { id: "openPanel", class: "panel-btn", type: "button" });
const openPanelTitleEl = el("span", {}, "Side panel");
const panelStatusEl = el("span", { id: "panelStatus", class: "panel-status" }, "…");
openPanelEl.append(openPanelTitleEl, panelStatusEl);

popoverEl.append(
  modesEl,
  el("div", { class: "divider" }),
  humanizeRow,
  themeModesEl,
  el("div", { class: "divider" }),
  openPanelEl
);

const modeBtnEl = el("button", {
  id: "modeBtn",
  class: "btn",
  type: "button",
  "aria-haspopup": "dialog",
  "aria-expanded": "false"
});
const dotEl = el("span", { id: "dot", class: "dot", hidden: "" });
const modeLabelEl = el("span", { id: "modeLabel" }, "Auto");
const caretSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
caretSvg.setAttribute("class", "caret");
caretSvg.setAttribute("width", "10");
caretSvg.setAttribute("height", "10");
caretSvg.setAttribute("viewBox", "0 0 16 16");
caretSvg.setAttribute("fill", "none");
caretSvg.setAttribute("aria-hidden", "true");
const caretPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
caretPath.setAttribute("d", "M4.5 6.25L8 9.75L11.5 6.25");
caretPath.setAttribute("stroke", "currentColor");
caretPath.setAttribute("stroke-width", "1.6");
caretPath.setAttribute("stroke-linecap", "round");
caretPath.setAttribute("stroke-linejoin", "round");
caretSvg.appendChild(caretPath);
modeBtnEl.append(dotEl, modeLabelEl, caretSvg);

const warnBtnEl = el("button", { id: "warnBtn", class: "btn btn-warn-badge", type: "button", hidden: "" }, "⚠ 1");
const diffBtnEl = el("button", { id: "diffBtn", class: "btn", type: "button", hidden: "" }, "Diff");
const undoBtnEl = el("button", { id: "undoBtn", class: "btn", type: "button", hidden: "" }, "Undo");
const improveBtnEl = el(
  "button",
  {
    id: "improveBtn",
    class: "btn btn-primary",
    type: "button",
    title: "Rewrite selection or draft via local prmptd daemon (Ctrl+Shift+P)"
  },
  "Improve"
);

anchorEl.append(popoverEl, modeBtnEl, warnBtnEl, diffBtnEl, undoBtnEl, improveBtnEl);

const statusEl = el("div", {
  id: "status",
  class: "status",
  role: "status",
  "aria-live": "polite",
  hidden: ""
});

wrapper.append(anchorEl, statusEl);
shadow.appendChild(wrapper);

// External lightweight toast host for no-op ("Looks solid") feedback so the
// composer pill stays compact and focused on the current action.
const toastHost = document.createElement("div");
toastHost.setAttribute(TOAST_ATTR, "1");
toastHost.style.cssText =
  "position:fixed!important;right:16px!important;bottom:16px!important;z-index:2147483647!important;display:none!important;pointer-events:none!important;width:auto!important;height:auto!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;";
const toastShadow = toastHost.attachShadow({ mode: "open" });
const toastStyleEl = el("style");
toastStyleEl.textContent = TOAST_STYLES;
const toastBoxEl = el("div", { class: "toast", role: "status", "aria-live": "polite" });
const toastDotEl = el("span", { class: "toast-dot", "aria-hidden": "true" });
const toastMsgEl = el("span", { class: "toast-msg" }, "Looks solid");
const toastPushBtnEl = el("button", { class: "toast-action", type: "button" }, "Push harder");
const toastCloseBtnEl = el(
  "button",
  { class: "toast-close", type: "button", "aria-label": "Dismiss" },
  "×"
);
toastBoxEl.append(toastDotEl, toastMsgEl, toastPushBtnEl, toastCloseBtnEl);
toastShadow.append(toastStyleEl, toastBoxEl);

let toastVisible = false;

function hideNoOpToast(): void {
  if (toastTimer) {
    window.clearTimeout(toastTimer);
    toastTimer = 0;
  }
  toastVisible = false;
  toastHost.style.setProperty("display", "none", "important");
}

function showNoOpToast(): void {
  if (toastTimer) window.clearTimeout(toastTimer);
  toastVisible = true;
  toastHost.style.setProperty("display", "block", "important");
  toastTimer = window.setTimeout(hideNoOpToast, 6000);
}

// Standalone dismissible Warnings card outside the pill & popover so
// contradictions are visible immediately without burying them in a menu.
const warnHost = document.createElement("div");
warnHost.setAttribute(WARN_ATTR, "1");
warnHost.style.cssText =
  "position:fixed!important;right:16px!important;bottom:16px!important;z-index:2147483647!important;display:none!important;pointer-events:none!important;width:auto!important;height:auto!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;";
const warnShadow = warnHost.attachShadow({ mode: "open" });
const warnStyleEl = el("style");
warnStyleEl.textContent = WARN_STYLES;
const warnCardEl = el("div", { class: "warn-card", role: "alert", "aria-live": "polite" });
const warnHeadEl = el("div", { class: "warn-head" });
const warnTitleEl = el("span", { class: "warn-title" }, "Warnings");
const warnCloseBtnEl = el("button", { class: "warn-close", type: "button", "aria-label": "Dismiss warnings" }, "×");
warnHeadEl.append(warnTitleEl, warnCloseBtnEl);
const warnListEl = el("ul", { class: "warn-list" });
warnCardEl.append(warnHeadEl, warnListEl);
warnShadow.append(warnStyleEl, warnCardEl);

function hideWarningsCard(): void {
  warnVisible = false;
  warnHost.style.setProperty("display", "none", "important");
}

function showWarningsCard(): void {
  if (lastWarnings.length === 0) return;
  hideNoOpToast();
  warnVisible = true;
  warnHost.style.setProperty("display", "block", "important");
}

// In-page expandable side-by-side Diff overlay (retracts cleanly with × or Escape).
const diffHost = document.createElement("div");
diffHost.setAttribute(DIFF_ATTR, "1");
diffHost.style.cssText =
  "position:fixed!important;inset:0!important;z-index:2147483647!important;display:none!important;pointer-events:none!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;";
const diffShadow = diffHost.attachShadow({ mode: "open" });
const diffStyleEl = el("style");
diffStyleEl.textContent = DIFF_STYLES;
const diffBackdropEl = el("div", { class: "backdrop" });
const diffPanelEl = el("div", { class: "panel", role: "dialog", "aria-modal": "true", "aria-label": "Side-by-side diff" });
const diffHeadEl = el("div", { class: "head" });
const diffHeadLeftEl = el("div", { class: "head-left" });
const diffTitleEl = el("span", { class: "title" }, "Diff");
const diffRemStatEl = el("span", { class: "stat stat-rem" });
const diffAddStatEl = el("span", { class: "stat stat-add" });
const diffMetaEl = el("span", { class: "meta" });
diffHeadLeftEl.append(diffTitleEl, diffRemStatEl, diffAddStatEl, diffMetaEl);
const diffHeadRightEl = el("div", { class: "head-right" });
const diffCopyBtnEl = el("button", { class: "copy-btn", type: "button" }, "Copy");
const diffCloseBtnEl = el("button", { class: "close-btn", type: "button", "aria-label": "Close diff" }, "×");
diffHeadRightEl.append(diffCopyBtnEl, diffCloseBtnEl);
diffHeadEl.append(diffHeadLeftEl, diffHeadRightEl);
const diffColHeadEl = el("div", { class: "col-head" });
diffColHeadEl.append(el("div", { class: "col-title" }, "Original"), el("div", { class: "col-title" }, "Rewritten"));
const diffRowsEl = el("div", { class: "rows" });
diffPanelEl.append(diffHeadEl, diffColHeadEl, diffRowsEl);
diffBackdropEl.appendChild(diffPanelEl);
diffShadow.append(diffStyleEl, diffBackdropEl);

interface SideCell {
  num: number;
  text: string;
  kind: "same" | "remove" | "add";
}

function buildDiffCell(cell: SideCell | undefined): HTMLDivElement {
  const wrap = el("div", {
    class: !cell
      ? "cell cell-pad"
      : cell.kind === "remove"
        ? "cell cell-remove"
        : cell.kind === "add"
          ? "cell cell-add"
          : "cell"
  });
  wrap.append(
    el("span", { class: "num" }, cell ? String(cell.num) : ""),
    el("span", { class: "text" }, cell ? cell.text || " " : "")
  );
  return wrap;
}

function renderDiffOverlay(): void {
  if (!lastDiffPair) return;
  const ops = computeLineDiff(lastDiffPair.before, lastDiffPair.after);
  let leftLine = 1;
  let rightLine = 1;
  let added = 0;
  let removed = 0;

  diffRowsEl.textContent = "";
  const frag = document.createDocumentFragment();
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === "same") {
      const text = ops[i].line;
      const row = el("div", { class: "row" });
      row.append(
        buildDiffCell({ num: leftLine++, text, kind: "same" }),
        buildDiffCell({ num: rightLine++, text, kind: "same" })
      );
      frag.appendChild(row);
      i += 1;
      continue;
    }
    const remBatch: SideCell[] = [];
    const addBatch: SideCell[] = [];
    while (i < ops.length && ops[i].type !== "same") {
      if (ops[i].type === "remove") {
        remBatch.push({ num: leftLine++, text: ops[i].line, kind: "remove" });
        removed += 1;
      } else {
        addBatch.push({ num: rightLine++, text: ops[i].line, kind: "add" });
        added += 1;
      }
      i += 1;
    }
    const count = Math.max(remBatch.length, addBatch.length);
    for (let j = 0; j < count; j += 1) {
      const row = el("div", { class: "row" });
      row.append(buildDiffCell(remBatch[j]), buildDiffCell(addBatch[j]));
      frag.appendChild(row);
    }
  }
  diffRowsEl.appendChild(frag);
  diffRemStatEl.textContent = `-${removed}`;
  diffAddStatEl.textContent = `+${added}`;
  diffMetaEl.textContent = lastDiffPair.meta;
}

function openDiffOverlay(): void {
  if (!lastDiffPair) return;
  setPopoverOpen(false);
  renderDiffOverlay();
  diffVisible = true;
  diffHost.style.setProperty("display", "block", "important");
  diffCloseBtnEl.focus();
}

function closeDiffOverlay(): void {
  diffVisible = false;
  diffHost.style.setProperty("display", "none", "important");
}

function showStatus(msg: string, tone: "ok" | "err" | "info" = "info"): void {
  if (statusTimer) window.clearTimeout(statusTimer);
  if (!msg) {
    statusEl.hidden = true;
    statusEl.textContent = "";
    return;
  }
  statusEl.hidden = false;
  statusEl.textContent = msg;
  statusEl.className = tone === "info" ? "status" : `status ${tone}`;
  statusTimer = window.setTimeout(() => {
    statusEl.hidden = true;
  }, 3400);
}

function clampPopoverToViewport(preferredDir: "up" | "down" = "up"): void {
  if (popoverEl.hidden) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxAllowedW = Math.max(160, vw - VIEWPORT_MARGIN * 2);

  popoverEl.style.left = "";
  popoverEl.style.right = "";
  popoverEl.style.maxHeight = "";
  popoverEl.style.maxWidth = `${Math.min(268, maxAllowedW)}px`;
  popoverEl.classList.toggle("dir-down", preferredDir === "down");

  const anchorRect = anchorEl.getBoundingClientRect();
  const popRect = popoverEl.getBoundingClientRect();
  const spaceAbove = Math.max(0, anchorRect.top - POPOVER_GAP - VIEWPORT_MARGIN);
  const spaceBelow = Math.max(0, vh - anchorRect.bottom - POPOVER_GAP - VIEWPORT_MARGIN);

  let dir = preferredDir;
  if (dir === "up" && popRect.height > spaceAbove && spaceBelow > spaceAbove) {
    dir = "down";
  } else if (dir === "down" && popRect.height > spaceBelow && spaceAbove > spaceBelow) {
    dir = "up";
  }

  popoverEl.classList.toggle("dir-down", dir === "down");
  const availableV = Math.max(80, Math.floor(dir === "down" ? spaceBelow : spaceAbove));
  popoverEl.style.maxHeight = `${Math.min(availableV, Math.max(80, vh - 24))}px`;

  const measuredW = popoverEl.getBoundingClientRect().width;
  const defaultLeft = anchorRect.right - measuredW;
  const minLeft = VIEWPORT_MARGIN;
  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - VIEWPORT_MARGIN - measuredW);
  const clampedLeft = Math.min(Math.max(defaultLeft, minLeft), maxLeft);

  popoverEl.style.right = "auto";
  popoverEl.style.left = `${Math.round(clampedLeft - anchorRect.left)}px`;
}

function setPopoverOpen(open: boolean): void {
  popoverEl.hidden = !open;
  modeBtnEl.setAttribute("aria-expanded", String(open));
  if (open) {
    clampPopoverToViewport(popoverEl.classList.contains("dir-down") ? "down" : "up");
    void refreshByokStatus();
    schedulePosition();
  }
}

function applyTheme(mode: ThemeMode): void {
  const normalized: ThemeMode = mode === "light" || mode === "dark" ? mode : "system";
  theme = normalized;
  for (const h of [host, toastHost, warnHost, diffHost]) {
    if (normalized === "system") h.removeAttribute("data-theme");
    else h.setAttribute("data-theme", normalized);
  }
  for (const btn of themeSegButtons) {
    const selected = btn.dataset.themeMode === normalized;
    btn.setAttribute("aria-checked", String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
}

function updateUi(): void {
  modeLabelEl.textContent = framingLabel(framing);
  dotEl.hidden = !humanize;
  humanizeEl.checked = humanize;
  humanizeEl.disabled = forceHumanize;
  for (const btn of segButtons) {
    const selected = btn.dataset.framing === framing;
    btn.setAttribute("aria-checked", String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
  applyTheme(theme);
}

async function refreshByokStatus(): Promise<void> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: "prmptd:health" })) as
      | { ok?: boolean; status?: string; byokLabel?: string }
      | undefined;
    const raw = res?.byokLabel || "Daemon offline";
    if (raw === "Key ready") {
      panelStatusEl.textContent = "Key ready";
      panelStatusEl.className = "panel-status ready";
    } else if (raw === "Daemon offline") {
      panelStatusEl.textContent = "Offline";
      panelStatusEl.className = "panel-status offline";
    } else {
      panelStatusEl.textContent = "Local";
      panelStatusEl.className = "panel-status";
    }
  } catch {
    panelStatusEl.textContent = "Offline";
    panelStatusEl.className = "panel-status offline";
  }
  if (!popoverEl.hidden) {
    clampPopoverToViewport(popoverEl.classList.contains("dir-down") ? "down" : "up");
  }
}

async function persistPrefs(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const prev =
      stored[STORAGE_KEY] && typeof stored[STORAGE_KEY] === "object"
        ? (stored[STORAGE_KEY] as Record<string, unknown>)
        : {};
    await chrome.storage.local.set({ [STORAGE_KEY]: { ...prev, framing, humanize, theme } });
  } catch {
    // Ignore storage errors
  }
}

async function loadPrefs(): Promise<void> {
  try {
    const managed = (await chrome.storage.managed?.get(null)) as { forceHumanize?: boolean } | undefined;
    if (managed?.forceHumanize) {
      forceHumanize = true;
      humanize = true;
    }
  } catch {
    // Unmanaged browser
  }
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const saved = stored[STORAGE_KEY] as
      | { framing?: FramingMode; humanize?: boolean; theme?: ThemeMode }
      | undefined;
    if (saved?.framing === "auto" || saved?.framing === "web" || saved?.framing === "ai") {
      framing = saved.framing;
    }
    if (saved?.theme === "system" || saved?.theme === "light" || saved?.theme === "dark") {
      theme = saved.theme;
    }
    if (!forceHumanize && typeof saved?.humanize === "boolean") {
      humanize = saved.humanize;
    }
  } catch {
    // Ignore storage errors
  }
  updateUi();
}

function isVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width >= 80 && rect.height >= 14 && rect.bottom > 0 && rect.top < window.innerHeight;
}

function getDeepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active && active.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function isEditableElement(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (
    el.closest(`[${HOST_ATTR}]`) ||
    el.closest(`[${TOAST_ATTR}]`) ||
    el.closest(`[${WARN_ATTR}]`) ||
    el.closest(`[${DIFF_ATTR}]`)
  ) {
    return false;
  }
  if (el.classList.contains("ql-clipboard") || el.closest(".ql-clipboard")) return false;
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
  return el.isContentEditable;
}

function queryDeepComposer(root: Document | ShadowRoot, depth = 0): HTMLElement | null {
  if (depth > 5) return null;
  for (const selector of COMPOSER_SELECTORS) {
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(selector));
    const found = nodes.find((node) => isEditableElement(node) && isVisible(node));
    if (found) return found;
  }
  for (const node of Array.from(root.querySelectorAll("*"))) {
    if (node instanceof HTMLElement && node.hasAttribute(HOST_ATTR)) continue;
    if (node.shadowRoot) {
      const nested = queryDeepComposer(node.shadowRoot, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function findActiveComposer(): HTMLElement | null {
  const deepActive = getDeepActiveElement();
  if (isEditableElement(deepActive) && isVisible(deepActive)) {
    return deepActive;
  }
  return queryDeepComposer(document);
}

function resolveAnchorContainer(editable: HTMLElement): HTMLElement {
  for (const selector of ANCHOR_CONTAINER_SELECTORS) {
    const candidate = editable.closest<HTMLElement>(selector);
    if (!candidate || candidate === editable) continue;
    const rect = candidate.getBoundingClientRect();
    if (
      rect.width >= 120 &&
      rect.height >= 28 &&
      rect.height <= window.innerHeight * 0.65 &&
      rect.width <= window.innerWidth * 0.96
    ) {
      return candidate;
    }
  }
  return editable;
}

function readComposerText(el: HTMLElement): string {
  if (el instanceof HTMLTextAreaElement) return el.value;
  return el.innerText || el.textContent || "";
}

function getActiveSelection(target: HTMLElement): { text: string; start: number; end: number } {
  const full = readComposerText(target);
  if (target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart ?? 0;
    const end = target.selectionEnd ?? 0;
    if (end > start) {
      return { text: full.slice(start, end), start, end };
    }
    return { text: full, start: 0, end: 0 };
  }
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
    const selectedText = sel.toString();
    const range = sel.getRangeAt(0);
    if (selectedText.trim() && target.contains(range.commonAncestorContainer)) {
      const idx = full.indexOf(selectedText);
      if (idx >= 0) {
        return { text: selectedText, start: idx, end: idx + selectedText.length };
      }
    }
  }
  return { text: full, start: 0, end: 0 };
}

function replaceComposerText(el: HTMLElement, text: string): void {
  el.focus();
  if (el instanceof HTMLTextAreaElement) {
    el.select();
    const ok = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
    if (!ok) {
      el.value = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: text }));
    }
    return;
  }
  const sel = window.getSelection();
  if (sel) {
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  const inserted =
    typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
  if (!inserted) {
    el.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: text }));
  }
}

function syncResizeObserver(editable: HTMLElement | null, container: HTMLElement | null): void {
  if (typeof ResizeObserver === "undefined") return;
  const nextTargets = [editable, container].filter(
    (item, idx, arr): item is HTMLElement => Boolean(item) && arr.indexOf(item) === idx
  );
  if (
    nextTargets.length === observedTargets.length &&
    nextTargets.every((t, i) => observedTargets[i] === t)
  ) {
    return;
  }
  resizeObserver?.disconnect();
  observedTargets = nextTargets;
  if (nextTargets.length === 0) return;
  if (!resizeObserver) resizeObserver = new ResizeObserver(() => schedulePosition());
  for (const node of nextTargets) resizeObserver.observe(node);
}

function positionPill(): void {
  rafId = 0;
  const editable = findActiveComposer();
  activeComposer = editable;
  if (!editable) {
    syncResizeObserver(null, null);
    host.style.setProperty("display", "none", "important");
    return;
  }

  const container = resolveAnchorContainer(editable);
  syncResizeObserver(editable, container);

  host.style.setProperty("display", "block", "important");
  const measured = anchorEl.getBoundingClientRect();
  const clamped = clampPillPosition({
    anchorRect: container.getBoundingClientRect(),
    editRect: editable.getBoundingClientRect(),
    pillW: Math.max(measured.width, 152),
    pillH: Math.max(measured.height, 32),
    viewportW: window.innerWidth,
    viewportH: window.innerHeight
  });

  host.style.setProperty("right", "auto", "important");
  host.style.setProperty("top", `${clamped.top}px`, "important");
  host.style.setProperty("left", `${clamped.left}px`, "important");
  if (!popoverEl.hidden) {
    clampPopoverToViewport(clamped.popoverDir);
  }
}

function schedulePosition(): void {
  if (rafId) return;
  rafId = window.requestAnimationFrame(positionPill);
}

function renderWarnings(warnings: string[]): void {
  lastWarnings = warnings;
  warnListEl.textContent = "";
  if (warnings.length === 0) {
    warnBtnEl.hidden = true;
    hideWarningsCard();
    return;
  }
  warnBtnEl.textContent = `⚠ ${warnings.length}`;
  warnBtnEl.title = `${warnings.length} contradiction/quality warning${warnings.length > 1 ? "s" : ""}`;
  warnBtnEl.hidden = false;
  warnTitleEl.textContent = warnings.length === 1 ? "Warning" : `Warnings (${warnings.length})`;
  for (const msg of warnings) {
    warnListEl.appendChild(el("li", {}, msg));
  }
  showWarningsCard();
}

async function runInlineRewrite(force = false): Promise<void> {
  if (busy) return;
  const target = activeComposer ?? findActiveComposer();
  if (!target) {
    showStatus("Focus a chat composer first", "err");
    return;
  }

  const fullText = readComposerText(target);
  const sel = getActiveSelection(target);
  const draft = sel.text.trim();
  if (!draft) {
    showStatus("Type a draft first", "err");
    return;
  }
  if (draft.length > MAX_DRAFT_CHARS) {
    showStatus(`Draft too long (max ${MAX_DRAFT_CHARS} chars)`, "err");
    return;
  }

  busy = true;
  improveBtnEl.disabled = true;
  hideNoOpToast();
  improveBtnEl.textContent = "Scoping…";
  setPopoverOpen(false);

  try {
    const res = (await chrome.runtime.sendMessage({
      type: "prmptd:rewrite",
      draft,
      framing,
      humanize,
      ...(force ? { force: true } : {})
    })) as { ok?: boolean; response?: RewriteResponse; error?: string } | undefined;

    if (!res?.ok || !res.response?.rewrittenPrompt) {
      throw new Error(res?.error || "Daemon unreachable");
    }

    const r = res.response;
    const warningMessages = (r.warnings ?? []).map((w) => w.message);
    renderWarnings(warningMessages);

    if (r.meta.noOp && !force) {
      if (warningMessages.length > 0) {
        showStatus("Unclear input — check warning", "err");
      } else {
        showNoOpToast();
      }
      schedulePosition();
      return;
    }

    const meta = r.meta;
    const route = meta.autoRouted && meta.intent ? `auto · ${meta.intent}` : meta.target;
    lastDiffPair = {
      before: draft,
      after: r.rewrittenPrompt.replace(/(?:\r?\n\s*-\s*)+$/g, "").trim(),
      meta: `${route} · ${meta.provider} · ${meta.latencyMs}ms`
    };
    diffBtnEl.hidden = false;

    const applied = applySelectionReplacement(fullText, sel.start, sel.end, r.rewrittenPrompt);
    lastUndo = { target, snapshot: applied.snapshot };
    undoBtnEl.hidden = false;
    replaceComposerText(target, applied.nextText);

    const scopeNote = applied.replacedSelection ? "selection" : route;
    showStatus(`Improved (${scopeNote})`, "ok");
    schedulePosition();
  } catch (err) {
    showStatus(err instanceof Error ? err.message : "Rewrite failed", "err");
  } finally {
    busy = false;
    improveBtnEl.disabled = false;
    improveBtnEl.textContent = "Improve";
  }
}

modeBtnEl.addEventListener("click", (event) => {
  event.stopPropagation();
  setPopoverOpen(popoverEl.hidden);
});

improveBtnEl.addEventListener("click", () => void runInlineRewrite(false));
toastPushBtnEl.addEventListener("click", () => {
  hideNoOpToast();
  void runInlineRewrite(true);
});
toastCloseBtnEl.addEventListener("click", hideNoOpToast);

undoBtnEl.addEventListener("click", () => {
  if (!lastUndo) return;
  const reverted = revertSnapshot(lastUndo.snapshot);
  replaceComposerText(lastUndo.target, reverted.text);
  lastUndo = null;
  undoBtnEl.hidden = true;
  showStatus("Reverted", "info");
  schedulePosition();
});

warnBtnEl.addEventListener("click", () => {
  if (warnVisible) hideWarningsCard();
  else showWarningsCard();
});
warnCloseBtnEl.addEventListener("click", hideWarningsCard);

diffBtnEl.addEventListener("click", openDiffOverlay);
diffCloseBtnEl.addEventListener("click", closeDiffOverlay);
diffBackdropEl.addEventListener("click", (event) => {
  if (event.target === diffBackdropEl) closeDiffOverlay();
});
diffCopyBtnEl.addEventListener("click", async () => {
  if (!lastDiffPair) return;
  try {
    await navigator.clipboard.writeText(lastDiffPair.after);
    if (diffCopyTimer) window.clearTimeout(diffCopyTimer);
    diffCopyBtnEl.textContent = "Copied";
    diffCopyTimer = window.setTimeout(() => {
      diffCopyBtnEl.textContent = "Copy";
    }, 1600);
  } catch {
    diffCopyBtnEl.textContent = "Failed";
  }
});

openPanelEl.addEventListener("click", () => {
  setPopoverOpen(false);
  void chrome.runtime.sendMessage({ type: "prmptd:openSidePanel" });
});

humanizeEl.addEventListener("change", () => {
  humanize = humanizeEl.checked;
  updateUi();
  void persistPrefs();
});

segButtons.forEach((btn, idx) => {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.framing as FramingMode;
    if (mode === "auto" || mode === "web" || mode === "ai") {
      framing = mode;
      updateUi();
      void persistPrefs();
    }
  });
  btn.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextBtn = segButtons[(idx + delta + segButtons.length) % segButtons.length];
    const mode = nextBtn.dataset.framing as FramingMode;
    if (mode === "auto" || mode === "web" || mode === "ai") {
      framing = mode;
      updateUi();
      void persistPrefs();
      nextBtn.focus();
    }
  });
});

themeSegButtons.forEach((btn, idx) => {
  btn.addEventListener("click", () => {
    const next = btn.dataset.themeMode as ThemeMode;
    if (next === "system" || next === "light" || next === "dark") {
      applyTheme(next);
      void persistPrefs();
    }
  });
  btn.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextBtn = themeSegButtons[(idx + delta + themeSegButtons.length) % themeSegButtons.length];
    const next = nextBtn.dataset.themeMode as ThemeMode;
    if (next === "system" || next === "light" || next === "dark") {
      applyTheme(next);
      void persistPrefs();
      nextBtn.focus();
    }
  });
});

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== "local" || !changes[STORAGE_KEY]) return;
  const next = changes[STORAGE_KEY].newValue as { theme?: ThemeMode } | undefined;
  if (
    next?.theme &&
    (next.theme === "system" || next.theme === "light" || next.theme === "dark") &&
    next.theme !== theme
  ) {
    applyTheme(next.theme);
  }
});

document.addEventListener("click", (event) => {
  if (popoverEl.hidden) return;
  const path = event.composedPath();
  if (!path.includes(host) && !path.includes(toastHost) && !path.includes(warnHost) && !path.includes(diffHost)) {
    setPopoverOpen(false);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (diffVisible) {
      closeDiffOverlay();
      return;
    }
    if (!popoverEl.hidden) {
      setPopoverOpen(false);
      modeBtnEl.focus();
      return;
    }
    if (warnVisible) {
      hideWarningsCard();
      return;
    }
    if (toastVisible) {
      hideNoOpToast();
      return;
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "p") {
    if (activeComposer && document.activeElement === activeComposer) {
      event.preventDefault();
      void runInlineRewrite(false);
    }
  }
});

document.addEventListener("focusin", schedulePosition, true);
document.addEventListener("pointerup", schedulePosition, true);
document.addEventListener("keyup", schedulePosition, true);
document.addEventListener("input", schedulePosition, true);
window.addEventListener("scroll", schedulePosition, true);
window.addEventListener("resize", schedulePosition, { passive: true });
window.addEventListener("popstate", schedulePosition);
window.addEventListener("hashchange", schedulePosition);

if (document.documentElement && !document.querySelector(`[${HOST_ATTR}]`)) {
  document.documentElement.appendChild(host);
  if (!document.querySelector(`[${TOAST_ATTR}]`)) {
    document.documentElement.appendChild(toastHost);
  }
  if (!document.querySelector(`[${WARN_ATTR}]`)) {
    document.documentElement.appendChild(warnHost);
  }
  if (!document.querySelector(`[${DIFF_ATTR}]`)) {
    document.documentElement.appendChild(diffHost);
  }
  void loadPrefs();
  schedulePosition();
  window.setTimeout(schedulePosition, 500);
  window.setTimeout(schedulePosition, 1500);
  window.setTimeout(schedulePosition, 3000);

  const observer = new MutationObserver(() => schedulePosition());
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
