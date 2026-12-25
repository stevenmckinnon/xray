---
'@stevenmckinnon/xray': minor
---

A new overlay, a view of the whole page, a colour scheme axis, and a CLI made for pull requests.

**What changes when you upgrade**

- `xray record` exits 2 when the page answers with HTTP 400 or above. It used to sweep the error page. If you sweep a 404 page on purpose, pass `--allow-http-errors`.
- `xray record` also exits 2 when the page stops responding, when the baseline is damaged, and for `--update-baseline` on a page larger than `--max-elements`.
- Apps with shadcn-style names, such as `--primary`, `--muted` and `--accent`, will see new locked findings. They were reported as drift. CI may fail until you fix them or record the baseline again.
- A hardcoded colour is locked whichever variant the page is in, so a light colour left on a dark page is now reported. White, black and near-white or near-black text is only locked there if it cannot be read, or is on a background hardcoded to the same theme. A baseline recorded in a variant other than the default may show these as new.
- A value your own CSS sets for the other theme, such as `bg-white dark:bg-zinc-900`, is drift and not locked, even when it is not the token's value.
- A colour close to a token is only off-scale if the token is named for the property. A length close to a token under 2px has a smaller limit: half the token.
- Tailwind v3 colours such as `rgb(59 130 246 / var(--tw-bg-opacity))` are hardcoded, not tokenised.
- The variants of a component, such as `.btn-primary` or `.callout-info`, are no longer taken for a theme, whatever reads their tokens. Nor is a selector xray cannot recognise as one. `__xray.diagnose().dismissedAxes` lists both, with the reason, and the `axes` option names a theme it left out.
- A `var()` for a property that a package leaves for you to set is low and not high, where the stylesheet is known to come from a package.
- Exit puts back a theme or density you switched in the panel. It used to stay.
- Source maps are no longer in the package.

Existing options and exit codes keep their meaning. Recordings gain optional fields, and baselines from 0.4 still load. Because some verdicts are different, read the first comparison and then record the baseline again.

**New in the overlay**

- A toolbar stays on screen while xray is active, with the page's findings counted by verdict and an Exit button. If the scan did not cover the whole page, the totals say so.
- The totals open a list grouped by source location, worst first. Choosing an entry scrolls to the element and pins it.
- Click to pin an element, step through the DOM with the arrow keys, and press Esc to go back a step.
- Tap to inspect on a touch screen. On a narrow screen the panel is a sheet.
- Copy puts `var(--token)` on the clipboard, and every token with the same value can be reached.

**New in the engine and console**

- Pages themed by `prefers-color-scheme` or `light-dark()` get a `scheme` axis, and the panel can switch the page between light and dark. `__xray.diagnose().unmodelledScheme` lists stylesheets it could not follow.
- `__xray.recordAsync()` makes the same recording as `record()` without blocking the page. It reports progress and takes an `AbortSignal`.
- `__xray.pin(element)`, `__xray.unpin()` and `__xray.invalidate()`. `import type {} from '@stevenmckinnon/xray/client'` declares `window.__xray`.

**New in the CLI**

- `--format json` and `--format github`, which annotates the lines of a pull request.
- `--full` lists every finding, `--debug` prints the full error and which client did the sweep, and `--version` prints the version.
- Failures say what to do in one or two lines. Output is coloured at a terminal, and `NO_COLOR` and `FORCE_COLOR` are honoured.

**Fixed: integrations**

- Works with Vite 8, with any Vite `base`, and when a backend serves the HTML.
- `withXray` takes a config function as well as an object, and keeps your own Turbopack and webpack loaders for `.tsx` and `.jsx`.
- Next 15.0 to 15.2 no longer warn about the config, and get source links with Turbopack.
- Elements that are not DOM elements, such as React Three Fiber's `<mesh>`, are no longer stamped with a source attribute.

**Fixed: overlay**

- Works while a modal dialog, popover or fullscreen element is open, and after the page replaces `<body>`.
- Placed correctly under `transform`, `filter` and `zoom`, and on right-to-left pages.
- Double, right and middle clicks and the keys xray uses no longer reach your page. Disabled controls can be pinned.
- Forms with controls named after element properties, such as `<input name="parentNode">`, no longer hang or break xray.
- Screen readers hear a change once.
- The panel has theme and density chips on a page in its default state, such as a light page with a `.dark` theme.
- On a phone, the toolbar and panel stay on screen when the page is wider than the screen or zoomed in.

**Fixed: engine**

- Colours in `lab()`, `lch()` and the other CSS colour spaces are read. Next 16 with Turbopack rewrites `oklch()` tokens to `lab()`, so they were missed.
- Tokens that hold bare channels, such as `--background: 0 0% 100%`, are read as colours when your CSS wraps them, and Copy gives `hsl(var(--background))`.
- Themes that only `<html>` can match (`html.dark`), themes written `:root:not(.dark)`, and a theme beside a density are found.
- CSS nesting, `@scope`, `@layer` order, `!important` in layers, logical properties and escaped Tailwind class names are read correctly.
- Every declaration xray names is checked against what the browser computed, where layout allows it.
- `var(--a, var(--b))` is tokenised when `--b` is in scope, and coincidental matches are no longer suggested.
- A scrolled page is not moved, and gets the same verdicts as at the top.
- Sweeps are faster on large pages, and skip what dev servers add to the page.

**Fixed: CLI**

- A sweep that hits `--max-elements` says so in every format and never lists findings as fixed.
- `xray record` waits for the page's own client, so a Next.js app's options apply.
