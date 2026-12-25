# @stevenmckinnon/xray

## 0.5.0

### Minor Changes

- 877fe8e: A new overlay, a view of the whole page, a colour scheme axis, and a CLI made for pull requests.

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

## 0.4.2

### Patch Changes

- 8245265: Site: keep theme and density across the whole app, and make the demo panel a live report
  of the page it is on.

  The switches wrote `<html data-theme data-density>` and watched it for changes, so two
  copies on one page agreed — but they never _read_ it at mount. Each fresh copy started
  from hardcoded defaults and wrote those out in an effect, so arriving on /docs, where the
  sidebar mounts its own copy, silently reset the page to blueprint/regular. Nothing was
  persisted either, so a reload lost the choice.

  The attributes are now the store, since three things write them — both copies of the
  switches and xray's own overlay chips — and none of them can be the owner. Everything
  subscribes through `useSyncExternalStore`, which is the one hook that reads external
  state during hydration without lying about it. A small inline script restores the saved
  choice before the first paint, so there is no flash of the default theme, and the
  `storage` event keeps two open tabs together.

  The demo panel was a report captured from the playground: real output, but frozen, and
  about a different design system than the page it sat on. It now inspects this page's own
  `.btn-forked` with the client the layout already loads, and re-inspects when you flip
  either switch. Flip density to tight and `height: 36px` stops being `--control-height`
  and the verdict changes from locked to untokenized; flip to paper and the hardcoded dark
  background becomes off-scale. The captured report is still what the server renders and
  what stays if the client never arrives, so the panel is never blank and never a spinner.

- 3756f73: Site: give each of the four verdict cards a real, live example instead of prose alone,
  and fix two messages that assumed context the reader did not have yet.

  Each card in "Four verdicts, ranked by whether they can actually hurt you." now sits next
  to a small box that is an actual element on the page, carrying an actual hardcoded value.
  With the overlay open, hovering it gets the same report the panel above is already
  showing — not a screenshot of one. All four were checked against the real engine at every
  combination of the page's two axes before being written down:

  - **locked** — `height: 36px`, exactly `--control-height` at blueprint/regular. Reads as
    untokenized at the other two densities rather than something confusingly close, which is
    why it isn't the same token the Bench section already uses.
  - **off-scale** — `color: #7ed4fd`, 0.003 ΔE from `--text-accent`. Off-scale at every
    density (color doesn't move with density here), falls back to a harmless untokenized on
    paper theme rather than colliding with anything misleading.
  - **drift** — `border-width: 1px`, exactly `--border-width-hairline`. Identical at every
    combination of both axes, because the token itself never varies.
  - **ok** — `padding: var(--spacing-2)`. Tokenized everywhere, trivially, since it is a
    `var()` rather than a literal.

  Also: the caption under the hero panel still described a captured Salt Design System
  report after the panel became a live inspection of this page's own button, and the hint
  under the Bench section told a reader to hover "with the overlay open" without saying how
  to open it. Both now point at the `Inspect this page` control (click or shortcut)
  explicitly.

## 0.4.1

### Patch Changes

- aed6dc6: Point xray at its own playground in CI, and check what it reports.

  End to end, with nothing mocked: the Vite plugin stamps source locations, the client
  resolves tokens by probing a real browser, the CLI drives Playwright and writes a
  recording, and ten expectations assert the recording says what a working engine would
  say about a page built to be got wrong.

  Properties rather than a committed baseline. A baseline fails on any change whether or
  not it is a regression, and one recorded on a developer's machine can fail in CI for
  reasons unrelated to the code. Each expectation names the regression it catches — two of
  them cover bugs that unit tests missed and the fixtures found: locked spacing values,
  which disappeared while `space` scored as a weak affinity, and axis discovery, which the
  escaped class-name bug corrupted.

  The interesting ones are the properties no unit test can reach: the same CSS class
  resolves to a different token inside a nested density provider, and shadow-root content
  is swept and attributed to the line where the custom element is used rather than to
  where its internals were built.

  Verified by breaking the engine three ways and confirming the right expectations fail —
  disabling axis discovery trips five of the ten, skipping shadow roots trips exactly one.

- a6293d1: Fix a false `locked` verdict on values whose token is pinned by a local override, and
  stop the variant table coming from a different token than the message names.

  Three bugs, one symptom. On the playground, `padding: 20px` inside
  `.override { --salt-spacing-100: 20px }` was reported at high severity as "20px is
  `--salt-spacing-250` at medium only … it renders wrong at high, low, mobile, touch". The
  override pins the token to a literal, so that element renders identically at every
  density and is correct everywhere.

  - **The index cache could not see an override.** Its signature described which tokens
    were in scope, not what they resolved to, so a subtree that _replaced_ a value without
    changing the token count produced a signature identical to the theme's and reused the
    theme's index. Overridable tokens — those declared by any rule that does not apply to
    the whole document — now contribute their values, and a per-element signature cache
    keeps that affordable.
  - **Probing a variant discarded the override.** Values for other variants came from a
    wrapper _inside_ the element carrying the axis owner's classes, which re-declared the
    theme below the override. When a token is overridden between the element and where the
    axis is declared, the variant is now applied to that ancestor instead — falling back to
    `documentElement`, so a page sitting at the base variant still gets probed correctly.
  - **The name and the evidence could disagree.** `variantBreakdown` tried every
    exact-matching token and reported the first that moved, so the token in the message and
    the "renders wrong at …" list could belong to different tokens. It now measures the
    token it names, across every axis, rather than consulting the axis index — which also
    catches tokens that vary only through an indirection, like a spacing scale defined as a
    multiple of a density unit.

  On the playground this corrects two findings from high severity to drift and fixes the
  variant table on eight more; no finding is lost. Restricting the breakdown to the named
  token without measuring turned 19 real locks into drift, so that path is measured
  deliberately. A sweep costs about 20% more.

- 2f0f981: Check the probe-safety invariants in a real browser, in CI.

  These were verified by hand-pasting JavaScript into a console, which is a poor way to
  guard the property the whole tool rests on: it inserts nodes into a live DOM and reads
  computed styles back out. jsdom cannot check it, because the failures are cascade and
  layout failures.

  The test samples the page _at the moment a probe is inserted_, by intercepting
  `appendChild`. That is the only state in which a violation exists — probes live for
  microseconds inside a synchronous call, so an assertion afterwards passes no matter what
  happened. It compares a style and layout signature for every element in the document,
  and allows exactly two windows: structural pseudo-classes among the inspected element's
  own children, and the whole page while a variant class is off an ancestor.

  Verified by breaking it three ways — probes as siblings, disposal skipped, ancestor
  class not restored — and confirming the right assertion fails each time.

  Also documents the cost of putting probes inside the element, which the safety page
  previously left out: for as long as a probe is present, `:last-child` and friends match
  differently among that element's own children.

  `pretest` now builds, so the browser test cannot pass against a stale bundle.

## 0.4.0

### Minor Changes

- cb67189: **Breaking, narrowly:** the `force` prop is gone from `<Xray />`.

  It was the reason the client ended up in production builds. `force` is a runtime
  value, so `NODE_ENV === 'production' && !force` could not fold at build time, and
  `dist/client.mjs` was emitted as a 48,338-byte lazy chunk plus two server files into
  every production build that rendered `<Xray />`. Nothing ever fetched it — it was
  absent from the build manifest — but it was shipped, and the README said it was not
  bundled at all.

  With the guard back to `NODE_ENV` alone, and the `import()` inside the branch rather
  than after an early return, both bundlers emit nothing. Both halves are needed:
  Turbopack drops it either way once the condition folds, webpack only drops it when the
  import sits inside the dead block.

  If you were using `force` to run the overlay on a deployed site, serve `dist/client.js`
  yourself and call `__xrayClient.start()`. That is what this project's own site does,
  and it needs no API here.

  CI now builds `playground-next` on both bundlers and searches the output for strings
  only the client contains, because an unfetched chunk is invisible from the page.

### Patch Changes

- 3d70a94: Check the Next.js fixture into the repo as `playground-next/`, and build it in CI.

  No change to the published package. It is here because the throwaway version of this
  app found three engine bugs that the unit tests did not — escaped class names read as
  axis names, dismissed axes reported as noise, and `space` scoring as a weak affinity —
  and none of them are reachable from a hand-written stylesheet in a test.

  CI now type-checks _and_ builds it. Those are different checks: a wrong
  `outputFileTracingRoot` type-checks perfectly and then stops Turbopack resolving
  `next` at all.

## 0.3.0

### Minor Changes

- 22c91d4: Stop reporting the wrong verdict when an axis moves only a couple of tokens.

  A selector has to move at least three tokens to count as a variant axis, which
  misses a small system's `:root`/`.dark` pair — and a missed axis is worse than a
  gap, because values matching those tokens are reported as constant `drift` rather
  than locked to a variant.

  The threshold stays at three, because nothing in a stylesheet tells a two-token
  dark mode apart from a two-token `.promo` modifier and this tool would rather be
  quiet than wrong. Instead there is now `axisMinTokens` to lower it, and
  `__xray.diagnose().dismissedAxes` to say what the current setting threw away, so
  the trade is visible rather than silent.

  Also: a spacing scale named `--space-100` now explains a padding. It scored a weak
  keyword hit, which can never clear the plausibility bar, so systems using that name
  had every padding reported as untokenised.

- c708366: Add a Next.js integration.

  `withXray(nextConfig)` from `@stevenmckinnon/xray/next` wires up the source
  transform; `<Xray />` from `@stevenmckinnon/xray/next/client` boots the overlay.
  Two pieces because Next has no hook for injecting a script into the document.

  Verified on Next 16.3 with both dev bundlers — Turbopack, which is the default, and
  `next dev --webpack`. Neither piece exists in a production build.

### Patch Changes

- 047adbf: Stop inventing axes from Tailwind's escaped class names.

  Tailwind escapes the punctuation in its variant classes, and the selector parser
  stopped at the backslash — reading `.md\\:ms-4` as a class called `md`, and
  `.hover\\:bg-red-500` as `hover`. Unrelated selectors collapsed into one
  condition, so a page using Tailwind could grow an axis that exists nowhere in its
  stylesheet.

  `diagnose().dismissedAxes` now lists only near misses rather than everything the
  threshold rejected, which on a Tailwind page was dozens of single-token entries.

## 0.2.0

### Minor Changes

- eab196f: Add the `xray record` CLI, for running a sweep in CI.

  ```bash
  xray record http://localhost:5173 --baseline xray.baseline.json
  ```

  Exits `0` when nothing new appeared, `1` when it did, `2` when the sweep could not
  run. Create the baseline with `--update-baseline` and commit it.

  Playwright is an optional peer dependency, needed only by this command — the Vite
  plugin does not pull a browser into anyone's install.

  Findings are compared by file, property, kind, token and value rather than by line
  number, so a baseline survives editing the files it describes.

- c8666af: Add `__xray.record()`: sweep a whole page instead of one element.

  Findings are aggregated by the source location that produced them, so the output
  is a work list per file rather than a pile of DOM nodes. `__xray.report()` renders
  the same data as text.

  Elements are sampled per source location — the fiftieth row of a list is the same
  JSX line as the first — and token resolution is already cached per theme context,
  which is what keeps a full sweep in the tens of milliseconds.

  Also exposes `diffRecordings()` and `diffFails()` for comparing a sweep against a
  committed baseline. Identity is file-level and ignores line numbers, so a baseline
  survives editing the file it describes.

### Patch Changes

- a7a176c: Fix overlay placement.

  The panel now sits next to the element it describes instead of docking to a screen
  edge, and it can no longer run off the bottom of the window — its height is
  measured rather than guessed at.

  Scrolling repositions the panel instead of re-rendering it, so scrolling the page
  no longer discards the panel's own scroll position.

## 0.1.1

### Patch Changes

- f6bcd86: Publish `./client` and `./package.json` in the export map.

  The README tells you to embed `dist/client.js` directly, but the export map did
  not allow resolving it, so `require.resolve('@stevenmckinnon/xray/client')` failed.
  `./package.json` is blocked by default too, which is the usual reason reading a
  dependency's version throws. Both surfaced by consuming the package from the
  marketing site the same way anyone else would.

## 0.1.0

### Minor Changes

- cc7a870: First release.

  A dev-time overlay that maps an element's computed styles back to the design
  tokens they came from, and flags the values that only resolve correctly in the
  variant you happen to be looking at.

  Tokens resolve by probing the browser rather than by evaluating CSS, variant axes
  are discovered from the stylesheet instead of configured, and the cascade is
  modelled so authored values can be told apart from computed ones. Ships a Vite
  plugin and a standalone client bundle for embedding directly.
