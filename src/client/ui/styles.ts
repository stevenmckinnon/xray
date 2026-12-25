/**
 * The overlay's stylesheet.
 *
 * Colours are named once here because their contrast is measured, not eyeballed:
 * `test/overlay.browser.test.ts` reads the rendered pairs back and fails below
 * 4.5:1. Only transform and opacity ever animate.
 */
export const CSS = `
:host {
  /* Important, because "all" spares custom properties and the page may use these names. */
  --surface: #0b0e14 !important;
  --raised: #171c26 !important;
  --line: #262c38 !important;
  --text: #e3e6eb !important;
  --muted: #a3adbb !important;
  --quiet: #8b96a6 !important;
  --accent: #7dd3fc !important;
  --value: #e5c07b !important;
  --token: #86efac !important;
  --bad: #fca5a5 !important;
  --sans: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif !important;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important;
}
/* In the top layer, where nothing the page does to an ancestor moves or clips it. Only
   while showing: a browser without popovers has to leave the z-indexes below to the page. */
.layer:popover-open {
  position: fixed; inset: 0; width: 0; height: 0; margin: 0; padding: 0; border: 0;
  overflow: visible; background: none; color: inherit;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }

.box { position: fixed; left: 0; top: 0; }
/* What can be seen of the page, which on a phone is not what "fixed" goes by. See "look". */
.stage { position: fixed; z-index: 2147483647; transform-origin: 0 0; pointer-events: none; }
.panel, .list, .toolbar { position: absolute; left: 0; top: 0; pointer-events: auto; }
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
/* Under everything else here, and over the page's frames. */
.shield { position: fixed; z-index: 2147483644; pointer-events: auto; }
.box.glide { transition: transform 60ms linear; }
.box[data-pinned='true'] {
  border-width: 2px;
  background: transparent;
  box-shadow: 0 0 0 1px var(--surface), inset 0 0 0 1px var(--surface);
}

.panel, .list, .toolbar {
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: 10px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 16px 40px -12px rgba(0, 0, 0, 0.55);
  font: 13px/1.45 var(--sans);
  text-align: left;
}

.panel, .list {
  z-index: 2147483646;
  width: min(420px, calc(100% - 24px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: appear 90ms ease-out;
}
.panel[data-pinned='true'] { border-color: var(--accent); }
@keyframes appear { from { opacity: 0; } }
.body, .places { overflow: auto; overscroll-behavior: contain; min-height: 0; scrollbar-width: thin; scrollbar-color: #4b5563 transparent; }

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
.back { margin: 0 0 4px -7px; color: var(--text); }
.back::before, .chevron::after {
  content: ''; display: inline-block; width: 6px; height: 6px;
  border: solid currentColor; border-width: 1.5px 0 0 1.5px;
}
.back::before { margin: 0 6px 1px 2px; transform: rotate(-45deg); }
.facts { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; margin-top: 4px; }
.counts { display: flex; flex-wrap: wrap; gap: 6px; }
.badge { flex: none; padding: 1px 6px; border-radius: 4px; font: 500 12px/1.4 var(--sans); }
.untokenised, .left-out { flex: none; color: var(--muted); font: 500 12px/1.4 var(--sans); }
.sums .untokenised { margin-right: 6px; }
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

.variants { display: grid; grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: 4px; margin: 8px 0 0; }
.variants.colours { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
.variants div { padding: 4px 7px; border-radius: 5px; background: var(--raised); min-width: 0; }
.variants dt, .variants dd { display: flex; flex-wrap: wrap; justify-content: space-between; column-gap: 6px; }
.variants dt { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.variants dd { margin: 0; font: 12px/1.5 var(--mono); color: var(--text); overflow-wrap: anywhere; }
.variants .active { box-shadow: inset 0 0 0 1px var(--accent); }
.variants .active dt { color: var(--accent); }
.variants .verdict { font: 12px/1.5 var(--sans); }
.variants .wrong .verdict { color: var(--bad); }
.variants .match .verdict { color: var(--token); }
.variants .unset dd { color: var(--muted); font-family: var(--sans); }
.where { margin-top: 6px; color: var(--quiet); font: 12px/1.45 var(--mono); overflow-wrap: anywhere; }

.settle { display: block; width: 100%; margin: 0; padding: 9px 12px; border-radius: 0; }
.settled { border-top: 1px solid var(--line); }
.note { margin: 0; padding: 12px; color: var(--muted); }
.warn { padding: 7px 12px; border-bottom: 1px solid var(--line); background: #201a0c; color: #fed7aa; font-size: 12px; }
.ignored { padding: 7px 12px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.error { padding: 12px; }
.error p { margin: 0 0 6px; }
.error code { font: 12px/1.5 var(--mono); color: var(--bad); overflow-wrap: anywhere; }

.list[data-layout='panel'] { width: 360px; }
.list-head { flex: none; display: flex; align-items: baseline; gap: 10px; padding: 8px 5px 8px 12px; border-bottom: 1px solid var(--line); }
.list-head h2 { margin: 0; font: 600 13px/1.5 var(--sans); }
.summary { flex: 1; min-width: 0; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.shut { color: var(--text); }
.notice { flex: none; display: flex; align-items: center; gap: 10px; padding: 6px 5px 6px 12px; border-bottom: 1px solid var(--line); background: #201a0c; color: #fed7aa; font-size: 12px; }
.notice span { flex: 1; }
.notice button { flex: none; color: #fed7aa; text-decoration: underline; text-underline-offset: 2px; }
.notice button:hover { background: #3b2a0f; }
.caveat, .aside { margin: 0; padding: 7px 12px; border-bottom: 1px solid var(--line); font-size: 12px; }
.caveat { background: #201a0c; color: #fed7aa; overflow-wrap: anywhere; }
.aside { color: var(--muted); }
.aside .clear { display: block; }
.places > :last-child { border-bottom: 0; }
.places ul { list-style: none; margin: 0; padding: 0; }
/* A long list is only laid out where it can be seen. */
.place { padding: 10px 0 6px; border-bottom: 1px solid var(--line); content-visibility: auto; contain-intrinsic-size: auto 96px; }
.place:last-child { border-bottom: 0; }
.place h3 { margin: 0; padding: 0 12px; font: 600 13px/1.45 var(--mono); color: var(--text); overflow-wrap: anywhere; }
.folder { font-weight: 400; color: var(--muted); }
.sums { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; margin: 4px 0; padding: 0 12px; }
.share { margin-left: 2px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.entry { display: block; width: 100%; padding: 5px 12px; border-radius: 0; font-weight: 400; }
.what, .props { display: block; overflow-wrap: anywhere; }
.what { font: 500 12px/1.5 var(--mono); color: var(--accent); }
.inside { font: 12px/1.5 var(--sans); color: var(--quiet); }
.props { color: var(--muted); }
.entry[aria-current] { background: var(--raised); box-shadow: inset 2px 0 0 var(--accent); }

.scan { display: flex; align-items: center; gap: 4px; }
.clear { color: var(--token); }
.tick { display: inline-block; width: 5px; height: 9px; margin: 0 8px 1px 3px; border: solid currentColor; border-width: 0 2px 2px 0; transform: rotate(40deg); }
.progress { color: var(--muted); font-variant-numeric: tabular-nums; }
.spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }

.toolbar {
  z-index: 2147483647;
  left: 50%; top: auto; bottom: max(12px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
  max-width: calc(100% - 24px);
  display: flex; align-items: center; gap: 10px;
  padding: 5px 5px 5px 12px;
  white-space: nowrap;
}
/* Out of the way of something at the very end of the page, which cannot be scrolled clear. */
.toolbar[data-dock='top'] { top: max(12px, env(safe-area-inset-top)); bottom: auto; }
.toolbar .name { font-weight: 600; }
.state { color: var(--muted); }
.toolbar[data-state='pinned'] { border-color: var(--accent); }
.toolbar[data-state='pinned'] .state { color: var(--accent); }
.hint { color: var(--muted); }
.toolbar kbd { margin-left: auto; color: var(--text); font: 12px/1.5 var(--mono); }
.toolbar button { color: var(--surface); background: var(--text); padding: 4px 10px; }
.toolbar button:hover { background: #fff; }
.toolbar .totals { display: flex; align-items: center; gap: 6px; padding: 4px 8px; color: var(--text); background: transparent; }
.toolbar .totals:hover, .toolbar .totals[aria-expanded='true'] { background: var(--raised); }
.toolbar .rescan { flex: none; color: var(--accent); background: transparent; padding-inline: 8px; text-decoration: underline; text-underline-offset: 2px; }
.toolbar .rescan:hover { background: var(--raised); }
.last { flex: none; display: flex; align-items: center; gap: 6px; }
.chevron { flex: none; margin-left: 2px; color: var(--muted); }
.chevron::after { margin: 4px 2px 0; transform: rotate(45deg); }
.totals[aria-expanded='true'] .chevron::after { margin: 0 2px 3px; transform: rotate(225deg); }
.toolbar button:focus-visible { outline-offset: 2px; }

.toolbar[data-rows='two'] { flex-wrap: wrap; row-gap: 5px; width: min(460px, calc(100% - 24px)); }
.toolbar[data-rows='two'] .scan { order: -1; flex: 1 0 100%; min-width: 0; margin-left: -7px; padding-bottom: 5px; border-bottom: 1px solid var(--line); }
.toolbar[data-rows='two'] .totals { flex: 1; min-width: 0; flex-wrap: wrap; gap: 2px 6px; padding-block: 0; }
.toolbar[data-layout='sheet'] .hint { display: none; }
/* A finger has no Ctrl key. What it can do instead takes the shortcut's place. */
.toolbar[data-input='touch'] kbd { display: none; }
.toolbar[data-input='touch'] .hint { display: inline; }
.toolbar[data-input='touch'] kbd + button { margin-left: auto; }
/* What the keys do is worth a line only where there is a line for it. */
@media (max-width: 359px) { .toolbar .rescan { padding-inline: 4px; } }
@media (max-width: 1119px) { .toolbar[data-input='mouse'] .hint { display: none; } }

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

@media not all and (pointer: coarse) {
  .back, .shut, .notice button, .toolbar button { min-height: 24px; }
}
/* 44px is the least a finger can be sure of hitting, for what answers and not only for what
   shows. So nothing here may overlap a neighbour that also answers. */
@media (pointer: coarse) {
  button { min-width: 44px; min-height: 44px; padding: 8px 10px; }
  /* These have a background to be seen by, which stays 36px high inside the 44. Important,
     because every rule that colours one resets the clip. */
  .chip, .toolbar button {
    border-block: 4px solid transparent; border-radius: 5px / 9px; background-clip: padding-box !important;
    padding-block: 6px;
  }
  .head { padding-block: 4px; }
  .title { align-items: center; }
  .title .close { margin-right: -10px; }
  .moves button { width: 44px; padding-inline: 0; font-size: 16px; }
  .facts { margin-top: 0; min-height: 30px; }
  .src { margin: 0 -10px; }
  .more { margin-left: -10px; }
  /* Clear of the 11px that Copy hangs below its line, whatever comes next. */
  .token + * { margin-top: 11px; }
  .settle { margin-left: 0; }
  .chip { text-align: center; }
  .copy { margin-block: -11px; margin-right: -10px; }
  .others .copy { margin-block: 0; align-items: center; }
  .token { align-items: center; }
  .toolbar { padding-block: 1px; }
  .toolbar button { text-align: center; }
  /* Two lines of counts, held from the start so that a scan ending moves nothing. */
  .toolbar[data-rows='two'] .totals { min-height: 44px; }
  .toolbar[data-rows='two'] { row-gap: 1px; padding-top: 3px; }
  .toolbar[data-rows='two'] .scan { padding-bottom: 1px; }
  .back { margin-left: -10px; margin-bottom: 0; }
  .list-head { align-items: center; padding-block: 2px; }
  .notice { padding-block: 0; }
  .entry { padding-inline: 12px; }
}
/* With no room for the arrows beside it, the element's name goes above them. */
@media (pointer: coarse) and (max-width: 359px) {
  .title { flex-wrap: wrap; row-gap: 0; }
  .tag { flex-basis: 100%; }
  .moves { margin-left: -12px; }
  .title .close { margin-left: auto; }
}
@media (prefers-reduced-motion: reduce) {
  .box, .box.glide, .panel, .list, .toolbar, button { transition: none; animation: none; }
}
`;
