---
'@stevenmckinnon/xray': minor
---

A new overlay, a view of the whole page, a colour scheme axis, and a CLI made for pull requests.

**Overlay**

- A toolbar stays on screen while xray is active, with the page's findings counted by verdict and an Exit button.
- The totals open a list grouped by source location, worst first. Choosing an entry scrolls to the element and pins it.
- Click to pin an element, step through the DOM with the arrow keys, and press Esc to go back a step.
- Tap to inspect on a touch screen. On a narrow screen the panel is a sheet.
- Copy puts `var(--token)` on the clipboard, and every token with the same value can be reached.

**Engine**

- Pages themed by `prefers-color-scheme` or `light-dark()` get a `scheme` axis, and the panel can switch the page between light and dark. `__xray.diagnose().unmodelledScheme` lists stylesheets it could not follow.
- `__xray.recordAsync()` makes the same recording as `record()` without blocking the page. It reports progress and takes an `AbortSignal`.
- Sweeping a 3,000 element page is about eight times faster.
- CSS nesting, `@scope`, `@layer` order and escaped Tailwind class names are read correctly. Rules in a container query are checked against what the browser computed.
- Fewer false positives: `var(--a, var(--b))` is tokenised when `--b` is in scope, a value your CSS already overrides for the other theme is drift and not locked, and coincidental matches are no longer suggested.
- Sweeps skip what dev servers add to the page.

**CLI**

- `--format json` and `--format github`, which annotates the lines of a pull request.
- Failures say what to do in one or two lines. `--debug` prints the full error.
- `--full` lists every finding. Output is coloured at a terminal, and `NO_COLOR` and `FORCE_COLOR` are honoured.
- `--version` prints the version.

Options, exit codes and the recording format have not changed. Baselines from 0.4 still load, but some verdicts are different, so review the first comparison and record the baseline again.
