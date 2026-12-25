import { CodeBlock } from '@/components/CodeBlock';
import { PanelView, type PanelReport } from '@/components/PanelView';
import report from '@/data/report.json';
import { Pre } from 'fumadocs-ui/components/codeblock';
import defaultComponents from 'fumadocs-ui/mdx';
import type { MDXComponents } from 'mdx/types';
import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react';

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

function CodePre({ children, ...props }: ComponentProps<typeof CodeBlock>) {
  return (
    <CodeBlock {...props}>
      <Pre>{children}</Pre>
    </CodeBlock>
  );
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return Array.isArray(node) ? node.map(textOf).join(' ') : '';
}

/**
 * Fumadocs' table, in a box that a keyboard can scroll. Only some browsers let focus into a
 * scrolling box by themselves. It is named by the table's column headings.
 */
function Table({ children, ...props }: ComponentProps<'table'>) {
  const headings = textOf(Children.toArray(children)[0]).replace(/\s+/g, ' ').trim();
  return (
    <div
      className="table-scroll prose-no-margin relative my-6 overflow-auto"
      role="region"
      aria-label={`Table: ${headings}`}
      tabIndex={0}
    >
      <table {...props}>{children}</table>
    </div>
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
  return { ...defaultComponents, pre: CodePre, table: Table, Panel, ...components };
}
