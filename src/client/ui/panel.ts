/** What the panel says about one element. Builds nodes; knows nothing about where they go. */

import { roundColors } from '../../shared/round-colors.js';
import type { FindingKind } from '../../shared/types.js';
import type { ElementIgnore } from '../../shared/api.js';
import type { ElementReport, Finding } from '../analyse.js';
import { button, h } from './dom.js';
import type { Step } from './navigate.js';
import { byVerdict, isProblem, renderCounts, tally } from './verdicts.js';

const LABEL: Record<FindingKind, string> = {
  'variant-locked': 'Locked',
  unresolved: 'Missing token',
  'off-scale': 'Off-scale',
  literal: 'Drift',
  untokenized: 'Untokenised',
  tokenized: 'Tokenised',
};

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
  report: ElementReport & { ignored: ElementIgnore | null };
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
  const findings = [...report.findings].sort(byVerdict);
  const listed = findings.filter((f) => f.severity !== 'ok');
  const settled = findings.filter((f) => f.severity === 'ok');

  const body = h('div', { class: 'body' });
  if (report.ignored) body.append(h('div', { class: 'ignored' }, ignoredLine(report.ignored)));
  for (const warning of report.warnings) body.append(h('div', { class: 'warn' }, plain(warning)));
  if (view.axes.length) body.append(h('div', { class: 'axes' }, ...view.axes.map((axis) => renderAxis(axis, actions))));
  for (const finding of listed) body.append(renderFinding(finding, view, actions));

  if (!findings.length) {
    body.append(h('p', { class: 'note' }, 'No authored spacing or colour here. Try its parent or a child.'));
  }
  if (settled.length) {
    const list = () =>
      h('div', { class: 'settled' }, ...settled.map((f) => renderFinding(f, view, actions)));
    const summary = listed.length
      ? `${settled.length} tokenised`
      : `Nothing to fix. ${settled.length} tokenised`;
    body.append(...disclosure('settled', 'more settle', summary, list, view, actions));
  }
  return [header(view, actions), body];
}

function ignoredLine({ by, selector, reason, on }: ElementIgnore): string {
  const why = selector ?? reason;
  return `Ignored: ${by} on ${on}${why ? ` (${why})` : ''}. Not counted in totals or in xray record.`;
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
          h('div', { class: 'counts' }, ...renderCounts(counts, 'Nothing to fix')),
        source &&
          button(
            { key: 'source', class: 'src', 'aria-label': `Open ${source} in your editor` },
            (el) => actions.openSource(source, el),
            source,
          ),
      ),
  );
}

/** Whether an axis has a name of its own, and is not only called after its variants: `dark`, or `dark|sepia`. */
const isNamed = ({ name, variants }: AxisView): boolean =>
  !name.split('|').every((part) => variants.some((v) => v.label === part || v.raw === `.${part}`));

const listed = (words: string[]) => [words.slice(0, -1).join(', '), words.at(-1)].filter(Boolean).join(' and ');

function renderAxis(axis: AxisView, actions: PanelActions): HTMLElement {
  const named = isNamed(axis);
  return h(
    'div',
    { class: 'axis', role: 'group', 'aria-label': `Switch ${named ? axis.name : `between ${listed(axis.variants.map((v) => v.label))}`}` },
    named && h('span', { class: 'label' }, axis.name),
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
    h('ul', { class: 'others' }, ...others.map((name) => h('li', {}, candidate(name, codeFor(f, name), id, actions))));
  const count = others.length;
  const summary = `${count} more token${count === 1 ? ' has' : 's have'} this value`;

  return h(
    'div',
    { class: 'finding', 'data-severity': f.severity },
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'prop' }, f.prop),
      h('span', { class: 'val' }, swatch && swatchOf(swatch), roundColors(value)),
      !ok && h('span', { class: isProblem(f) ? `badge ${f.severity}` : 'untokenised' }, LABEL[f.kind]),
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
          { key: `copy:${id}:${best.name}`, class: 'copy', 'aria-label': `Copy ${codeFor(f, best.name)}` },
          (el) => actions.copy(codeFor(f, best.name), el),
          h('span', {}, 'Copy'),
        ),
      ),
    ...(count ? disclosure(`others:${id}`, 'more', summary, otherList, view, actions) : []),
    f.variants && renderVariants(f.variants, f.computed),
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

/** What to type to use a token: `var(--name)`, unless what it holds is not a value by itself. */
const codeFor = (f: Finding, name: string) => f.usage?.find(({ token }) => token === name)?.code ?? `var(${name})`;

function candidate(name: string, code: string, id: string, actions: PanelActions): HTMLButtonElement {
  return button(
    { key: `copy:${id}:${name}`, class: 'copy', 'aria-label': `Copy ${code}` },
    (el) => actions.copy(code, el),
    h('span', {}, name),
    h('span', {}, 'Copy'),
  );
}

/**
 * What the token is in each variant, and whether the hardcoded value is right there.
 *
 * The one in force can be either, so being current and being wrong are marked apart, and
 * in words, because red on its own says neither to everybody. One that is not wrong only
 * because the page has a rule of its own for it is no match, and gets no mark.
 */
function renderVariants(variants: NonNullable<Finding['variants']>, computed: string): HTMLElement {
  const colours = variants.values.some((v) => isColour(v.value));
  return h(
    'dl',
    { class: colours ? 'variants colours' : 'variants', 'aria-label': `Token value by ${variants.axis}` },
    ...variants.values.map((v) => {
      const verdict = v.wrong ? 'wrong' : !v.unset && v.value === computed && 'match';
      const mark = verdict && h('span', { class: 'verdict' }, ` ${verdict}`);
      return h(
        'div',
        { class: [v.active && 'active', verdict, v.unset && 'unset'].filter(Boolean).join(' ') },
        // Beside whichever of the two is short: a density's value, and a theme's name.
        h('dt', v.active ? { 'aria-current': 'true' } : {}, h('span', {}, v.label), colours && mark),
        h('dd', {}, h('span', {}, isColour(v.value) && swatchOf(v.value), v.unset ? 'not set' : roundColors(v.value)), !colours && mark),
      );
    }),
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
export const plain = (message: string) => message.replace(/\s*[\u2014\u2013]\s*/g, ': ').replace(/`/g, '');

export const basename = (href: string) => (href.split(/[?#]/)[0]!.split('/').pop() || href);
