import { PanelView, type PanelReport } from '@/components/PanelView';
import report from '@/data/report.json';
import { CodeBlock, Pre } from 'fumadocs-ui/components/codeblock';
import defaultComponents from 'fumadocs-ui/mdx';
import type { MDXComponents } from 'mdx/types';
import type { ComponentProps } from 'react';

/** Enough of the button's findings to show each verdict it earns, and a lock on each axis. */
const SHOWN = ['height', 'background-color', 'padding (right, left)', 'border-width', 'border-color'];

/**
 * The panel, as a recording of the playground's hand-written Salt button.
 *
 * Static on purpose. The docs pages have no `.btn-forked` to inspect, so a live panel here
 * would only ever wait for something that cannot arrive.
 */
function Panel() {
  return (
    // Fumadocs styles tables inside prose, and the panel's variant tables are not prose.
    <div className="not-prose my-6">
      <PanelView report={report as PanelReport} show={SHOWN} />
    </div>
  );
}

/** The default code block, with a name on the scrollable region it creates. */
function CodePre({ children, ...props }: ComponentProps<typeof CodeBlock>) {
  const label = typeof props.title === 'string' ? props.title : 'Code example';
  return (
    <CodeBlock {...props} viewportProps={{ 'aria-label': label }}>
      <Pre>{children}</Pre>
    </CodeBlock>
  );
}

/**
 * Components available to every MDX page.
 *
 * `Panel` renders `src/data/report.json`: real `inspect()` output. The docs used to show an
 * ASCII mock of the panel in a fenced block, which was a drawing of the tool rather than
 * the tool, and being language-less it also fell outside syntax highlighting and rendered
 * at 1.63:1.
 */
export function getMDXComponents(components?: MDXComponents): MDXComponents {
  return { ...defaultComponents, pre: CodePre, Panel, ...components };
}
