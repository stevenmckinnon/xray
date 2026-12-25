/** The page's findings as a list, and the totals that open it. Builds nodes only. */

import { plural } from '../../shared/recording.js';
import type { Finding } from '../analyse.js';
import { button, h } from './dom.js';
import type { PageEntry, PageFindings, PageGroup } from './findings.js';
import { plain } from './panel.js';
import { isProblem, renderClear, renderCounts, spokenCounts } from './verdicts.js';

export interface ScanResult extends PageFindings {
  /** Elements the sweep stopped at, or null when it reached the end of the page. */
  cappedAt: number | null;
  /** Whether there was an element that could not be analysed. */
  unread: boolean;
  /** How many elements the page says to leave out, each with what is inside it. */
  ignored: number;
  /** What limits how far this can be trusted. */
  warnings: string[];
}

/** Where the page scan has got to. */
export type Scan =
  /** `percent` is null until there is something to measure. */
  | { state: 'scanning'; percent: number | null }
  /** `stale` once the page has changed in a way that might matter. */
  | { state: 'done'; result: ScanResult; stale: boolean }
  /** `idle` when the page never held still for long enough to be read. */
  | { state: 'failed' | 'idle' };

const progress = (percent: number | null) => (percent === null ? 'Scanning' : `Scanning ${percent}%`);

/** What finding no problem comes to, which is only the whole page's word if all of it was read. */
const clear = ({ cappedAt, unread }: ScanResult) =>
  cappedAt !== null
    ? `No problems in the first ${cappedAt} elements`
    : unread
      ? 'No problems in what xray could read'
      : 'No problems found';

/** What the scan says for itself: in a sentence for speech, and as nodes for the toolbar. */
export function renderTotals(scan: Scan): { name: string; nodes: Node[] } {
  if (scan.state !== 'done') {
    const text =
      scan.state === 'scanning' ? progress(scan.percent) : scan.state === 'failed' ? 'Scan failed' : 'Not scanned';
    return { name: `Page findings: ${text.toLowerCase()}`, nodes: [h('span', { class: 'progress' }, text)] };
  }
  const { counts } = scan.result;
  const none = clear(scan.result);
  const ignored = scan.result.ignored > 0 && `${plural(scan.result.ignored, 'element')} ignored`;
  const late = scan.stale ? ', may be out of date' : '';
  return {
    name: `Page findings: ${spokenCounts(counts, none.replace('No', 'no'))}${ignored ? `, ${ignored}` : ''}${late}`,
    // Beside findings it is a detail, for the list. On its own, "No problems found" would mislead.
    nodes: [...renderCounts(counts, none), ...(ignored && !counts.some(isProblem) ? [h('span', { class: 'left-out' }, ignored)] : [])],
  };
}

export interface ListActions {
  close(): void;
  choose(entry: PageEntry): void;
  rescan(): void;
}

export function renderList(scan: Scan, actions: ListActions): Node[] {
  const result = scan.state === 'done' ? scan.result : null;
  const problems = result ? result.counts.filter(isProblem).reduce((sum, c) => sum + c.count, 0) : 0;
  const places = result ? result.groups.filter((g) => g.counts.some(isProblem)).length : 0;
  const summary =
    scan.state === 'scanning'
      ? progress(scan.percent)
      : problems
        ? `${plural(problems, 'problem')} in ${plural(places, 'place')}`
        : '';

  const parts: (HTMLElement | false)[] = [
    h(
      'div',
      { class: 'list-head' },
      h('h2', {}, 'Page findings'),
      h('span', { class: 'summary' }, summary),
      button({ key: 'list:close', class: 'shut', 'aria-label': 'Close page findings' }, () => actions.close(), 'Close'),
    ),
    scan.state === 'done' && scan.stale && notice('The page has changed since this scan.', actions),
    scan.state === 'failed' && notice('xray could not scan this page. Your page is unaffected.', actions),
    scan.state === 'idle' && notice('This page keeps changing, so xray stopped scanning it.', actions),
    h('div', { class: 'places' }, ...(result ? renderResult(result, problems, actions) : [])),
  ];
  return parts.filter((node) => node !== false);
}

function notice(text: string, actions: ListActions): HTMLElement {
  return h('div', { class: 'notice' }, h('span', {}, text), button({ key: 'list:rescan' }, () => actions.rescan(), 'Rescan'));
}

function renderResult(result: ScanResult, problems: number, actions: ListActions): HTMLElement[] {
  const caveats = result.warnings.map(plain);
  if (result.cappedAt !== null) {
    caveats.unshift(`Only the first ${result.cappedAt} elements were scanned. This page has more.`);
  }
  const loose = result.counts.find((c) => !isProblem(c));
  const said = [
    loose
      ? `${loose.text}: ${loose.count === 1 ? 'a value that matches' : 'values that match'} no token, which may be what you meant.`
      : problems === 0 && 'Every spacing and colour value xray checked is a token.',
    result.ignored > 0 && `${plural(result.ignored, 'element')} ignored.`,
  ].filter(Boolean).join(' ');
  const parts: (HTMLElement | false)[] = [
    ...caveats.map((text) => h('p', { class: 'caveat' }, text)),
    !!said && h('p', { class: 'aside' }, problems === 0 && renderClear(clear(result)), said),
    result.groups.length > 0 && h('ul', { role: 'list' }, ...result.groups.map((group) => renderGroup(group, actions))),
  ];
  return parts.filter((node) => node !== false);
}

function renderGroup(group: PageGroup, actions: ListActions): HTMLElement {
  return h(
    'li',
    { class: 'place' },
    h('h3', {}, h('span', { class: 'folder' }, group.folder), group.name),
    h(
      'div',
      { class: 'sums' },
      ...renderCounts(group.counts),
      h('span', { class: 'share' }, [group.sheet, plural(group.elements, 'element')].filter(Boolean).join(' · ')),
    ),
    h('ul', { role: 'list' }, ...group.entries.map((entry) => h('li', {}, renderEntry(entry, actions)))),
  );
}

function renderEntry(entry: PageEntry, actions: ListActions): HTMLElement {
  const props = (findings: Finding[]) => [...new Set(findings.map((f) => f.prop))].join(', ');
  const problems = props(entry.findings.filter(isProblem));
  const loose = props(entry.findings.filter((f) => !isProblem(f)));
  return button(
    { key: `entry:${entry.id}`, class: 'entry' },
    () => actions.choose(entry),
    h('span', { class: 'what' }, entry.tag, !entry.exact && h('span', { class: 'inside' }, ' in a child')),
    ' ',
    h('span', { class: 'props' }, problems, problems && loose && h('br'), loose && `Untokenised: ${loose}`),
  );
}
