/**
 * What `window.__xray` is, for the people who call it.
 *
 * Its own file, and only types: the client is published as a script with no declarations of
 * its own. The class it describes implements it, so the two cannot come apart. What
 * `inspect()` and `diagnose()` return is described here only as far as it is meant to be used.
 */

import type { FormatOptions, Recording } from './recording.js';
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

export interface XrayElementReport {
  tag: string;
  source: string | null;
  findings: {
    prop: string;
    computed: string;
    kind: FindingKind;
    severity: Severity;
    tokens: string[];
    message: string;
  }[];
  warnings: string[];
}

export interface XrayDiagnostics {
  active: boolean;
  rules: number;
  tokensInScope: number;
  enumeratesCustomProperties: boolean;
  axes: { name: string; variants: string[]; tokens: number }[];
  dismissedAxes: { name: string; variants: string[]; tokens: number }[];
  unreadableStylesheets: string[];
  unmodelledScheme: { sheet: string; why: string }[];
  shadowRoots: number;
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
  report(options?: XraySweepOptions & FormatOptions): string;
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
