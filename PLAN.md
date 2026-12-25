# xray: production readiness plan

Conductor plan for taking xray from a working 0.4.2 to a production grade 0.5.0.
Finished 25 Dec 2026: 0.5.0 is on npm and the site runs on it.

## Goal

xray becomes a desirable, production grade tool: fast, a great experience in the
overlay, the CLI and on the site, and shipped to production (npm and
xray-styles.vercel.app).

## Definition of done

1. The overlay is something you would choose to keep open: persistent toolbar, a
   readable panel, keyboard and touch support, a whole page findings view, copyable
   fixes, and no visible jank on a large page.
2. Performance is measured and guarded by a test, not asserted.
3. The CLI fails with messages a person can act on, and can annotate a pull request.
4. The site scores well on performance, accessibility and SEO, works on a phone, and
   its copy follows the house rules.
5. Every existing check still passes: `pnpm typecheck`, `pnpm test` with the browser
   required, `pnpm guard:playground`, both `playground-next` builds, the site build.
6. Released: 0.5.0 on npm, the site deployed from `main` and running that release.

## Baseline (25 Dec 2026, before any change)

- `pnpm typecheck` clean. `pnpm test`: 186 passed (12 files), browser test included.
- Site builds (13 static pages). Home transfers 880 kB over 17 requests.
- Overlay: 420px panel, 11px text, fading banner, mouse only, no keyboard navigation,
  no page level view, no copy, no colour swatches, tokens truncated at four.
- CLI: a refused connection prints a raw Playwright call log. No `--version`, no
  machine readable output.
- Engine: media conditions are evaluated as they are now, so a design system themed
  with `@media (prefers-color-scheme)` has no axis and its values read as `drift`.

## Constraints (inherited by every worker)

- pnpm only. Root is a workspace (`.`, `playground`, `playground-next`); `site/` is
  deliberately outside it and installs the published package with
  `pnpm install --frozen-lockfile --ignore-workspace`.
- Two rules of the engine: never break the host app, never report something xray is
  not sure about. `test/probe-safety.browser.test.ts` guards the first.
- Public API stays compatible: plugin options, `<Xray />` props, `__xray.*`, the CLI
  flags and exit codes, the recording JSON (`RECORDING_VERSION`, `kind` values).
- Neither integration may reach a production build (`playground-next` asserts this).
- Site fixtures are load bearing: `.btn-forked` and the four verdict specimens keep
  their hardcoded values and their verdicts; token names stay semantic.
- Copy: no em-dashes in shipping copy (UI strings, CLI output, site, README). UK
  English in prose and display labels. Identifiers and JSON values do not change.
- Accessibility is measured: contrast ratios computed, reduced motion respected,
  keyboard operable, mobile inputs at 16px or more.
- Design: cohesive and restrained. Subtraction over effects. No decorative icon
  chips, filler subtitles or templated patterns.
- No new runtime dependencies without the conductor's say so.
- Local browser: the repo pins Playwright 1.62.1; run with
  `PLAYWRIGHT_BROWSERS_PATH=/tmp/claude-0/s/381521670677/scratchpad/pw`.

## Tasks

Status: pending, running, review, done, blocked.

| ID | Task | Owns | Depends on | Status |
|----|------|------|------------|--------|
| T1 | Overlay v2: toolbar, panel, interaction | `src/client/overlay.ts`, `src/client/index.ts`, `src/client/placement.ts`, `src/client/ui/**`, their tests | none | done |
| T2 | Engine performance and resilience | `src/client/{analyse,tokens,cssom,record,affinity,color}.ts`, their tests, `scripts/bench*` | none | done |
| T3 | CLI polish | `src/cli/**`, `src/shared/recording.ts`, their tests | none | done |
| T4 | Site quality: performance, a11y, SEO, mobile, copy | `site/**` | none | done |
| T11 | Site design, layout and copy rethink | `site/**` | T4 | done |
| T5 | Page findings view in the overlay | overlay files, `src/client/index.ts` | T1, T2 | done |
| T6 | `prefers-color-scheme` and `light-dark()` as an axis | `src/client/{tokens,cssom,analyse}.ts` | T2 | done |
| T7 | Docs for 0.5.0: README, contributing notes, site docs, package metadata, changeset | `README.md`, `CONTRIBUTING.md`, `package.json`, `.changeset/**`, `site/content/**`, `src/index.ts`, `src/next/**`, `src/cli/**` (strings only) | T1 to T6 | done |
| T12 | Polish found in review: token names, tooling hosts on hover, phone toolbar | `src/client/affinity.ts`, `src/client/index.ts`, `src/client/ui/**`, their tests | T5, T6 | done |
| T13 | Fixes before release, found by T7 and T12 | `src/cli/**`, engine tie-break, `release.yml`, site code blocks and sample data | T7, T12 | done |
| T14 | Engine fixes from the review (three workers: variant swap, axis discovery, cascade and values) | `src/client/{tokens,cssom,analyse,color,affinity,scheme,record}.ts`, their tests | review | merged; one follow-up running (scroll restore on pages with size containers) |
| T15 | Overlay and integration fixes from the review (three workers: integrations, overlay host, overlay events) | `src/index.ts`, `src/plugin/**`, `src/next/**`, `src/client/{index,overlay,placement}.ts`, `src/client/ui/**`, their tests | review | merged; one follow-up running (a flaky test and a repeated announcement) |
| T16 | CLI, packaging and site fixes from the review (two workers) | `src/cli/**`, `src/shared/recording.ts`, `package.json`, `playground/package.json`, `site/src/**` | review | done, plus one worker on the Next 15.0 to 15.2 config key |
| T17 | Final docs and changeset pass after the fix round | `README.md`, `site/content/**`, `.changeset/**` | T14, T15, T16 | done |
| T18 | Fixes from the confirmation review of the fix round (E4: component variants read by a child are not a theme, library hooks are not missing tokens; E5: exact matches with neutrally named tokens, Tailwind v3 channel tokens, rounded values; overlay: theme chips on a page in its light state, phone toolbar against the visible viewport, totals never claim a clean page from a partial scan) | `src/client/**`, tests | T14 to T17 | The reviewer's reproductions give the right verdicts in both directions; guard holds; site has zero findings outside specimens; full suite green | done |
| T19 | Fixes from the reviewer's second pass: deliberate dark sections (an always-dark footer or code block) are not locked in either theme; `data-xray-ignore` and an `ignore` option for values that are deliberate; the toolbar settles on the site's home page; docs follow; the reviewer says release | `src/client/{analyse,affinity}.ts` (E5); options, `record.ts`, CLI, one panel line (E4); `src/client/overlay.ts`, `ui/*`, `site/src` (U3); docs (T17) | T18 | done |
| T8 | Independent review of the whole diff (three reviewers by area), then the pull request, merge and release of 0.5.0 | none (review) | T7, T12 | done: pull request #30 merged after three review passes; #31 fixed a test that stopped the release job; release pull request #32 merged; 0.5.0 published 25 Dec 2026 |
| T9 | After publish: the site's dependency bump lands and the site builds on 0.5.0 | none | T8 released | done: the release job bumped the site to ^0.5.0 and Vercel deployed it to production |
| T10 | Production verification: npm version, live site, overlay on the live site | none | T9 | done, with one limit: see Outstanding |

### T1 Overlay v2

Acceptance criteria:

1. A persistent toolbar is visible for as long as xray is active, replaces the fading
   banner, shows state (inspecting or pinned), the exit shortcut and a close button,
   and never overlaps the panel.
2. Panel: text at 12px or larger; every text and control colour pair measures 4.5:1
   or better; width is `min(420px, 100vw - 24px)`; findings are ordered worst first;
   `ok` findings collapse into one disclosure; colour values show a swatch; every
   candidate token is reachable (no dead "+73").
3. Each finding with a best matching token has a copy control that puts
   `var(--token)` on the clipboard and confirms it visibly.
4. Pinning is visible (panel and outline both change), a pinned panel has a close
   control, clicking another element while pinned pins that element, and `Esc`
   unpins then exits.
5. Keyboard: with an element pinned, arrow keys move to parent, first child and
   siblings; every control is a real button with an accessible name and a visible
   focus ring; `Tab` reaches the panel.
6. Touch and pen: tapping an element inspects and pins it; under 480px the panel is a
   bottom sheet that scrolls internally and does not cover the tapped element when
   it can avoid it.
7. `prefers-reduced-motion: reduce` removes all overlay transitions.
8. The source link opens the editor on Vite and Next dev servers, and otherwise
   copies the path, saying which happened.
9. Hovering the same element twice does not re-analyse; the report cache is dropped
   on refresh and on an axis flip.
10. New browser tests cover 1, 3, 4, 5, 6 and 7. All existing checks pass.
    `__xray` API unchanged. No em-dashes in UI strings; UK spelling in labels.

### T2 Engine performance and resilience

Acceptance criteria:

1. A reproducible benchmark fixture (about 3,000 elements, 1,500 tokens, two axes)
   and a script that prints refresh time, inspect p50 and p95, and sweep time.
2. Before and after numbers reported. No metric regresses.
3. Warm `inspect()` p95 on the fixture is at most 8 ms in local headless Chromium,
   or the worker shows with a profile why not and what the floor is.
4. `recordPageAsync` exported from `record.ts`: same result as `recordPage`, yields
   to the main thread so no slice exceeds 50 ms, reports progress, honours an
   `AbortSignal`.
5. A browser test enforces 3 and 4 with margins loose enough for CI.
6. Hostile CSS never throws: invalid selectors, `@container`, `@scope`, `@property`,
   nesting, `:has()`, `color-mix()`, `light-dark()`, relative colour syntax, empty
   and detached elements. Each has a test.
7. All existing checks pass. Verdicts on the playground are unchanged
   (`pnpm guard:playground`). Message strings carry no em-dashes.

### T3 CLI polish

Acceptance criteria:

1. `--version` and `-v` print the package version.
2. Unreachable URL, timeout, missing browser binary and missing Playwright each
   produce a one or two line message saying what to do, with no Playwright call
   log, and exit 2.
3. `--format text|json|github`. `json` prints only JSON on stdout. `github` emits
   workflow annotations with file, line and column for the findings that fail.
4. Colour when stdout is a TTY; none when piped; `NO_COLOR` and `FORCE_COLOR`
   honoured.
5. A truncated list says how to see the rest.
6. Existing flags, defaults and exit codes are unchanged, and unit tests cover 1 to 5.
7. No em-dashes in output; display labels in UK spelling; JSON `kind` unchanged.

### T4 Site quality

Acceptance criteria:

1. Lighthouse (mobile) on the static export, home and one docs page: performance 90
   or more, accessibility 100, best practices 95 or more, SEO 100. Before and after
   reported.
2. Every text colour pair in both themes measures WCAG AA; visible focus on every
   control; skip link; landmarks and heading order correct; reduced motion respected.
3. No horizontal scroll and no clipped content from 320px to 1440px.
4. Metadata: `metadataBase`, canonical, Open Graph and Twitter image, per page titles
   and descriptions, `sitemap.xml`, `robots.txt`, a designed 404.
5. No em-dashes in landing page or docs copy (the generated changelog is exempt). UK
   English.
6. `.btn-forked` still reports five locked findings at blueprint and regular, and
   each verdict specimen still yields its stated verdict, checked against the engine.
7. `pnpm typecheck` and `pnpm build` pass in `site/`. `site/README.md` is accurate.
8. Before and after screenshots at 390px and 1440px for the conductor to review.

### T11 Site design, layout and copy rethink

Acceptance criteria:

1. A written critique of the current landing page and docs shell, and the direction
   chosen in response, before any code.
2. The landing page tells one story in order: what is wrong, proof on this page,
   what xray reports, how to install. Every section earns its place or goes.
3. Copy rewritten to the house rules and read aloud clean: no filler, no restated
   headings, no em-dashes, UK English.
4. One signature interaction (the page inspecting itself), not several tricks.
5. Mobile is designed, not reflowed: the hero works at 390px without a 600px panel
   pushing everything else below the fold.
6. Every T4 criterion still holds: Lighthouse thresholds, contrast table, no
   overflow, fixtures and their verdicts, metadata.
7. Before and after renders at 390px and 1440px, both themes.

### T5 Page findings view

Acceptance criteria:

1. The toolbar shows the page totals by severity, computed with the async sweep so
   opening xray never blocks input.
2. A findings list groups by source location, worst first; choosing an entry scrolls
   to the element and pins it.
3. The list is keyboard operable and updates after a refresh or an axis flip.
4. `__xray.recordAsync()` is exposed and documented in the type.
5. Browser tests cover 1 to 3. All existing checks pass.

### T6 Colour scheme axis

Acceptance criteria:

1. Tokens that differ under `@media (prefers-color-scheme)` or use `light-dark()`
   produce a `scheme` axis with `light` and `dark`, and literals equal to such a
   token are reported as locked with both values shown.
2. Values for the scheme not in effect are resolved by the browser, never guessed.
3. If the full axis cannot be made sound, the fallback is a `diagnose()` field and a
   panel warning that say the page themes by media query and xray cannot see it.
4. Unit and browser tests for the new behaviour. No existing verdict changes.

### T7 Docs for 0.5.0

1. README and the site docs describe what 0.5.0 does: the toolbar, pinning, touch,
   page totals and findings list, the scheme axis, `recordAsync`, the CLI flags and
   output formats, and an honest list of limits.
2. Every command, flag, option and number in the docs is checked against the code.
3. `package.json` homepage points at the site; a minor changeset describes the
   release; `CONTRIBUTING.md` matches the checks that exist.
4. No em-dashes in shipping copy, including strings the package prints.

### T14 Engine fixes from the review

The engine review said do not release, with four blockers, all reproduced by the
conductor. Criteria:

1. Opening xray, `inspect()` and `record()` never move the page's scroll position.
2. Sweep time is linear when elements have their own rule for the other theme
   (`bg-white dark:bg-…`): 800 such cards within a small multiple of the plain case.
3. `html.dark`, `:root.dark` and `:root[data-theme=dark]` themes give locked for a
   hardcoded value with the page in its default theme.
4. `lab()` and `lch()` colours are read, so Next 16 Turbopack with `oklch()` tokens works.
5. The majors: shorthand over longhand, logical properties, `!important` across
   layers, component variants mistaken for a theme, merged axes, `:not(.dark)`
   themes, `axes: [['dark']]`, on-colour names, Tailwind v3 colours, near-miss
   plausibility, form controls named `attributes` or `style`, large attributes.
6. Every verdict change on the playground is listed and argued; the guard holds.

### T15 Overlay and integration fixes from the review

The overlay review found two blockers that are already in the published version.

1. xray loads when Vite has a `base`.
2. The source stamp only touches HTML and SVG elements, so React Three Fiber apps render.
3. The overlay survives the page replacing `<body>`, works over a modal dialog, and is
   placed correctly with `transform`, `filter`, `contain` or `zoom` on the page.
4. On right-to-left pages token names read correctly.
5. Esc in xray does not close the page's own dialogs; page capture listeners do not
   receive blocked clicks; double-click and right-click are blocked; disabled controls
   can be pinned; scripted clicks pass through.
6. A page that keeps changing stops being rescanned; touch targets are 44px.

### T16 CLI, packaging and site fixes from the review

The packaging review installed the tarball into fresh apps. Criteria:

1. `npm install -D @stevenmckinnon/xray` works in a new Vite app (Vite 8 in the peer
   range, and the playground runs on it so the claim is tested).
2. `withXray(nextConfig)` type-checks with a config typed as `NextConfig` (handled by
   the integrations worker in T15, listed here because the packaging review found it).
3. An HTTP error page exits 2 and never becomes a baseline; `record` cannot hang; a
   corrupt baseline gives a plain message.
4. On a phone with the 0.4.2 client, a visitor to the site can always stop inspecting.
5. Code samples are not cut off, the copy button does not cover text, axe is clean.

### T17 Final docs and changeset pass

Every limit or behaviour the fix round changed is reflected in the README, the docs
and the changeset; the changeset's closing line is true; the README's figures (client
size, sweep speed, the Salt sample) are re-measured.

### T13 Fixes before release

1. `xray record` uses the page's own client and options when the app loads one,
   even if it arrives late (Next with webpack), so a baseline is the same every run.
2. A sweep cut short by the element cap says so and never reports findings as fixed.
3. When two tokens are equally near a value, the one named is the same every run.
4. The release workflow runs the browser tests before publishing.
5. Site: blank lines in code blocks keep their height; the docs index sample is
   recaptured; small stale copy fixed.

### T12 Polish found in review

1. Colour tokens with common short names (`--bg`, `--fg`, `--color-bg`) are
   recognised for the property they are named for, so a hardcoded value that breaks
   another theme is locked, not low drift. No playground or site verdict changes.
2. Hovering or stepping onto a dev server's own host (Next portal and similar)
   selects nothing, with a test.
3. On a 390px phone the toolbar's counts and chevron sit on one line when they fit.

## Delivery

1. One pull request with the package and the site. Merge to `main` when CI is green.
   The site deploys from `main` and works with the published 0.4.2 client.
2. CI opens the release PR. Merging it publishes 0.5.0 and bumps the site's
   dependency, which redeploys the site on the new client.
3. Verify production: npm version, live site, overlay on the live site.

## Decisions

| Date | Decision | Why |
|------|----------|-----|
| 25 Dec | Workers run on the `opus` model in isolated git worktrees and commit locally; the conductor squash merges each accepted task. | The request named Opus 5.5, which is not an available model here; `opus` is the closest. Worktrees stop concurrent builds racing on `dist/`. |
| 25 Dec | Two pull requests rather than one. | The site installs the published package, so site work that needs 0.5.0 cannot be verified until 0.5.0 exists. |
| 25 Dec | Minor bump to 0.5.0, not 1.0.0. | New features, compatible API. Calling it 1.0 is a statement for Steve to make. |
| 25 Dec | Display labels move to UK spelling ("untokenised"); JSON `kind` values do not. | The prose already uses UK spelling; the JSON is an API. |
| 25 Dec | Client bundle stays unminified. | It runs in someone else's dev server, where a readable stack trace matters more than bytes. |
| 25 Dec | ~~Site keeps its blueprint identity; this pass fixes quality rather than rebranding.~~ Superseded the same day. | Steve widened the scope: the site's design, layout and copy may be rethought. |
| 25 Dec | The rethink is its own task (T11) after T4, not a change to T4 mid-flight. | T4 lays measurable foundations (metadata, performance, contrast, copy rules); a redesign on top of a finished baseline is easier to review than a moving one. Renders go to Steve before production. |
| 25 Dec | Wider framework support (SvelteKit, Astro, Nuxt, plain webpack) is out of scope and listed as outstanding. | Each needs its own injection path and fixture; not safe to bolt on inside this job. |
| 25 Dec | One pull request, not two. | The redesigned site feature-detects the client and was verified against both the published 0.4.2 and the 0.5.0 build, so it no longer has to wait for the publish. One PR keeps all work on the pushed branch and removes a hand-over step. The release bot still bumps the site's dependency after publish. |
| 25 Dec | Counts are by verdict, not by severity, everywhere. | A missing token is not off-scale and an untokenised value is not drift. The CLI already worded its totals by verdict; the overlay now matches. |
| 25 Dec | Near misses need a token named for the property; a rule's own variables and viewport-sized tokens are never candidates. | Found by comparing old and new engine on 2,223 real elements. All three were producing confident findings from coincidences, against the rule that xray never reports what it is not sure of. |
| 25 Dec | The site must pass its own tool. | Visitors are invited to inspect any element, and the new engine sees Tailwind arbitrary values the old one could not. |
| 25 Dec | A value the page already overrides correctly for the other theme is drift, not locked. | The browser is asked what the element renders in the other variant. Reporting it as broken was a false positive on any page that hand-rolls a second theme. |
| 25 Dec | T9 folded into T7 and T12 added. | With one pull request the site docs can be written with the README. T12 collects three small defects found while verifying T5, T6 and T11, one of them older than this job (`--bg` and `--fg` were not recognised as colour token names). |
| 25 Dec | Review by three independent reviewers, by area, run while the last fixes were in flight. | 13,000 changed lines is too much for one reviewer to cover with reproductions. It paid off: six blockers, two of them regressions from this job. |
| 25 Dec | A value the page sets by its own rule for the other variant is never locked, even when it differs from the token. Supersedes the stricter reading from earlier today. | `bg-white dark:bg-zinc-900` is an author handling dark with a colour of their choosing. xray cannot know it is wrong, so it must not say so at high severity. It is drift, and the message says what the page sets there. |
| 25 Dec | Fix the review's pre-existing defects too, not only the regressions. | Several make the product silently do nothing on headline setups (Next 16 Turbopack with `oklch()` tokens, `html.dark` themes, a Vite `base`), and one blanks React Three Fiber apps. Shipping 0.5.0 as production grade with those known would not meet the definition of done. |
| 25 Dec | The overlay's host hangs off `<html>` and draws in the top layer; while a modal, popover or fullscreen element is open it moves inside it. | A host on `<body>` is moved by the page's transforms, lost when the page replaces `<body>`, and inert under a modal. The cost, documented: inside a dialog the host is its last child. |
| 25 Dec | xray ignores events the page makes itself (`isTrusted` false) and blocks real ones from `window` capture. `__xray.pin(el)` becomes public API. | A scripted `button.click()` must still work while xray is open. The site's demo used synthetic clicks to pin, so it needed a real method. |
| 25 Dec | An HTTP status of 400 or above exits 2, with `--allow-http-errors` to opt out. | A 500 page that passes CI with a list of fixed findings is the worst kind of green. This changes behaviour for anyone sweeping an error page on purpose, so the changeset says so. |
| 25 Dec | A sweep cut short exits 0 with a warning when nothing new was seen, and refuses to write a baseline. | Failing would break existing CI on every page over the cap; staying silent reported false fixes. |
| 25 Dec | Vite 8 joins the peer range, and the playground runs on it while the root stays on 7. | The first command in the README failed in a new Vite app. Two majors are now exercised by the guard and the tests. |
| 25 Dec | Where seeing another variant could move a scrolled page (size containers), xray restores the scroll position in the same task rather than holding back. Holding back stays only where a restore cannot be exact. | Measured: holding back turned locked findings into low drift on scrolled pages with an `html.dark` theme and a container query, which is an ordinary setup. One scroll event at an unchanged position is the lesser cost. |
| 25 Dec | Source maps are not shipped. | They pointed at `src/`, which is not in the tarball. The client is unminified, so traces stay readable. |
| 25 Dec | A second independent review of the fix round, on real apps built from the packed tarball, before the pull request. Its verdict was do not release yet, and I hold the release for it. | It found one false locked verdict that is worse than 0.4.2 (a callout's variants taken for a theme) and that most hardcoded colours on a shadcn app were reported as low drift. Both are central to what the product claims. |
| 25 Dec | Scroll listeners attach on first use and come off on `stop()`, never at load. | The safety page promises one listener while inactive. A worker's first version registered them at load; sent back. |
| 25 Dec | When the evidence for a theme is mixed there is no axis; a theme with a name xray cannot recognise, scoped below the root, needs the `axes` option. | A wrongly made axis puts a false locked verdict on every hardcoded value in a component. A wrongly dismissed one loses findings the user can get back with one option. |
| 25 Dec | A token whose name says nothing about a property (`--primary`, `--muted`) can lock a hardcoded colour when every such token with that value changes in the other variant. Names for something else still cannot (`color: #fff` and `--background`). | On a shadcn app nearly every hardcoded colour was reported as low drift, which is what the product exists to catch. The earlier rule against accidental matches treated a neutral name like a contradicting one. |
| 25 Dec | Bare-channel colour tokens (`--background: 0 0% 100%`) are understood from how the page's own CSS wraps them, never from the shape of the value. | The Tailwind 3 era shadcn format is in a very large number of apps and nothing on them could be locked. Guessing from the shape would misread plain number lists. |
| 25 Dec | A hardcoded colour gets the same verdict whichever variant the page is showing. Lengths do not: they keep their verdict and gain a remark. | Flipping to dark is how a developer looks for breakage, and at that moment the panel said nothing to fix. For lengths, full symmetry gave a false locked heading on the playground in its default state, because a length matches some other density's token by chance too often. |
| 25 Dec | Exit puts back a theme or density switched in the panel, unless the page has changed it since. | Leaving nothing behind is the first rule. The README said the opposite; it follows the code now. |
| 25 Dec | `site/vercel.json` sets the install command with `--ignore-workspace`. | Vercel's default install, run from `site/`, installs the workspace root, so the site had no Next. Production only built from a restored cache; every preview of a new branch failed, and `main` would have once its cache expired. |
| 25 Dec | Release held a second time. The reviewer's second pass found deliberately dark sections reported as locked (0 high in 0.4.2 on a Tailwind 3 shadcn page, 7 in light and 12 in dark now); I reproduced it. | A false locked verdict is the worst error xray can make, and these came from this release's own additions. |
| 25 Dec | Surface rule: a text or border colour on a hardcoded background is judged with that background, and is locked only if the background is. | The pair is constant in every theme, so nothing a theme does can break it. Reporting the text of a dark card as locked while its background is drift is backwards advice. |
| 25 Dec | Base rule: a colour that equals a changing token only in a non-default variant is not locked, in either view; it is reported as low with the token named. Equal to the default variant's token: locked in both views, as before. Axes with no default variant are unchanged. | Values copied from the theme an app is written in are the mistake xray exists for. Values that look like the other theme were chosen, and xray cannot tell an always-dark footer from an error. Cost: a component hardcoded to dark values in a light-first app is no longer high. |
| 25 Dec | Add `data-xray-ignore` and an `ignore` option now, not later. Ignored elements are counted and reported, never silent. | A white QR code cannot be told from an untokenised card. Without an opt-out the baseline is the only escape and each new one fails CI. |
| 25 Dec | On the scheme axis the base theme is the scheme the tokens describe outside any condition, decided per axis by a majority of its tokens. No majority, no base. | Tailwind's default dark mode switches on `prefers-color-scheme`. Without a base there, the always-dark footer was still locked on those apps. |
| 25 Dec | A page that changes its content gets up to five scans from xray itself before Rescan is offered. Content used to wait for the button at once. | On xray's own site the page changes a label when xray starts, so the first thing a visitor saw was "may be out of date". The limit of five and the growing waits already existed for style changes. |
| 25 Dec | The surface rule applies only to opaque surfaces. White text on a picture stays drift. | The reviewer's third look: dark text on a see-through tint was locked in 0.4.2 and had become low, with a message that was false. A hero image with white text is deliberate far more often than not, and xray cannot see the picture. |
| 25 Dec | Fix the escaped `#` class miss before release although 0.4.2 has it too. | `bg-[#ffffff]` is probably the commonest way a Tailwind app hardcodes a colour, and the panel said "Nothing to fix". Upgrading users will see new findings; the changeset says so. |
| 25 Dec | Release after the third review pass without a fourth. | The reviewer's verdict was: fix the escaped class and the tint, rerun the counts, then release. I reran their pages and my own on the final build; counts hold and both fixes are covered by tests. |
| 25 Dec | Fix the tarball test in its own pull request (#31) instead of pinning npm in the release job. | The release job installs the newest npm for trusted publishing, now npm 12, which prints `npm pack --json` as an object where npm 10 and 11 print a list. The test from #30 read the list form, so the job failed before publishing. Reading both shapes keeps the job on the newest npm, which publishing needs. |

## Outstanding

- Wider framework support: Astro, SvelteKit, Nuxt, Remix, and plain webpack or Rspack.
- Only run in Chromium. Firefox and Safari are not tested, including the overlay's `z-index` fallback for browsers without the Popover API.
- Vite 5 and 6 are claimed and not run in CI, which covers 7 and 8. CI runs Next 16.3 only; 15.0 to 15.3, 15.5, 16.0 and 16.5 were run by hand.
- Source links are stamped relative to the Vite root, while Vite's open-in-editor resolves from the working directory. `vite some-folder` gives links that do not open.
- Next has no HMR hook like Vite's, so a console `inspect()` can be stale after a CSS edit while xray is off.
- xray cannot see inside iframes or closed shadow roots.
- Pinch zoom is tested by emulation in Chromium and not on a phone. Real screen readers are not tested.
- With `"moduleResolution": "node"`, TypeScript does not find the types of the `next`, `next/client` and `client` exports.
- On a page with size containers or anchors, a scroller inside a closed shadow root can lose its place.
- A theme with a name xray cannot recognise, on an element below `<body>`, needs the `axes` option. `.light` and `.dark` as a component's modifiers, with generic token names, can still look like a theme.
- Channel tokens are only recognised from the document's readable stylesheets, not from shadow roots, cross-origin sheets or `style` attributes.
- Where an app also emits a fixed palette token of the same value (Tailwind 4's `--color-neutral-100` beside `--muted`), a hardcoded value is drift naming both.
- Deliberate colours cannot be told from forgotten ones, so they need `data-xray-ignore`. A component hardcoded to dark values in a light-first app is drift, not locked, unless it leaves text unreadable.
- `.ocean.app`, with no theme word and the theme written first, picks the wrong class. `axes` fixes it.
- On a page that sets the same tokens by `prefers-color-scheme: dark` and by `.dark`, only the class is an axis. With the system in dark and no class set, a card hardcoded to the light values is not locked. `xray record` always runs with a light system and has no option for it.
- Lengths are not judged from the other variant, and off-scale depends on the variant the page is in.
- A setting a package leaves unset is only recognised under Vite in development or from a CDN link. In a bundled or inlined stylesheet, such as MUI's and Radix's hooks, it is high.
- Readability is only checked between a hardcoded colour that is a token somewhere and a token. A light SVG `fill` that vanishes on a light page is low, a box in a colour that is no token with token text on it is not judged, and placeholders are not looked at.
- The surface rule does not consider `filter` or `mask`.
- The docs pages still show findings from Fumadocs' own styles; only the landing page is held to zero.
- Production was checked from outside a browser. This session's network cannot reach xray-styles.vercel.app, so the live home page was read through Vercel, and the site was rebuilt here from `main` with the published 0.5.0 and run through the same checks as before. Nobody has clicked through the live site.
- CI and the release job run different npm versions (the one with Node 22, and the newest). A test that shells out to npm can pass in one and fail in the other, as #31 showed.
- The first `inspect()` after a refresh takes about 60 ms on the bench page, up from 30 to 46 ms two rounds before release. Not looked into.
- `PanelView.tsx` in the docs draws the panel by hand and does not show the match or wrong labels. `site/src/data/report.json` is from an earlier build.
- The workers ran on Opus, because Opus 5.5 was not available to this session. Some bench figures are the workers' own measurements.
