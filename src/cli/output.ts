/**
 * What a finished sweep prints, and the code it exits with.
 *
 * Pure: takes the recording and the baseline, returns the text for each stream.
 * Keeping the exit code here, outside the switch on format, is what guarantees
 * that changing the format never changes whether a build passes.
 */

import {
  collapse,
  diffFails,
  diffRecordings,
  formatDiff,
  formatRecording,
  ignoredNote,
  painter,
  plural,
  type RecordedFinding,
  type Recording,
  type RecordingDiff,
} from '../shared/recording.js';
import { atLeast } from '../shared/types.js';
import type { RecordCommand } from './args.js';
import { annotation, runAnnotation } from './github.js';

/** Exit codes are part of the contract: 1 means "found something", 2 means "could not look". */
export const FOUND = 1;
export const BROKEN = 2;

/**
 * What `--format json` prints when there is a baseline to compare against.
 * Without one, or with `--update-baseline`, it prints the `Recording` itself, the
 * same JSON that `--out` writes.
 */
export interface JsonDiff extends RecordingDiff {
  /** The recording version, as in the baseline file. */
  version: number;
  url: string;
  createdAt: string;
  /** The baseline path, as given. */
  baseline: string;
  failOn: RecordCommand['failOn'];
  /** True exactly when the exit code is 1. */
  failed: boolean;
  /** Things that may have made this sweep unreliable. */
  warnings: string[];
  /** As in the recording. */
  client?: Recording['client'];
  /** As in the recording. */
  ignored?: Recording['ignored'];
  /** The whole sweep. Present only with `--full`. */
  recording?: Recording;
}

/** What to say about a sweep the element cap cut short. The cap is how many it got to. */
export function truncationWarning({ scanned }: Recording): string {
  return (
    `Only the first ${plural(scanned.elements, 'element')} of the page ${scanned.elements === 1 ? 'was' : 'were'} swept, ` +
    `and the rest was not checked. Set --max-elements above ${scanned.elements} to sweep the whole page.`
  );
}

/**
 * What to say about a baseline that was itself cut short. The command refuses to write
 * one, but 0.4 did not, and `--out` still does.
 */
export function partialBaselineWarning(path: string): string {
  return (
    `The baseline at ${path} was recorded from only part of the page, so findings in the rest of it are listed as new. ` +
    'Re-record it with --update-baseline.'
  );
}

export interface Rendered {
  stdout: string;
  stderr: string;
  code: number;
}

export interface RenderOptions {
  stdoutColor?: boolean;
  stderrColor?: boolean;
  /** Turns a recorded path into one relative to the repository root. */
  mapFile?: (file: string) => string;
}

export function render(
  command: RecordCommand,
  recording: Recording,
  /** Null when there is nothing to compare: no `--baseline`, or it was just rewritten. */
  baseline: Recording | null,
  options: RenderOptions = {},
): Rendered {
  const { stdoutColor = false, stderrColor = false } = options;
  const diff = baseline ? diffRecordings(baseline, recording) : null;
  const failed = diff !== null && diffFails(diff, command.failOn);
  const code = failed ? FOUND : 0;

  const report = (color: boolean) =>
    formatRecording(recording, {
      color,
      perFile: command.full ? Infinity : undefined,
      moreHint: 'Pass --full to list every finding.',
    });

  // Both numbers, because they differ and the difference is otherwise baffling:
  // the same mistake on four lines is four rows to fix but one thing to watch.
  const wrote = command.update
    ? `Wrote ${command.baseline}: ${plural(recording.findings.length, 'finding')}, ` +
      `${collapse(recording.findings).size} tracked for comparison.`
    : null;

  // The report prints its own warnings; a diff does not, and a sweep of half a
  // page is exactly when a clean diff misleads.
  const paintWarnings = (list: string[], color: boolean) =>
    list.map((w) => `${painter(color)('yellow', 'warning:')} ${w}`);
  const warnings = (color: boolean) => paintWarnings(recording.warnings, color);
  // The report says this itself as well.
  const ignored = ignoredNote(recording);
  // About the comparison and not the sweep, so it stays out of the recording.
  const aboutBaseline = baseline?.scanned?.truncated ? [partialBaselineWarning(command.baseline!)] : [];

  if (command.format === 'json') {
    const body: Recording | JsonDiff = diff
      ? {
          version: recording.version,
          url: recording.url,
          createdAt: recording.createdAt,
          baseline: command.baseline!,
          failOn: command.failOn,
          failed,
          ...(recording.client ? { client: recording.client } : {}),
          ...(recording.ignored ? { ignored: recording.ignored } : {}),
          ...diff,
          warnings: [...recording.warnings, ...aboutBaseline],
          ...(command.full ? { recording } : {}),
        }
      : recording;
    return { stdout: JSON.stringify(body, null, 2), stderr: wrote ?? '', code };
  }

  if (command.format === 'github') {
    const paint = painter(stderrColor);
    const fails = (f: RecordedFinding) => atLeast(f.severity, command.failOn);
    // Accepting a baseline accepts what is in it, so there is nothing to flag.
    const flagged = command.update ? [] : (diff?.added ?? recording.findings).filter(fails);

    const human: string[] = [];
    if (command.full) human.push(report(stderrColor), '');
    else human.push(...warnings(stderrColor), ...(ignored ? [ignored] : []));
    human.push(...paintWarnings(aboutBaseline, stderrColor));
    if (wrote) {
      human.push(wrote);
    } else if (diff) {
      human.push(
        `${plural(diff.added.length, 'new finding')} (${flagged.length} at or above ${command.failOn}), ` +
          (diff.truncated ? '' : `${diff.removed.length} fixed, `) +
          (diff.fixedOrIgnored ? `${diff.fixedOrIgnored.length} ignored or fixed, ` : '') +
          `${diff.unchanged} unchanged against ${command.baseline}.`,
      );
      if (failed) human.push(failure(diff, paint('red', 'Failing:')));
    } else {
      human.push(
        `${plural(recording.findings.length, 'finding')} on ${recording.url}, ` +
          `${flagged.length} at or above ${command.failOn}.`,
      );
    }
    const annotations = flagged.map((f) => annotation(f, 'error', options.mapFile));
    // First, because GitHub shows only so many from one step.
    if (recording.scanned.truncated) {
      annotations.unshift(runAnnotation('warning', 'xray saw only part of the page', truncationWarning(recording)));
    }
    for (const warning of aboutBaseline) {
      annotations.unshift(runAnnotation('warning', 'xray has a partial baseline', warning));
    }
    return {
      stdout: annotations.join('\n'),
      stderr: human.join('\n'),
      code,
    };
  }

  if (!diff) {
    return { stdout: [report(stdoutColor), ...(wrote ? ['', wrote] : [])].join('\n'), stderr: '', code };
  }

  const out: string[] = [];
  if (command.full) out.push(report(stdoutColor), '');
  else if (ignored) out.push(ignored, '');
  out.push(formatDiff(diff, { color: stdoutColor }));
  if (failed) out.push('', failure(diff, painter(stdoutColor)('red', 'Failing:')));
  return {
    stdout: out.join('\n'),
    stderr: [
      ...(command.full ? [] : warnings(stderrColor)),
      ...paintWarnings(aboutBaseline, stderrColor),
    ].join('\n'),
    code,
  };
}

function failure(diff: RecordingDiff, label: string): string {
  const one = diff.added.length === 1;
  // A baseline cannot be written from part of a page, so do not send anyone to try.
  const accept = diff.truncated ? 'raise --max-elements and re-record' : 're-record';
  return (
    `${label} ${plural(diff.added.length, 'new finding')}. ` +
    `Fix ${one ? 'it' : 'them'}, or ${accept} with --update-baseline.`
  );
}
