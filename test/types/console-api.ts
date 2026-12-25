/** Compiled, never run, by `test/next-types.test.ts`: the console API as a consumer calls it. */
import type {} from '@stevenmckinnon/xray/client';

const el = document.querySelector('button');
if (el) window.__xray?.pin(el);
window.__xray?.unpin();
export const on: boolean | undefined = window.__xray?.active;
export const props: string[] | undefined = window.__xray?.inspect(document.body).findings.map((f) => f.prop);
export const sweep = window.__xray?.recordAsync({ minSeverity: 'high', signal: new AbortController().signal });

// @ts-expect-error
window.__xray?.pin('button');
// @ts-expect-error
window.__xray?.unpin(el);
// @ts-expect-error
if (window.__xray) window.__xray.active = true;
