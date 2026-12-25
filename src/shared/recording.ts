/**
 * The shape of a swept page, and what it means to compare two of them.
 *
 * The overlay answers "what is wrong with this element". A recording answers
 * "what is wrong with this app, and is it getting worse" — which is the question
 * CI can act on. Everything here is pure and DOM-free: the browser produces a
 * recording, node reads it back, and both need the same notion of identity.
 */

import { roundColors } from './round-colors.js';
import { atLeast, severityRank, type FindingKind, type Severity } from './types.js';

/** Bumped when the on-disk shape changes in a way a diff cannot bridge. */
export const RECORDING_VERSION = 1;

export interface RecordedFinding {
  /** Source location, from `data-xray-src`. Null when nothing in the tree carried one. */
  file: string | null;
  line: number | null;
  column: number | null;
  /**
   * False when the location came from an ancestor rather than the element itself
   * — a third-party component's internal node, whose nearest actionable line is
   * where you used the component.
   */
  exact: boolean;
  prop: string;
  kind: FindingKind;
  severity: Severity;
  /** What the browser ended up with. */
  computed: string;
  /** What the author wrote, when we could recover it. */
  authored: string | null;
  /**
   * A token this value *equals*. Null when nothing matches exactly.
   *
   * Kept separate from `nearest` on purpose. Folding the two together made the
   * report claim `is --primary` about a value that merely sat near it, which is
   * the opposite of what an off-scale finding means.
   */
  token: string | null;
  /** The closest token when the value is not exactly one. */
  nearest: { name: string; delta: number; unit: 'px' | 'ΔE' } | null;
  /** The axis the value is locked to, e.g. `density`. */
  axis: string | null;
  /** Variants where the hardcoded value would be wrong. */
  wrongIn: string[];
  message: string;
  /** How many analysed elements produced this same finding. */
  elements: number;
  /** One element that produced it, e.g. `button.hand-button`. */
  example: string;
}

/** Elements left out of a sweep for the same reason, from the same place. */
export interface RecordedIgnore {
  /** How they were marked: with the attribute, or by a selector in the options. */
  by: 'data-xray-ignore' | 'ignore option';
  /** The selector, for the option. */
  selector: string | null;
  /** What the attribute says, if anything. */
  reason: string | null;
  file: string | null;
  line: number | null;
  /** The first of them, e.g. `div.qr`. */
  example: string;
  elements: number;
}

export interface Recording {
  version: number;
  url: string;
  createdAt: string;
  axes: { name: string; variants: string[]; active: string | null }[];
  scanned: {
    /** Elements in the tree, before sampling. */
    elements: number;
    /** Elements actually analysed. */
    analysed: number;
    /** Distinct source locations seen. */
    locations: number;
    /** True when the element cap cut the sweep short. */
    truncated: boolean;
    durationMs: number;
  };
  findings: RecordedFinding[];
  totals: Record<Severity, number>;
  warnings: string[];
  /**
   * Whose client did the sweep: the page's own, with the options the app gave it, or the
   * one `xray record` brought, with the defaults. Written by the command only, so it is
   * missing from recordings made in the browser and from those written by 0.4.
   */
  client?: 'page' | 'injected';
  /** What was left out as deliberate. Missing when nothing was. */
  ignored?: {
    /** Elements marked, each with everything inside it, which is not counted separately. */
    elements: number;
    by: RecordedIgnore[];
    /**
     * Source files that something left out came from, and null for anything with no source.
     * A comparison needs them to know what it cannot call fixed.
     */
    files: (string | null)[];
  };
}

/**
 * What makes two findings "the same finding" across runs.
 *
 * Deliberately excludes line and column. A baseline keyed on line numbers goes
 * stale the moment anyone adds an import, and a diff that reports every finding
 * in a reformatted file as both removed and added is a diff nobody reads. File,
 * property, kind, token and value is specific enough to be meaningful and stable
 * enough to survive editing — the line still travels in the finding, as the place
 * to look rather than as part of its name.
 *
 * `computed` is the browser's text to the last digit. Rounding is for showing it, and
 * doing it here would make every such finding in an existing baseline look new.
 */
export function findingIdentity(finding: RecordedFinding): string {
  return [
    finding.file ?? '<unattributed>',
    finding.prop,
    finding.kind,
    finding.token ?? '',
    finding.computed,
  ].join('|');
}

interface FieldType {
  is: (value: unknown) => boolean;
  name: string;
}
const TEXT: FieldType = { is: (value) => typeof value === 'string', name: 'text' };
const NUMBER: FieldType = { is: (value) => typeof value === 'number', name: 'a number' };
const orNull = ({ is, name }: FieldType): FieldType => ({
  is: (value) => value === null || is(value),
  name: `${name} or null`,
});

/** What a comparison reads from a finding: its identity, how far it spread, and where it is. */
const COMPARED = {
  file: orNull(TEXT),
  line: orNull(NUMBER),
  prop: TEXT,
  kind: TEXT,
  token: orNull(TEXT),
  computed: TEXT,
  elements: NUMBER,
} satisfies Partial<Record<keyof RecordedFinding, FieldType>>;

/** What stops these findings, read back from a file, from being compared. Null when nothing does. */
export function findingsProblem(findings: unknown[]): string | null {
  for (const [index, finding] of findings.entries()) {
    const which = `finding ${index + 1}`;
    if (typeof finding !== 'object' || finding === null || Array.isArray(finding)) {
      return `${which} is not an object`;
    }
    for (const [field, { is, name }] of Object.entries(COMPARED)) {
      const value = (finding as Record<string, unknown>)[field];
      if (value === undefined) return `${which} has no \`${field}\``;
      if (!is(value)) return `${which} has the wrong type for \`${field}\`, which must be ${name}`;
    }
  }
  return null;
}

export interface RecordingDiff {
  /** True when the element cap cut the current sweep short. */
  truncated: boolean;
  added: RecordedFinding[];
  /** Always empty when `truncated`: a finding that was not reached has not been fixed. */
  removed: RecordedFinding[];
  /**
   * Gone too, but from a file that something ignored came from, so either fixed or no longer
   * counted. An ignored element is not measured, and nothing can say which. Missing when empty.
   */
  fixedOrIgnored?: RecordedFinding[];
  /** Same finding, now on more elements: the bug spread rather than appeared. */
  spread: { finding: RecordedFinding; was: number; now: number }[];
  unchanged: number;
}

/**
 * Collapse a recording's per-location findings to one entry per identity.
 *
 * A recording lists findings per source location, because that is what a work
 * list needs. Comparing at that granularity would report every finding in an
 * edited file as both removed and added, so the diff folds them to file level
 * first and sums the element counts. The earliest location survives as the place
 * to start looking.
 */
export function collapse(findings: RecordedFinding[]): Map<string, RecordedFinding> {
  const out = new Map<string, RecordedFinding>();
  for (const finding of findings) {
    const id = findingIdentity(finding);
    const hit = out.get(id);
    if (!hit) {
      out.set(id, { ...finding });
      continue;
    }
    hit.elements += finding.elements;
    if (hit.line !== null && finding.line !== null && finding.line < hit.line) {
      hit.line = finding.line;
      hit.column = finding.column;
      hit.exact = finding.exact;
    }
  }
  return out;
}

export function diffRecordings(baseline: Recording, current: Recording): RecordingDiff {
  const before = collapse(baseline.findings);
  const after = collapse(current.findings);

  const added: RecordedFinding[] = [];
  const spread: RecordingDiff['spread'] = [];
  let unchanged = 0;

  for (const [id, finding] of after) {
    const was = before.get(id);
    if (!was) {
      added.push(finding);
      continue;
    }
    unchanged++;
    if (finding.elements > was.elements) {
      spread.push({ finding, was: was.elements, now: finding.elements });
    }
  }

  const { truncated } = current.scanned;
  const gone = truncated ? [] : [...before].filter(([id]) => !after.has(id));
  const files = new Set(current.ignored?.files);
  // `before` holds one finding per identity, and a file is part of the identity.
  const removed = gone.filter(([, f]) => !files.has(f.file)).map(([, f]) => f);
  const fixedOrIgnored = gone.filter(([, f]) => files.has(f.file)).map(([, f]) => f);

  const bySeverity = (a: RecordedFinding, b: RecordedFinding) =>
    severityRank(a.severity) - severityRank(b.severity) ||
    (a.file ?? '').localeCompare(b.file ?? '') ||
    a.prop.localeCompare(b.prop);

  added.sort(bySeverity);
  removed.sort(bySeverity);
  fixedOrIgnored.sort(bySeverity);
  return { truncated, added, removed, ...(fixedOrIgnored.length ? { fixedOrIgnored } : {}), spread, unchanged };
}

/**
 * Whether a diff should fail a build.
 *
 * Only additions count. Findings disappearing is progress, and a finding
 * spreading to more elements is a regression worth reporting but not one worth
 * blocking on — element counts move for reasons that have nothing to do with
 * styling, like a list rendering more rows.
 */
export function diffFails(diff: RecordingDiff, threshold: Severity): boolean {
  return diff.added.some((f) => atLeast(f.severity, threshold));
}

// ------------------------------------------------------------------ formatting

/**
 * Terminal styles, applied only when a caller asks for them.
 *
 * This file also runs in the browser, so it never decides for itself whether
 * colour is wanted: the CLI knows about terminals and passes the answer in.
 */
const STYLES = {
  bold: [1, 22],
  dim: [2, 22],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  cyan: [36, 39],
} as const;

type Style = keyof typeof STYLES;
export type Paint = (style: Style, text: string) => string;

export function painter(color = false): Paint {
  if (!color) return (_style, text) => text;
  return (style, text) => `\u001b[${STYLES[style][0]}m${text}\u001b[${STYLES[style][1]}m`;
}

const SEVERITY_STYLE: Record<Severity, Style> = {
  high: 'red',
  medium: 'yellow',
  low: 'cyan',
  ok: 'dim',
};

/**
 * The analyser's sentence, ready to print.
 *
 * Messages are stored in recordings exactly as the analyser wrote them, so house
 * style is applied here, where they are shown, and holds for old baselines too.
 */
export function displayMessage(finding: RecordedFinding): string {
  return roundColors(finding.message.replace(/\s*\u2014\s*/g, ': '));
}

/** A finding's value, ready to print. Its own text stays as it was: see `findingIdentity`. */
export const displayValue = (finding: RecordedFinding): string => roundColors(finding.computed);

export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * Rows are labelled by kind, not by severity.
 *
 * Severity is how much to care; kind is what is actually wrong, and it is the
 * vocabulary the docs use. Labelling a row `DRIFT` because it happened to be low
 * severity said the wrong thing about findings that were really untokenised.
 */
export const KIND_LABEL: Record<FindingKind, string> = {
  'variant-locked': 'LOCKED',
  'off-scale': 'OFF-SCALE',
  literal: 'DRIFT',
  untokenized: 'UNTOKENISED',
  unresolved: 'UNRESOLVED',
  tokenized: 'OK',
};

const LABEL_WIDTH = Math.max(...Object.values(KIND_LABEL).map((l) => l.length));

/**
 * Kinds where the value really does equal the token, so `is <token>` is true.
 *
 * `unresolved` carries a token name too — the one the declaration points at — but
 * the finding exists precisely because that token is not in scope, so claiming
 * the value "is" it states the opposite of the problem.
 */
const EQUALS_ITS_TOKEN = new Set<FindingKind>(['variant-locked', 'literal', 'tokenized']);

function location(finding: RecordedFinding): string {
  if (!finding.file) return '<no source>';
  const at = finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
  return finding.exact ? at : `${at} (in a child)`;
}

/** Group findings by file, worst file first, so the output reads as a work list. */
function byFile(findings: RecordedFinding[]): [string, RecordedFinding[]][] {
  const groups = new Map<string, RecordedFinding[]>();
  for (const finding of findings) {
    const key = finding.file ?? '<no source>';
    const bucket = groups.get(key);
    if (bucket) bucket.push(finding);
    else groups.set(key, [finding]);
  }
  for (const bucket of groups.values()) {
    bucket.sort(
      (a, b) => severityRank(a.severity) - severityRank(b.severity) || (a.line ?? 0) - (b.line ?? 0),
    );
  }
  return [...groups].sort((a, b) => {
    const worst = (list: RecordedFinding[]) => Math.min(...list.map((f) => severityRank(f.severity)));
    return worst(a[1]) - worst(b[1]) || b[1].length - a[1].length || a[0].localeCompare(b[0]);
  });
}

/** One line on what was left out as deliberate. Null when nothing was. */
export function ignoredNote({ ignored }: Recording): string | null {
  if (!ignored?.elements) return null;
  const by = (['data-xray-ignore', 'ignore option'] as const).filter((way) => ignored.by.some((group) => group.by === way));
  return `${plural(ignored.elements, 'element')} ignored (${by.join(', ')})`;
}

export interface FormatOptions {
  /** Findings per file before collapsing the rest into a count. Default 10. */
  perFile?: number;
  /** Colour the output with ANSI codes. Default false. */
  color?: boolean;
  /**
   * Printed after "… n more" to say how to see the rest. The caller supplies it
   * because the answer is a flag on the command line and an option in the console.
   */
  moreHint?: string;
}

/**
 * One finding as two lines: what and where, then why.
 *
 * Built from the structured fields rather than reused from the overlay's prose.
 * The overlay explains one finding to someone looking at one element; a list of
 * sixty needs the same information at a glance, and the same sentence repeated
 * sixty times is noise.
 */
function row(finding: RecordedFinding, paint: Paint): string[] {
  const at = (finding.line === null ? '' : String(finding.line)).padStart(5);
  const label = paint(SEVERITY_STYLE[finding.severity], KIND_LABEL[finding.kind].padEnd(LABEL_WIDTH));
  const count = finding.elements > 1 ? ` ×${finding.elements}` : '';
  const head = `${at}  ${label}  ${finding.prop}: ${displayValue(finding)}${count}`;

  const detail: string[] = [];
  if (finding.token && EQUALS_ITS_TOKEN.has(finding.kind)) {
    detail.push(`is ${finding.token}`);
  } else if (finding.kind === 'off-scale' && finding.nearest) {
    // "off", not "is": the whole point of the finding is that it is close enough
    // that nobody notices and far enough to escape the theme. Rounded, because a
    // raw ΔE carries seventeen digits of noise.
    const { delta, unit, name } = finding.nearest;
    const shown = unit === 'px' ? delta.toFixed(2).replace(/\.?0+$/, '') : delta.toFixed(3);
    detail.push(`${shown}${unit} off ${name}`);
  }
  if (finding.wrongIn.length) {
    detail.push(`wrong at ${finding.wrongIn.join(', ')}`);
  } else if (finding.axis) {
    detail.push(`varies with ${finding.axis}`);
  }
  if (!finding.exact) detail.push('on a child of this element');

  // Nothing structured to say — an unresolved var(), say — so fall back to the
  // analyser's own sentence rather than printing a bare property name.
  if (!detail.length) detail.push(displayMessage(finding));

  // Two past the line-number column, so the detail reads as subordinate to the
  // row above it rather than as another row. Findings with no line number would
  // otherwise start at exactly the same column as their own heading.
  return [head, `${' '.repeat(9)}${detail.join(' · ')}`];
}

export function formatRecording(recording: Recording, options: FormatOptions = {}): string {
  const perFile = options.perFile ?? 10;
  const paint = painter(options.color);
  const out: string[] = [];
  const { scanned, totals } = recording;

  out.push(recording.url);
  out.push(
    `${scanned.analysed} of ${plural(scanned.elements, 'element')} · ${plural(scanned.locations, 'location')} · ${Math.round(scanned.durationMs)}ms`,
  );
  if (scanned.truncated) {
    out.push(paint('yellow', 'sweep hit the element cap; raise --max-elements for the whole page'));
  }
  const ignored = ignoredNote(recording);
  if (ignored) out.push(ignored);
  for (const axis of recording.axes) {
    const variants = axis.variants.map((v) => (v === axis.active ? `${v}·` : v)).join(' ');
    // `mixed` is not one of the variants, so nothing gets marked. Say it instead:
    // a page with nested providers is exactly when you want to know.
    const note =
      axis.active === 'mixed'
        ? '  (several in one page)'
        : axis.active === null
          ? '  (none applied)'
          : '';
    out.push(`${axis.name.padEnd(8)} ${variants}${note}`);
  }
  out.push('');

  const byKind = new Map<FindingKind, number>();
  const worst = new Map<FindingKind, Severity>();
  for (const { kind, severity } of recording.findings) {
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
    const seen = worst.get(kind);
    if (!seen || severityRank(severity) < severityRank(seen)) worst.set(kind, severity);
  }
  const summary = [...byKind]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) =>
      paint(SEVERITY_STYLE[worst.get(kind)!], `${n} ${KIND_LABEL[kind].toLowerCase()}`),
    )
    .join(' · ');
  out.push(summary || paint('green', 'nothing found'));

  if (!recording.findings.length) {
    out.push('');
    out.push('Nothing to report.');
  }

  for (const [file, findings] of byFile(recording.findings)) {
    out.push('');
    out.push(`${paint('bold', file)}  (${findings.length})`);
    for (const finding of findings.slice(0, perFile)) out.push(...row(finding, paint));
    if (findings.length > perFile) {
      const hint = options.moreHint ? `. ${options.moreHint}` : '';
      out.push(paint('dim', `  … ${findings.length - perFile} more${hint}`));
    }
  }

  for (const warning of recording.warnings) {
    out.push('');
    out.push(`${paint('yellow', 'warning:')} ${warning}`);
  }

  return out.join('\n');
}

export function formatDiff(diff: RecordingDiff, options: { color?: boolean } = {}): string {
  const paint = painter(options.color);
  const out: string[] = [];

  if (diff.truncated) {
    out.push(
      paint(
        'yellow',
        'This sweep hit the element cap, so it saw only part of the page and cannot say what is fixed.',
      ),
    );
    if (!diff.added.length && !diff.spread.length) {
      out.push('', `Nothing new in the part that was swept (${plural(diff.unchanged, 'finding')} already in the baseline).`);
    }
  } else if (!diff.added.length && !diff.removed.length && !diff.fixedOrIgnored?.length && !diff.spread.length) {
    return paint('green', `No change against the baseline (${plural(diff.unchanged, 'finding')}).`);
  }

  if (diff.added.length) {
    if (out.length) out.push('');
    out.push(paint('bold', `New (${diff.added.length}):`));
    for (const finding of diff.added) {
      const label = KIND_LABEL[finding.kind].padEnd(LABEL_WIDTH);
      out.push(`  + ${paint(SEVERITY_STYLE[finding.severity], label)} ${location(finding)}`);
      out.push(`      ${finding.prop}: ${displayValue(finding)} - ${displayMessage(finding)}`);
    }
  }

  if (diff.spread.length) {
    if (out.length) out.push('');
    out.push(paint('bold', `Spread to more elements (${diff.spread.length}):`));
    for (const { finding, was, now } of diff.spread) {
      out.push(`  ~ ${location(finding)}  ${finding.prop}: ${was} → ${plural(now, 'element')}`);
    }
  }

  if (diff.removed.length) {
    if (out.length) out.push('');
    out.push(paint('green', `Fixed (${diff.removed.length}):`));
    for (const finding of diff.removed) {
      out.push(`  - ${location(finding)}  ${finding.prop}: ${displayValue(finding)}`);
    }
  }

  if (diff.fixedOrIgnored?.length) {
    if (out.length) out.push('');
    out.push(paint('bold', `No longer counted, because ignored or fixed (${diff.fixedOrIgnored.length}):`));
    for (const finding of diff.fixedOrIgnored) {
      out.push(`  - ${location(finding)}  ${finding.prop}: ${displayValue(finding)}`);
    }
  }

  return out.join('\n');
}
