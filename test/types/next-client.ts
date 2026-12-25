/** Compiled, never run, by `test/next-types.test.ts`: the props of `<Xray />`. */
import { Xray } from '@stevenmckinnon/xray/next/client';

export const some = Xray({ ignore: ['.qr', '[data-brand]'], axisMinTokens: 2 });
// @ts-expect-error
export const one = Xray({ ignore: '.qr' });
