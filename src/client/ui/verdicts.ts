/**
 * What each verdict is called, and how findings are counted.
 *
 * Every count xray shows comes from here, whether it is of one element or the page. They
 * are counts of verdicts, not of severities: two verdicts can share a severity, and a
 * number labelled with the wrong one is a claim about the page that is not true.
 */

import { severityRank, type FindingKind, type Severity } from '../../shared/types.js';
import { h } from './dom.js';

type Judged = { kind: FindingKind; severity: Severity };

/** In the order they are listed when severity does not decide it. */
const VERDICTS: Record<Exclude<FindingKind, 'tokenized'>, string> = {
  'variant-locked': 'locked',
  unresolved: 'missing',
  'off-scale': 'off-scale',
  literal: 'drift',
  untokenized: 'untokenised',
};
const ORDER = Object.keys(VERDICTS) as FindingKind[];

/** A value that matches no token may be exactly what was meant, so it is only ever mentioned. */
export const isProblem = ({ kind }: Pick<Judged, 'kind'>) => kind !== 'tokenized' && kind !== 'untokenized';

/** Worst first, and what is only being mentioned after everything that is wrong. */
export const byVerdict = (a: Judged, b: Judged) =>
  Number(isProblem(b)) - Number(isProblem(a)) ||
  severityRank(a.severity) - severityRank(b.severity) ||
  ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind);

export interface Tally extends Judged {
  count: number;
  text: string;
}

/** How many of each verdict, worst first. `severity` is the worst that verdict was given. */
export function tally(findings: Judged[]): Tally[] {
  const counts = new Map<FindingKind, Tally>();
  for (const { kind, severity } of findings) {
    if (kind === 'tokenized') continue;
    const hit = counts.get(kind);
    if (!hit) counts.set(kind, { kind, severity, count: 1, text: '' });
    else {
      hit.count++;
      if (severityRank(severity) < severityRank(hit.severity)) hit.severity = severity;
    }
  }
  return [...counts.values()]
    .sort(byVerdict)
    .map((t) => ({ ...t, text: `${t.count} ${VERDICTS[t.kind as keyof typeof VERDICTS]}` }));
}

export const renderClear = (text: string) =>
  h('span', { class: 'clear' }, h('span', { class: 'tick', 'aria-hidden': 'true' }), text);

/** A chip for each problem, or `none` if there are none, then a quiet word about the rest. */
export function renderCounts(counts: Tally[], none?: string): HTMLElement[] {
  const chips = counts.map((c) =>
    h('span', { class: isProblem(c) ? `badge ${c.severity}` : 'untokenised', 'data-verdict': c.kind }, c.text),
  );
  return none && !counts.some(isProblem) ? [renderClear(none), ...chips] : chips;
}

/** The same counts in a sentence, saying so when none of them is a problem. */
export function spokenCounts(counts: Tally[], none: string): string {
  return [!counts.some(isProblem) && none, ...counts.map((c) => c.text)].filter(Boolean).join(', ');
}
