---
'@stevenmckinnon/xray': minor
---

A new overlay, a view of the whole page, a colour scheme axis, and a CLI made for pull requests.

**What changes when you upgrade**

Some verdicts are different, so read the first comparison and then record your baseline again. Baselines from 0.4 still load, and existing options and exit codes keep their meaning.

- Hardcoded colours that equal tokens such as `--primary`, `--muted` and `--accent` can now be locked. They were reported as drift, so apps with shadcn-style names will see new high findings and CI may fail.
- Hardcoded colours get the same verdict in every theme of an app with a base theme, which is usually `:root`. A colour that matches a token there is locked, even while you are looking at dark. One that matches only in another theme is drift, unless it leaves text that cannot be read.
- Text and borders on a solid hardcoded background are locked only if the background is.
- Tailwind classes with a hex colour in them, such as `bg-[#ffffff]`, are now read. Expect new findings on pages that use them, which can fail CI.
- A value your own CSS sets for the other theme, such as `bg-white dark:bg-zinc-900`, is drift and not locked.
- The variants of a component, such as `.btn-primary` or `.callout-info`, are no longer taken for a theme. Nor is a selector xray cannot recognise as one, such as `.ocean` on a section. `__xray.diagnose().dismissedAxes` lists both, and the `axes` option names a theme it left out.
- A colour close to a token is only off-scale if the token is named for the property. For a length close to a token under 2px, the limit is half the token.
- Tailwind v3 colours such as `rgb(59 130 246 / var(--tw-bg-opacity))` are hardcoded, not tokenised.
- `xray record` exits 2 when the page answers with HTTP 400 or above. It used to sweep the error page. To sweep a 404 page on purpose, pass `--allow-http-errors`.
- `xray record` also exits 2 when the page stops responding, and for `--update-baseline` on a page larger than `--max-elements`.
- A `var()` for a property that a package leaves for you to set is low and not high, where the stylesheet is known to come from a package.
- Exit puts back a theme or density you switched in the panel. It used to stay.
- Source maps are no longer in the package.

**New: values that are deliberate**

- Put `data-xray-ignore` on an element, or name it in the `ignore` option, to leave it and everything inside it out of the totals, the findings and `xray record`. The panel says so, and `xray record` says how many elements were ignored.

**New in the overlay**

- A toolbar stays on screen while xray is active, with the page's findings counted by verdict and an Exit button. If the scan did not cover the whole page, the totals say so.
- The totals open a list grouped by source location, worst first. Choosing an entry scrolls to the element and pins it.
- With an element pinned, step through the DOM with the arrow keys, or click another element to move the pin.
- Tap to inspect on a touch screen. On a narrow screen the panel is a sheet.
- Copy puts `var(--token)` on the clipboard, and every token with the same value can be reached.
- Each variant under a locked finding says whether the hardcoded value is a match or wrong there.
- Changes are announced to screen readers.

**New in the engine and console**

- Pages themed by `prefers-color-scheme` or `light-dark()` get a `scheme` axis, and the panel can switch the page between light and dark. `__xray.diagnose().unmodelledScheme` lists stylesheets it could not follow.
- `__xray.recordAsync()` makes the same recording as `record()` without blocking the page. It reports progress and takes an `AbortSignal`.
- `__xray.pin(element)`, `__xray.unpin()` and `__xray.invalidate()`. `import type {} from '@stevenmckinnon/xray/client'` declares `window.__xray`.

**New in the CLI**

- `--format json` and `--format github`, which annotates the lines of a pull request.
- `--full` now lists every finding, `--debug` prints the full error and which client did the sweep, and `--version` prints the version.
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
- The panel has theme and density chips on a page in its default state, such as a light page with a `.dark` theme.

**Fixed: engine**

- A rule whose class has an escaped `#` in it, such as Tailwind's `bg-[#ffffff]`, was not read at all, so nothing it set was reported. Record the baseline again once you have looked at the new findings.
- Colours in `lab()`, `lch()` and the other CSS colour spaces are read. Next 16 with Turbopack rewrites `oklch()` tokens to `lab()`, so they were missed.
- Tokens that hold bare channels, such as `--background: 0 0% 100%`, are read as colours when your CSS wraps them, and Copy gives `hsl(var(--background))`.
- Themes that only `<html>` can match (`html.dark`), themes written `:root:not(.dark)`, and a theme and a density in one selector are read correctly.
- CSS nesting, `@scope`, `!important` in layers, logical properties and escaped Tailwind class names are read correctly.
- Every declaration xray names is checked against what the browser computed, where layout allows it.
- `var(--a, var(--b))` is tokenised when `--b` is in scope, and coincidental matches are no longer suggested.
- Sweeps are faster on large pages, and skip what dev servers add to the page.

**Fixed: CLI**

- A sweep that hits `--max-elements` says so in every format and never lists findings as fixed.
- `xray record` waits for the page's own client, so a Next.js app's options apply.
