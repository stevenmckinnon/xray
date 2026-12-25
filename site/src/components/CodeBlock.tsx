'use client';

import { useCopyButton } from 'fumadocs-ui/utils/use-copy-button';
import { useRef, type ComponentProps } from 'react';

interface CodeBlockProps extends ComponentProps<'figure'> {
  title?: string;
  /** The language's logo, as SVG source. Fumadocs' highlighter adds it to titled blocks. */
  icon?: string;
}

/**
 * Fumadocs' code block, with two differences it has no props for.
 *
 * The scrolling part is a group and not a region: it still takes focus and has a name, but a
 * page with ten samples no longer has ten landmarks, most of them called the same. And without a
 * title, the copy button has a column to itself instead of lying over the first line.
 */
export function CodeBlock({ title, icon, className, children, ...props }: CodeBlockProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [copied, copy] = useCopyButton(() =>
    navigator.clipboard.writeText(scroller.current?.querySelector('pre')?.textContent ?? ''),
  );

  const copyButton = (
    <button
      type="button"
      className="inline-flex rounded-md p-1 transition-colors duration-100 hover:bg-fd-accent hover:text-fd-accent-foreground data-copied:text-fd-accent-foreground"
      data-copied={copied || undefined}
      aria-label={copied ? 'Copied Text' : 'Copy Text'}
      onClick={copy}
    >
      <svg
        className="size-4"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {copied ? (
          <path d="M20 6 9 17l-5-5" />
        ) : (
          <>
            <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
            <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
          </>
        )}
      </svg>
    </button>
  );

  return (
    <figure
      dir="ltr"
      {...props}
      className={`shiki not-prose relative my-4 overflow-hidden rounded-xl border bg-fd-card text-sm shadow-sm ${className ?? ''}`}
    >
      {title ? (
        <div className="flex h-9.5 items-center gap-2 border-b px-4 text-fd-muted-foreground">
          {icon && <div className="[&_svg]:size-3.5" dangerouslySetInnerHTML={{ __html: icon }} />}
          <figcaption className="flex-1 truncate">{title}</figcaption>
          <div className="-me-2">{copyButton}</div>
        </div>
      ) : (
        <div className="absolute top-3 right-2 text-fd-muted-foreground">{copyButton}</div>
      )}
      <div
        ref={scroller}
        className={`code-scroll fd-scroll-container overflow-auto ${title ? '' : 'me-10'}`}
        role="group"
        aria-label={title ?? 'Code example'}
        tabIndex={0}
      >
        {children}
      </div>
    </figure>
  );
}
