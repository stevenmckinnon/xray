/**
 * The overlay's stylesheet.
 *
 * Colours are named once here because their contrast is measured, not eyeballed:
 * `test/overlay.browser.test.ts` reads the rendered pairs back and fails below
 * 4.5:1. Only transform and opacity ever animate.
 */
export const CSS = `
:host {
  --surface: #0b0e14;
  --raised: #171c26;
  --line: #262c38;
  --text: #e3e6eb;
  --muted: #a3adbb;
  --quiet: #8b96a6;
  --accent: #7dd3fc;
  --value: #e5c07b;
  --token: #86efac;
  --bad: #fca5a5;
  --sans: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }

.box, .panel, .toolbar { position: fixed; left: 0; top: 0; }
.box {
  z-index: 2147483645;
  pointer-events: none;
  border: 1px solid var(--accent);
  background: rgba(125, 211, 252, 0.14);
  border-radius: 2px;
  /* The dark hairline keeps the outline visible on a white page, where the
     accent alone all but disappears. */
  box-shadow: 0 0 0 1px rgba(11, 14, 20, 0.6);
}
.box.glide { transition: transform 60ms linear; }
.box[data-pinned='true'] {
  border-width: 2px;
  background: transparent;
  box-shadow: 0 0 0 1px var(--surface), inset 0 0 0 1px var(--surface);
}

.panel, .toolbar {
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: 10px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 16px 40px -12px rgba(0, 0, 0, 0.55);
  font: 13px/1.45 var(--sans);
  text-align: left;
}

.panel {
  z-index: 2147483646;
  width: min(420px, calc(100vw - 24px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: appear 90ms ease-out;
}
.panel[data-pinned='true'] { border-color: var(--accent); }
@keyframes appear { from { opacity: 0; } }
.body { overflow: auto; overscroll-behavior: contain; min-height: 0; scrollbar-width: thin; scrollbar-color: #4b5563 transparent; }

button {
  font: 500 12px/1.4 var(--sans);
  color: var(--accent);
  background: transparent;
  border: 0;
  border-radius: 5px;
  margin: 0;
  padding: 3px 7px;
  cursor: pointer;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}
button:hover { background: var(--raised); }
button:focus { outline: none; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
button:disabled { color: var(--quiet); background: transparent; cursor: default; }

.head { flex: none; padding: 8px 12px; border-bottom: 1px solid var(--line); }
.title { display: flex; align-items: flex-start; gap: 8px; }
.tag {
  flex: 1; min-width: 0; overflow-wrap: anywhere;
  font: 600 13px/1.5 var(--mono); color: var(--accent);
}
.title button { flex: none; color: var(--text); }
.title button:disabled { color: var(--quiet); }
.title .close { margin-right: -7px; }
.facts { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; margin-top: 4px; }
.counts { display: flex; flex-wrap: wrap; gap: 6px; }
.badge { flex: none; padding: 1px 6px; border-radius: 4px; font: 500 12px/1.4 var(--sans); }
.badge.high { background: #7f1d1d; color: #fee2e2; }
.badge.medium { background: #713209; color: #ffedd5; }
.badge.low { background: #1e3a5f; color: #dbeafe; }
.src { margin: 0 -7px; color: var(--muted); font: 12px/1.4 var(--mono); overflow-wrap: anywhere; }
.src:hover { color: var(--accent); }

.moves { flex: none; display: flex; }
.moves button { width: 26px; padding-inline: 0; text-align: center; font-size: 14px; line-height: 1.2; }

.axes { border-bottom: 1px solid var(--line); padding: 4px 12px; }
.axis { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px; padding: 1px 0; }
.axis .label { color: var(--muted); font-size: 12px; margin-right: 6px; }
.chip { color: var(--muted); }
.chip:hover { color: var(--text); }
.chip[aria-pressed='true'] { background: var(--accent); color: var(--surface); }
.chip[aria-pressed='true']:focus-visible { outline-color: var(--accent); outline-offset: 2px; }

.finding { padding: 10px 12px; border-bottom: 1px solid var(--line); }
.body > :last-child, .settled > :last-child { border-bottom: 0; }
.row { display: flex; align-items: baseline; gap: 10px; font: 12px/1.5 var(--mono); }
.prop { color: var(--text); font-weight: 600; }
.val { flex: 1; min-width: 0; color: var(--value); overflow-wrap: anywhere; }
.row .badge { align-self: flex-start; }
.swatch {
  display: inline-block; width: 12px; height: 12px; margin-right: 6px; vertical-align: -2px;
  border-radius: 3px; overflow: hidden;
  background: repeating-conic-gradient(#8b96a6 0 25%, #e3e6eb 0 50%) 0 0 / 6px 6px;
  box-shadow: 0 0 0 1px var(--quiet);
}
.swatch i { display: block; width: 100%; height: 100%; }
.msg { margin: 3px 0 0; color: var(--muted); overflow-wrap: anywhere; }
.token { display: flex; align-items: baseline; gap: 8px; margin-top: 4px; font: 12px/1.5 var(--mono); }
.token .name { flex: 1; min-width: 0; color: var(--token); overflow-wrap: anywhere; }
.token .at { color: var(--muted); }
.copy { flex: none; margin-right: -7px; min-width: 56px; text-align: right; }
.copy[data-done='yes'] { color: var(--token); }
.copy[data-done='no'] { color: var(--bad); }

.more { margin: 2px 0 0 -7px; color: var(--muted); }
.more:hover { color: var(--text); }
.more::before { content: '+'; display: inline-block; width: 12px; font-family: var(--mono); }
.more[aria-expanded='true']::before { content: '-'; }
.others { list-style: none; margin: 4px 0 0; padding: 0 0 0 5px; max-height: 236px; overflow: auto; border-left: 1px solid var(--line); scrollbar-width: thin; scrollbar-color: #4b5563 transparent; }
.others .copy {
  display: flex; gap: 8px; width: 100%; margin: 0; text-align: left;
  font-family: var(--mono); font-weight: 400; color: var(--token);
}
.others .copy span:first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.others .copy span:last-child { font: 500 12px/1.4 var(--sans); color: var(--accent); }
.others .copy[data-done='yes'] span:last-child { color: var(--token); }
.others .copy[data-done='no'] span:last-child { color: var(--bad); }

.variants { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: 4px; margin: 8px 0 0; }
.variants.colours { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
.variants div { padding: 4px 7px; border-radius: 5px; background: var(--raised); min-width: 0; }
.variants dt { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.variants dd { margin: 0; font: 12px/1.5 var(--mono); color: var(--text); overflow-wrap: anywhere; }
.variants .active { box-shadow: inset 0 0 0 1px var(--accent); }
.variants .active dt { color: var(--accent); }
.variants .wrong dd { color: var(--bad); }
.variants .unset dd { color: var(--muted); font-family: var(--sans); }
.where { margin-top: 6px; color: var(--quiet); font: 12px/1.45 var(--mono); overflow-wrap: anywhere; }

.settle { display: block; width: 100%; margin: 0; padding: 9px 12px; border-radius: 0; }
.settled { border-top: 1px solid var(--line); }
.note { margin: 0; padding: 12px; color: var(--muted); }
.warn { padding: 7px 12px; border-bottom: 1px solid var(--line); background: #201a0c; color: #fed7aa; font-size: 12px; }
.error { padding: 12px; }
.error p { margin: 0 0 6px; }
.error code { font: 12px/1.5 var(--mono); color: var(--bad); overflow-wrap: anywhere; }

.toolbar {
  z-index: 2147483647;
  /* vw rather than %, which on a phone measures whatever overflows the page. */
  left: 50vw; top: auto; bottom: max(12px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  display: flex; align-items: center; gap: 10px;
  padding: 5px 5px 5px 12px;
  white-space: nowrap;
}
.toolbar .name { font-weight: 600; }
.state { color: var(--muted); }
.toolbar[data-state='pinned'] { border-color: var(--accent); }
.toolbar[data-state='pinned'] .state { color: var(--accent); }
.hint { color: var(--muted); }
.toolbar kbd { margin-left: auto; color: var(--text); font: 12px/1.5 var(--mono); }
.toolbar button { color: var(--surface); background: var(--text); padding: 4px 10px; }
.toolbar button:hover { background: #fff; }
.toolbar button:focus-visible { outline-offset: 2px; }

.toolbar[data-layout='sheet'] { width: min(420px, calc(100vw - 24px)); }
.toolbar[data-layout='sheet'] .hint { display: none; }
/* A finger has no Ctrl key. What it can do instead takes the shortcut's place. */
.toolbar[data-input='touch'] kbd { display: none; }
.toolbar[data-input='touch'] .hint { display: inline; }
.toolbar[data-input='touch'] kbd + button { margin-left: auto; }

/* Every axis on one line, scrolling sideways: on a phone the findings need the height. */
.panel[data-layout='sheet'] .axes {
  display: flex; gap: 14px; padding: 0 28px 0 12px;
  /* Fades whatever runs off the edge, so a cut that lands between two chips does
     not read as the end of the list. The padding keeps the last one clear of it. */
  mask-image: linear-gradient(to left, transparent, #000 28px);
  overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none;
}
.panel[data-layout='sheet'] .axis { flex: none; flex-wrap: nowrap; padding: 2px 0; align-items: center; }

.live { position: fixed; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

@media (pointer: coarse) {
  button { min-height: 40px; padding: 8px 10px; }
  .head { padding-block: 4px; }
  .title { align-items: center; }
  .title .close { margin-right: -10px; }
  .title button { min-height: 44px; }
  .moves button { width: 36px; padding-inline: 0; font-size: 16px; }
  .facts { margin-top: 0; min-height: 30px; }
  .src { margin: -4px -10px 0; }
  .more { margin-left: -10px; }
  .settle { margin-left: 0; }
  .chip { min-height: 36px; padding-block: 6px; }
  .copy { margin-block: -9px; margin-right: -10px; }
  .others .copy { margin-block: 0; align-items: center; }
  .token { align-items: center; }
  .toolbar button { min-height: 36px; }
}
@media (prefers-reduced-motion: reduce) {
  .box, .box.glide, .panel, .toolbar, button { transition: none; animation: none; }
}
`;
