'use client';

import { TOC, TOCPopover, type TOCPopoverProps, type TOCProps } from 'fumadocs-ui/layouts/docs/page/slots/toc';

/**
 * Fumadocs' table of contents, as navigation.
 *
 * Its own markup is a bare `div`, and on narrow screens a second top-level `<header>`, which
 * read as a second page banner. `contents` keeps the wrapper out of the layout grid,
 * and each one is hidden outright at the widths the other covers.
 */
export function DocsToc(props: TOCProps) {
  return (
    <nav aria-label="On this page" className="hidden xl:contents">
      <TOC {...props} />
    </nav>
  );
}

export function DocsTocPopover(props: TOCPopoverProps) {
  return (
    <nav aria-label="On this page" className="contents xl:hidden">
      <TOCPopover {...props} />
    </nav>
  );
}
