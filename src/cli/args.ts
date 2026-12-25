/**
 * Argument parsing, kept separate from the browser driving so it can be tested
 * without one.
 *
 * Hand-rolled rather than pulled from a dependency: the whole surface is one
 * command and a dozen flags, and a CLI that a design system installs should not
 * drag an argument parser into everyone's lockfile.
 */

import { suggest } from './suggest.js';
import { SEVERITY_ORDER, type Severity } from '../shared/types.js';

/** What stdout carries. The exit code is the same in all of them. */
export type Format = 'text' | 'json' | 'github';
const FORMATS: Format[] = ['text', 'json', 'github'];

export interface RecordCommand {
  url: string;
  /** Compare against this file instead of just printing. */
  baseline: string | null;
  /** Write the sweep to this file. Implied by `--update-baseline`. */
  out: string | null;
  /** Overwrite the baseline with this run and exit 0. */
  update: boolean;
  /** Lowest severity of *new* finding that fails the run. */
  failOn: Severity;
  perSource: number;
  maxElements: number;
  /** Wait for this selector before sweeping. */
  wait: string | null;
  timeout: number;
  /** Sweep a page that answers with an HTTP error, rather than call it unchecked. */
  allowHttpErrors: boolean;
  /** Print every finding: the whole report before any diff, with no list cut short. */
  full: boolean;
  format: Format;
  /** Say which client did the sweep, and print the original error, stack and all, when the run breaks. */
  debug: boolean;
}

export class UsageError extends Error {}

export const USAGE = `
xray record <url> [options]

  Sweep a page and report which computed values are locked to one theme,
  density or mode.

Options
  --baseline <file>     Compare against a recorded baseline and fail on new findings
  --update-baseline     Write the baseline from this run and exit successfully
  --out <file>          Write the recording as JSON
  --fail-on <severity>  high | medium | low. Default high
  --per-source <n>      Elements to analyse per source location. Default 3
  --max-elements <n>    Cap on elements swept. Default 2000
  --wait <selector>     Wait for this selector before sweeping
  --timeout <ms>        How long to wait for the page. Default 30000. The sweep
                        itself gets 120000, or this if it is longer
  --allow-http-errors   Sweep the page even if it answers with HTTP 400 or above,
                        which otherwise exits 2
  --full                List every finding, and print the whole report as well
                        as the diff
  --format <format>     text | json | github. Default text
                        json prints only JSON on stdout; github prints GitHub
                        Actions annotations
  --debug               Say whether the page's own client was used, list the elements
                        it was told to ignore, and print the full underlying error
                        when a run fails
  -v, --version         Print the version
  -h, --help            Show this

Environment
  NO_COLOR              Turn colour off
  FORCE_COLOR           Turn colour on, even when the output is piped
  XRAY_DEBUG=1          Same as --debug

Exit codes
  0  no new findings
  1  new findings at or above --fail-on
  2  could not run
`.trimStart();

function requireValue(flag: string, value: string | undefined): string {
  if (value === undefined || value.startsWith('-')) {
    throw new UsageError(`${flag} needs a value.`);
  }
  return value;
}

function positiveInt(flag: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new UsageError(`${flag} needs a positive whole number, got "${raw}".`);
  }
  return n;
}

function severity(raw: string): Severity {
  // `ok` is deliberately not offered: a threshold that includes findings we
  // consider fine would fail every build for ever.
  const allowed = SEVERITY_ORDER.filter((s) => s !== 'ok');
  if (!(allowed as string[]).includes(raw)) {
    throw new UsageError(`--fail-on must be one of ${allowed.join(', ')}, got "${raw}".`);
  }
  return raw as Severity;
}

function format(raw: string): Format {
  if (!(FORMATS as string[]).includes(raw)) {
    throw new UsageError(`--format must be one of ${FORMATS.join(', ')}, got "${raw}".`);
  }
  return raw as Format;
}

const FLAGS = [
  '--baseline',
  '--update-baseline',
  '--out',
  '--fail-on',
  '--per-source',
  '--max-elements',
  '--wait',
  '--timeout',
  '--allow-http-errors',
  '--full',
  '--format',
  '--debug',
  '--version',
  '--help',
  '-v',
  '-h',
];

function unknownOption(arg: string): UsageError {
  const near = suggest(arg, FLAGS);
  return new UsageError(`Unknown option "${arg}".${near ? ` Did you mean ${near}?` : ''}`);
}

function checkUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) {
    // `localhost:5173` is what people copy out of their heads, so answer with the
    // thing to type rather than only the rule.
    const hint = /^[\w.-]+(:\d+)?(\/|$)/.test(url) && !url.startsWith('.') ? ` Try http://${url}` : '';
    throw new UsageError(`The url must start with http:// or https://, got "${url}".${hint}`);
  }
  if (!URL.canParse(url)) {
    throw new UsageError(`"${url}" is not a valid url. Check the host and port.`);
  }
}

export function parseArgs(argv: string[]): RecordCommand | 'help' | 'version' {
  if (!argv.length || argv.includes('-h') || argv.includes('--help')) return 'help';
  if (argv.includes('-v') || argv.includes('--version')) return 'version';

  const [command, ...rest] = argv;
  if (command !== 'record') {
    if (FLAGS.includes(command!)) {
      throw new UsageError(`${command} goes after the command: xray record <url> ${command}`);
    }
    if (command!.startsWith('-')) throw unknownOption(command!);
    const hint = /^https?:\/\//i.test(command!) ? ` Did you mean: xray record ${command}` : '';
    throw new UsageError(`Unknown command "${command}". The only command is \`record\`.${hint}`);
  }

  let url: string | null = null;
  const out: RecordCommand = {
    url: '',
    baseline: null,
    out: null,
    update: false,
    failOn: 'high',
    perSource: 3,
    maxElements: 2000,
    wait: null,
    timeout: 30_000,
    allowHttpErrors: false,
    full: false,
    format: 'text',
    debug: false,
  };

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    switch (arg) {
      case '--baseline':
        out.baseline = requireValue(arg, rest[++i]);
        break;
      case '--out':
        out.out = requireValue(arg, rest[++i]);
        break;
      case '--update-baseline':
        out.update = true;
        break;
      case '--fail-on':
        out.failOn = severity(requireValue(arg, rest[++i]));
        break;
      case '--per-source':
        out.perSource = positiveInt(arg, requireValue(arg, rest[++i]));
        break;
      case '--max-elements':
        out.maxElements = positiveInt(arg, requireValue(arg, rest[++i]));
        break;
      case '--wait':
        out.wait = requireValue(arg, rest[++i]);
        break;
      case '--timeout':
        out.timeout = positiveInt(arg, requireValue(arg, rest[++i]));
        break;
      case '--allow-http-errors':
        out.allowHttpErrors = true;
        break;
      case '--full':
        out.full = true;
        break;
      case '--format':
        out.format = format(requireValue(arg, rest[++i]));
        break;
      case '--debug':
        out.debug = true;
        break;
      default:
        if (arg.startsWith('-')) throw unknownOption(arg);
        if (url !== null) throw new UsageError(`Expected one url, got "${url}" and "${arg}".`);
        url = arg;
    }
  }

  if (url === null) throw new UsageError('A url is required, e.g. `xray record http://localhost:5173`.');
  checkUrl(url);
  if (out.update && !out.baseline) {
    throw new UsageError('--update-baseline needs --baseline <file> to say which file to write.');
  }

  out.url = url;
  return out;
}
