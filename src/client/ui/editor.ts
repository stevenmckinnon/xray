/**
 * Open a source location in the developer's editor, through whichever dev server
 * is serving the page.
 *
 * Both servers have an endpoint for this, at different paths. Asking one that is
 * not there puts a 404 in the network tab of someone else's app on every click,
 * so the server is identified from the page first and nothing is requested when
 * it cannot be.
 */

/** The URL that opens `source` (`path:line:column`), or null when no dev server is recognised. */
export function editorUrl(source: string): string | null {
  const vite = viteBase();
  if (vite !== null) return `${vite}/__open-in-editor?file=${encodeURIComponent(source)}`;

  const next = nextBase();
  if (next !== null) {
    const [, file, line, column] = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(source)!;
    const params = new URLSearchParams({ file: file!, line1: line ?? '1', column1: column ?? '1' });
    return `${next}/__nextjs_launch-editor?${params}`;
  }
  return null;
}

/** True only when the dev server accepted the request. */
export async function openInEditor(source: string): Promise<boolean> {
  const url = editorUrl(source);
  if (!url) return false;
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

/**
 * Everything before `/@vite/client`, which is the origin plus any configured
 * `base`. Usually a script tag; frameworks that boot from an inline module leave
 * no tag, but the browser still recorded the request.
 */
function viteBase(): string | null {
  const marker = '/@vite/client';
  const urls = [
    ...Array.from(document.scripts, (s) => s.src),
    ...performance.getEntriesByType('resource').map((e) => e.name),
  ];
  const hit = urls.find((url) => url.includes(marker));
  return hit ? hit.slice(0, hit.indexOf(marker)) : null;
}

/** The base path Next serves from: whatever precedes `/_next/` on this origin. */
function nextBase(): string | null {
  if (!(window as { next?: { version?: string } }).next?.version) return null;
  for (const script of Array.from(document.scripts)) {
    if (!script.src) continue;
    const url = new URL(script.src);
    const at = url.pathname.indexOf('/_next/');
    if (url.origin === location.origin && at !== -1) return url.pathname.slice(0, at);
  }
  return '';
}
