/** What the panel says about one element. Builds nodes; knows nothing about where they go. */

import { severityRank } from '../../shared/types.js';
import type { ElementReport, Finding, Severity } from '../analyse.js';
import { button, h } from './dom.js';
import type { Step } from './navigate.js';

const SEVERITY_LABEL: Record<Severity, string> = {
  high: 'Locked',
  medium: 'Off-scale',
  low: 'Drift',
  ok: 'Tokenised',
};

/**
 * A reference to a token that is not there is as severe as a locked value, but
 * calling it locked would name the wrong problem and send someone after the wrong fix.
 */
const labelOf = (f: Finding) => (f.kind === 'unresolved' ? 'Missing token' : SEVERITY_LABEL[f.severity]);

/** How many of each kind of problem, worst first, in the words the badges use. */
export function tally(findings: Finding[]): { severity: Severity; text: string }[] {
  const groups = new Map<string, { severity: Severity; label: string; count: number }>();
  for (const f of findings) {
    if (f.severity === 'ok') continue;
    const label = labelOf(f).toLowerCase();
    const key = `${f.severity}|${label}`;
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { severity: f.severity, label, count: 1 });
  }
  return [...groups.values()]
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .map(({ severity, label, count }) => ({
      severity,
      text: `${count} ${label}${label.endsWith('token') && count > 1 ? 's' : ''}`,
    }));
}

/** Arrows alone: they name the key that does the same thing, and leave the room to the findings. */
const MOVES: { step: Step; glyph: string; label: string }[] = [
  { step: 'parent', glyph: '↑', label: 'Parent element' },
  { step: 'child', glyph: '↓', label: 'First child element' },
  { step: 'previous', glyph: '←', label: 'Previous element' },
  { step: 'next', glyph: '→', label: 'Next element' },
];

export interface AxisView {
  name: string;
  variants: { label: string; raw: string; active: boolean }[];
}

export interface PanelView {
  report: ElementReport;
  axes: AxisView[];
  pinned: boolean;
  /** Which directions lead anywhere. Only consulted when pinned. */
  steps: Record<Step, boolean>;
  /** Keys of the disclosures that are open. Owned by the caller so it survives a re-render. */
  open: Set<string>;
}

export interface PanelActions {
  close(): void;
  step(step: Step): void;
  flip(axis: string, variant: string): void;
  openSource(source: string, button: HTMLButtonElement): void;
  copy(text: string, button: HTMLButtonElement): void;
  /** A disclosure changed the panel's height. */
  resized(): void;
}

export function renderPanel(view: PanelView, actions: PanelActions): Node[] {
  const { report } = view;
  const findings = [...report.findings].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
  const problems = findings.filter((f) => f.severity !== 'ok');
  const settled = findings.filter((f) => f.severity === 'ok');

  const body = h('div', { class: 'body' });
  for (const warning of report.warnings) body.append(h('div', { class: 'warn' }, plain(warning)));
  if (view.axes.length) body.append(h('div', { class: 'axes' }, ...view.axes.map((axis) => renderAxis(axis, actions))));
  for (const finding of problems) body.append(renderFinding(finding, view, actions));

  if (!findings.length) {
    body.append(h('p', { class: 'note' }, 'No authored spacing or colour here. Try its parent or a child.'));
  }
  if (settled.length) {
    const list = () =>
      h('div', { class: 'settled' }, ...settled.map((f) => renderFinding(f, view, actions)));
    const summary = problems.length
      ? `${settled.length} tokenised`
      : `Nothing to fix. ${settled.length} tokenised`;
    body.append(...disclosure('settled', 'more settle', summary, list, view, actions));
  }
  return [header(view, actions), body];
}

export function renderError(message: string, pinned: boolean, actions: PanelActions): Node[] {
  return [
    h('div', { class: 'head' }, title('xray', pinned, null, actions)),
    h(
      'div',
      { class: 'body error' },
      h('p', {}, 'xray could not analyse this element. Your page is unaffected.'),
      h('code', {}, message),
    ),
  ];
}

function title(
  text: string,
  pinned: boolean,
  steps: PanelView['steps'] | null,
  actions: PanelActions,
): HTMLElement {
  return h(
    'div',
    { class: 'title' },
    h('span', { class: 'tag' }, text),
    pinned &&
      steps &&
      h(
        'div',
        { class: 'moves', role: 'group', 'aria-label': 'Move to a nearby element' },
        ...MOVES.map(({ step, glyph, label }) =>
          button(
            { key: `step:${step}`, 'aria-label': label, title: label, disabled: !steps[step] },
            () => actions.step(step),
            glyph,
          ),
        ),
      ),
    pinned && button({ key: 'close', class: 'close', 'aria-label': 'Close panel' }, () => actions.close(), 'Close'),
  );
}

function header(view: PanelView, actions: PanelActions): HTMLElement {
  const { report } = view;
  const counts = tally(report.findings);
  const source = report.source;
  return h(
    'div',
    { class: 'head' },
    title(report.tag, view.pinned, view.steps, actions),
    (counts.length > 0 || source) &&
      h(
        'div',
        { class: 'facts' },
        counts.length > 0 &&
          h(
            'div',
            { class: 'counts' },
            ...counts.map((c) => h('span', { class: `badge ${c.severity}` }, c.text)),
          ),
        source &&
          button(
            { key: 'source', class: 'src', 'aria-label': `Open ${source} in your editor` },
            (el) => actions.openSource(source, el),
            source,
          ),
      ),
  );
}

function renderAxis(axis: AxisView, actions: PanelActions): HTMLElement {
  return h(
    'div',
    { class: 'axis', role: 'group', 'aria-label': `Switch ${axis.name}` },
    h('span', { class: 'label' }, axis.name),
    ...axis.variants.map((v) =>
      button(
        { key: `axis:${axis.name}:${v.raw}`, class: 'chip', 'aria-pressed': String(v.active) },
        () => actions.flip(axis.name, v.raw),
        v.label,
      ),
    ),
  );
}

function renderFinding(f: Finding, view: PanelView, actions: PanelActions): HTMLElement {
  const ok = f.severity === 'ok';
  const id = `${f.prop}|${f.kind}|${f.specified?.value ?? ''}`;
  // On a tokenised row the analyser only names the shorthand, which is the row's title.
  const message = ok ? '' : plain(f.message);
  // Naming the token is enough where the author already uses it. Copying is for fixes.
  const used = ok ? f.tokens : [];
  const { best, others } = ok ? { best: null, others: [] } : candidates(f);

  // A tokenised row names its token on the next line, so the first line is free
  // to say what that token came out as.
  const value = ok ? f.computed : (f.specified?.value ?? f.computed);
  const swatch = isColour(f.computed) ? f.computed : null;

  const origin = f.specified
    ? f.specified.origin === 'inline'
      ? 'inline style'
      : [f.specified.selector, f.specified.sheetHref && basename(f.specified.sheetHref)].filter(Boolean).join(' · ')
    : '';

  const otherList = () =>
    h('ul', { class: 'others' }, ...others.map((name) => h('li', {}, candidate(name, id, actions))));
  const count = others.length;
  const summary = `${count} more token${count === 1 ? ' has' : 's have'} this value`;

  return h(
    'div',
    { class: 'finding', 'data-severity': f.severity },
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'prop' }, f.prop),
      h('span', { class: 'val' }, swatch && swatchOf(swatch), value),
      !ok && h('span', { class: `badge ${f.severity}` }, labelOf(f)),
    ),
    message && h('p', { class: 'msg' }, message),
    ...used.map((name) => h('div', { class: 'token' }, h('span', { class: 'name' }, name))),
    best &&
      h(
        'div',
        { class: 'token' },
        h('span', { class: 'name' }, best.value && isColour(best.value) && swatchOf(best.value), best.name),
        best.value && !isColour(best.value) && h('span', { class: 'at' }, best.value),
        button(
          { key: `copy:${id}:${best.name}`, class: 'copy', 'aria-label': `Copy var(${best.name})` },
          (el) => actions.copy(`var(${best.name})`, el),
          h('span', {}, 'Copy'),
        ),
      ),
    ...(count ? disclosure(`others:${id}`, 'more', summary, otherList, view, actions) : []),
    f.variants && renderVariants(f.variants),
    origin && h('div', { class: 'where' }, origin),
  );
}

/**
 * Which token to offer, and which others held the same value.
 *
 * An unresolved finding offers nothing: the only name it has is the one that does
 * not work. Neither does an untokenised one, whose nearest token is merely the
 * least far away and not a recommendation.
 */
function candidates(f: Finding): { best: { name: string; value: string | null } | null; others: string[] } {
  if (f.kind === 'unresolved') return { best: null, others: [] };
  const [first, ...others] = f.tokens;
  if (first) return { best: { name: first, value: null }, others };
  if (f.kind === 'off-scale' && f.nearest) {
    return { best: { name: f.nearest.name, value: f.nearest.value }, others: [] };
  }
  return { best: null, others: [] };
}

function candidate(name: string, id: string, actions: PanelActions): HTMLButtonElement {
  return button(
    { key: `copy:${id}:${name}`, class: 'copy', 'aria-label': `Copy var(${name})` },
    (el) => actions.copy(`var(${name})`, el),
    h('span', {}, name),
    h('span', {}, 'Copy'),
  );
}

function renderVariants(variants: NonNullable<Finding['variants']>): HTMLElement {
  const colours = variants.values.some((v) => isColour(v.value));
  return h(
    'dl',
    { class: colours ? 'variants colours' : 'variants', 'aria-label': `Token value by ${variants.axis}` },
    ...variants.values.map((v) =>
      h(
        'div',
        { class: [v.active && 'active', v.wrong && 'wrong', v.unset && 'unset'].filter(Boolean).join(' ') },
        h('dt', {}, v.label),
        h('dd', {}, isColour(v.value) && swatchOf(v.value), v.unset ? 'not set' : v.value),
      ),
    ),
  );
}

/**
 * A button and the content it reveals.
 *
 * The content is built on first opening: one element can match seventy tokens on
 * each of a dozen findings, and nobody hovering past it should pay for that.
 */
function disclosure(
  key: string,
  cls: string,
  label: string,
  build: () => HTMLElement,
  view: PanelView,
  actions: PanelActions,
): HTMLElement[] {
  const slot = h('div', {});
  const set = (open: boolean) => {
    if (open && !slot.firstChild) slot.append(build());
    slot.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };
  const toggle = button(
    { key, class: cls },
    () => {
      const open = !view.open.has(key);
      if (open) view.open.add(key);
      else view.open.delete(key);
      set(open);
      actions.resized();
    },
    label,
  );
  set(view.open.has(key));
  return [toggle, slot];
}

/** Checkerboard behind, so a translucent colour does not pass for a solid one. */
function swatchOf(colour: string): HTMLElement {
  const fill = h('i');
  // Through the CSSOM, not a style attribute, which a strict CSP would drop.
  fill.style.backgroundColor = colour;
  return h('span', { class: 'swatch', 'aria-hidden': 'true' }, fill);
}

/** Computed colours are always functional notation or hex, so keywords need no handling. */
const isColour = (value: string) =>
  /^(#|(rgb|hsl)a?\(|(hwb|lab|lch|oklab|oklch|color)\()/i.test(value) && CSS.supports('color', value);

/** The analyser joins clauses with a dash. In a panel this narrow a colon reads better. */
const plain = (message: string) => message.replace(/\s*[\u2014\u2013]\s*/g, ': ').replace(/`/g, '');

const basename = (href: string) => (href.split(/[?#]/)[0]!.split('/').pop() || href);
