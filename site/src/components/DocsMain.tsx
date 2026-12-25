'use client';

import type { ComponentProps } from 'react';

/**
 * Fumadocs' page container, inside a `<main>`.
 *
 * Its own container is a bare `<article>`, which left every docs page without a main
 * landmark and the skip link with nowhere to go. The class names on the article are
 * Fumadocs' own; only the grid placement moves out to the wrapper.
 */
export function DocsMain({ className: _className, ...props }: ComponentProps<'article'>) {
  return (
    <main id="main" tabIndex={-1} className="[grid-area:main]">
      <article
        id="nd-page"
        {...props}
        className="mx-auto flex w-full max-w-[900px] flex-col gap-4 px-4 py-6 md:px-6 md:pt-8 xl:px-8 xl:pt-14"
      />
    </main>
  );
}
