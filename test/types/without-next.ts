/** Compiled, never run, by `test/next-types.test.ts`, in a project with no Next in it. */
import xray from '@stevenmckinnon/xray';
import { withXray, type NextConfigLike } from '@stevenmckinnon/xray/next';

export const vite = xray({ source: false, ignore: ['.qr', '[data-brand]'] });
// @ts-expect-error
export const one = xray({ ignore: '.qr' });
export const config: NextConfigLike = withXray();
