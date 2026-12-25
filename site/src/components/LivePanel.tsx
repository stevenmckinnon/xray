'use client';

import { useEffect, useRef, useState } from 'react';

import { useDensity, useTheme } from '@/lib/appearance';
import { useXrayReady, whenIdle, type XrayApi } from '@/lib/xray-client';
import { PanelView, type PanelFinding, type PanelReport } from './PanelView';

/**
 * The demo, inspecting this page.
 *
 * The layout already loads the real client bundle, so the page has the actual engine on
 * it. This points that engine at `.btn-forked`, the forked button in the bench below, and renders what comes back. Flip theme or density in the nav and the report is taken
 * again: the active chips move, and so do the values, because they are measured rather
 * than written down.
 *
 * The server renders a capture of this same report at the default theme and density, so
 * going live changes nothing on screen but the status line. It is also what stays if the
 * client never arrives: the panel is never empty and never a spinner.
 */

/**
 * The tool's kinds, in the vocabulary the page uses everywhere else.
 *
 * `locked`, `off-scale`, `drift` and `ok` are what the badges are styled for and what
 * the docs table calls them; the engine's own names are more precise and less readable.
 */
const LABELS: Record<string, string> = {
  'variant-locked': 'locked',
  'off-scale': 'off-scale',
  literal: 'drift',
  tokenized: 'ok',
  untokenized: 'untokenized',
  unresolved: 'unresolved',
};

/** Badge order in the header — worst first, and only what is actually present. */
const ORDER = ['locked', 'off-scale', 'unresolved', 'drift', 'untokenized', 'ok'];

const TARGET = '.btn-forked';

/**
 * How many findings the panel shows.
 *
 * The element has seven set properties and the engine reports all of them, worst first.
 * The captured report this replaces had five, and at five the panel sits inside the fold
 * next to the headline; at seven it does not. So the shop window shows the five that
 * matter and says how many it is not showing — the overlay itself, and `xray record`,
 * show everything.
 */
const SHOWN = 5;

type Axes = ReturnType<XrayApi['diagnose']>['axes'];

function toPanelReport(client: XrayApi, el: Element, found: Axes, theme: string, density: string): PanelReport {
  const report = client.inspect(el);

  const findings: PanelFinding[] = report.findings.map((finding) => ({
    prop: finding.prop,
    value: finding.computed,
    kind: LABELS[finding.kind] ?? finding.kind,
    message: finding.message,
    tokens: finding.tokens,
    variants: finding.variants?.values.map((variant) => ({
      label: variant.label,
      value: variant.value,
      active: variant.active,
      wrong: variant.wrong,
    })),
  }));

  // Counted over everything, not over what is shown. The badges are a summary of the
  // element, and a summary that silently omitted two findings would be a lie about it.
  const counts: Record<string, number> = {};
  for (const finding of findings) counts[finding.kind] = (counts[finding.kind] ?? 0) + 1;
  const ordered: Record<string, number> = {};
  for (const kind of ORDER) if (counts[kind]) ordered[kind] = counts[kind];

  // Axes come from discovery, and which variant is current is simply what the page is
  // set to — the same two values the switches write.
  const current = new Set([theme, density]);
  const axes = found.map((axis) => ({
    name: axis.name,
    variants: axis.variants.map((label) => ({ label, active: current.has(label) })),
  }));

  return {
    tag: report.tag,
    source: report.source,
    counts: ordered,
    axes,
    findings: findings.slice(0, SHOWN),
    hidden: Math.max(0, findings.length - SHOWN),
  };
}

export function LivePanel({ initial }: { initial: PanelReport }) {
  const theme = useTheme();
  const density = useDensity();
  const ready = useXrayReady();
  const [report, setReport] = useState<PanelReport>(initial);
  const [live, setLive] = useState(false);
  /** Discovered once: which axes exist does not change when one of them is flipped. */
  const axes = useRef<Axes | null>(null);

  useEffect(() => {
    const client = window.__xray;
    const el = document.querySelector(TARGET);
    if (!ready || !client || !el) return;

    let cancel = () => {};

    const take = () => {
      try {
        const next = toPanelReport(client, el, axes.current ?? [], theme, density);
        // A report with nothing in it would be a worse demo than the capture, and it is the
        // shape a half-loaded page produces.
        if (next.findings.length === 0) return;
        setReport(next);
        setLive(true);
        // How `src/data/landing-report.json` is refreshed. See the README.
        if (process.env.NODE_ENV === 'development') console.debug('[xray site] panel report', JSON.stringify(next));
      } catch (error) {
        // Never break the page over the demo. The capture is already on screen.
        console.warn('[xray site] live inspection failed, keeping the captured report', error);
      }
    };

    if (axes.current) {
      // A switch was flipped. The reader is watching the panel, so do not make it wait.
      // The refresh is needed: the engine remembers an element's token values until told
      // otherwise, and would report the last theme's numbers under this theme's name.
      client.refresh();
      take();
      return;
    }

    // The first report parses every stylesheet on the page. Two idle turns rather than one
    // long task, so a scroll or a tap can land between them.
    cancel = whenIdle(() => {
      try {
        axes.current = client.diagnose().axes;
      } catch (error) {
        console.warn('[xray site] axis discovery failed, keeping the captured report', error);
        return;
      }
      cancel = whenIdle(take);
    });
    return () => cancel();
  }, [ready, theme, density]);

  return <PanelView report={report} live={live} captured="Captured from .btn-forked on this page" />;
}
