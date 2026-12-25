/**
 * What `window.__xray` is, for the people who call it.
 *
 * Its own file, and only types: the client is published as a script with no declarations of
 * its own. The class it describes implements it, so nothing here can be missing there, and
 * `test/console-types.browser.test.ts` checks that nothing there is missing here.
 */

import type { FormatOptions, Recording, RecordedIgnore } from './recording.js';
import type { FindingKind, Severity } from './types.js';

export interface XraySweepOptions {
  /** Where to start. Default `document.body`. */
  root?: Element;
  /** Elements to analyse per source location. Default 3. */
  perSource?: number;
  /** Hard cap on the elements visited. Default 2000. */
  maxElements?: number;
  /** Lowest severity to keep. Default `low`, which is everything but `ok`. */
  minSeverity?: Severity;
}

export interface XraySweepAsyncOptions extends XraySweepOptions {
  onProgress?: (done: number, total: number) => void;
  /** The promise rejects with an `AbortError`. */
  signal?: AbortSignal;
  /** How long to work before giving the page a turn, in milliseconds. Default 10. */
  sliceMs?: number;
}

export interface XrayFinding {
  prop: string;
  /** What the browser ended up with. */
  computed: string;
  /** What the author wrote, and where. Null when it could not be traced to a rule. */
  specified: {
    value: string;
    important: boolean;
    origin: 'inline' | 'rule';
    selector: string | null;
    sheetHref: string | null;
    /** The rule has a condition xray cannot evaluate, such as a container query. */
    conditional: boolean;
    /** True when the rule sits in an `@scope`, whose place in the cascade is only approximated. */
    scoped?: boolean;
    /** The shorthand the value came from, when it could not be split. */
    viaShorthand: string | null;
  } | null;
  kind: FindingKind;
  severity: Severity;
  /** Tokens holding exactly this value in the current context. */
  tokens: string[];
  /** The closest token, when none holds exactly this value. */
  nearest: { name: string; value: string; delta: number; unit: 'px' | 'ΔE' } | null;
  /** What the token is in each variant of an axis that changes it. */
  variants: {
    /** The axis, such as `density` or `dark`. */
    axis: string;
    values: { label: string; raw: string; value: string; wrong: boolean; active: boolean; unset: boolean }[];
    /** The variant applied now. */
    active: string | null;
    /** The variants where the hardcoded value would be wrong. */
    wrongIn: string[];
  } | null;
  message: string;
  /**
   * How to write the tokens named here that hold the bare channels of a colour, such as
   * `hsl(var(--primary))`. A token that is not in it is written `var(--name)`.
   */
  usage?: { token: string; code: string }[];
}

/** Why an element is not counted. */
export interface ElementIgnore {
  by: RecordedIgnore['by'];
  /** The one of the `ignore` option that matched. */
  selector: string | null;
  /** What the attribute says, if anything. */
  reason: string | null;
  /** The element that has the attribute or matches: this one, or one it is inside. */
  on: string;
}

export interface XrayElementReport {
  tag: string;
  /** `data-xray-src` on the element itself. */
  source: string | null;
  /** The token context it was analysed in. Only good for comparing with another report's. */
  signature: string;
  findings: XrayFinding[];
  /** How many findings there are of each severity. */
  counts: Record<Severity, number>;
  /** What limits how far to trust this. */
  warnings: string[];
  /** Set when the element is left out of the totals and of `record()`. Its findings are still here. */
  ignored: ElementIgnore | null;
}

export interface XrayDiagnostics {
  active: boolean;
  rules: number;
  tokensInScope: number;
  enumeratesCustomProperties: boolean;
  axes: { name: string; variants: string[]; tokens: number }[];
  /** What looks like an axis and is not checked as one, and why. */
  dismissedAxes: { name: string; variants: string[]; tokens: number; why: string }[];
  unreadableStylesheets: string[];
  unmodelledScheme: { sheet: string; why: string }[];
  shadowRoots: number;
  /** What `data-xray-ignore` and the `ignore` option leave out of the page now. */
  ignored: {
    /** Elements with the attribute or matching a selector. What is inside one is not counted again. */
    elements: number;
    by: RecordedIgnore[];
  };
}

export interface XrayApi {
  /** Whether the overlay is on the page. */
  readonly active: boolean;
  start(): void;
  stop(): void;
  toggle(): void;
  /**
   * Pin the overlay to an element, as clicking it would, starting xray first if need be.
   *
   * An element that is pinned already stays pinned. Does nothing for something that is not an
   * element of this document, or that belongs to xray or to a dev server's own overlay.
   */
  pin(el: Element): void;
  /** Let go of the pinned element. xray stays active. Does nothing when nothing is pinned. */
  unpin(): void;
  /** Analyse one element. Works with the overlay off, as do the rest of these. */
  inspect(el: Element): XrayElementReport;
  record(options?: XraySweepOptions): Recording;
  /** `record()` without blocking the page. */
  recordAsync(options?: XraySweepAsyncOptions): Promise<Recording>;
  /** `record()` as text. */
  report(options?: XraySweepOptions & Pick<FormatOptions, 'perFile'>): string;
  /** What xray can and cannot see on this page. */
  diagnose(): XrayDiagnostics;
  /** Read the stylesheets again, now. */
  refresh(): void;
  /**
   * Say that the stylesheets have changed. While xray is off this costs nothing: they are read
   * the next time something asks. The Vite plugin calls it after a CSS update.
   */
  invalidate(): void;
}
