/** Compiled, never run, by `test/next-types.test.ts`: the console API as a consumer calls it. */
import type {} from '@stevenmckinnon/xray/client';

const el = document.querySelector('button');
if (el) window.__xray?.pin(el);
window.__xray?.unpin();
export const on: boolean | undefined = window.__xray?.active;
export const props: string[] | undefined = window.__xray?.inspect(document.body).findings.map((f) => f.prop);
export const sweep = window.__xray?.recordAsync({ minSeverity: 'high', signal: new AbortController().signal });

const report = window.__xray?.inspect(document.body);
export const high: number | undefined = report?.counts.high;
export const wrongIn: string[] | undefined = report?.findings[0]?.variants?.wrongIn;
export const wrote: string | undefined = report?.findings[0]?.specified?.value;
export const why: string[] | undefined = window.__xray?.diagnose().dismissedAxes.map((axis) => `${axis.name}: ${axis.why}`);
export const text: string | undefined = window.__xray?.report({ perFile: 3, maxElements: 100 });
export const ignored: string | null | undefined = report?.ignored?.reason;
export const left: number | undefined = window.__xray?.diagnose().ignored.elements;

// @ts-expect-error
window.__xray?.pin('button');
// @ts-expect-error
window.__xray?.unpin(el);
// @ts-expect-error
window.__xray?.report({ color: true });
// @ts-expect-error
if (window.__xray) window.__xray.active = true;
