import report from '@/data/landing-report.json';

import { LivePanel } from './LivePanel';
import type { PanelReport } from './PanelView';

/**
 * The landing page's demo panel.
 *
 * Server-renders a capture of this page's own forked button, then hands over to
 * `LivePanel`, which takes the report again once the client bundle has loaded. The two
 * match at the default theme and density, so nothing jumps when it goes live.
 *
 * The capture is not hand-typed: it is what `LivePanel` logs in development (see the
 * README), so "real output" is a claim you can re-check rather than take on trust.
 */
export function Panel() {
  return <LivePanel initial={report as PanelReport} />;
}
