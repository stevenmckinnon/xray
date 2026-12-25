/** Compiled, never run, by `test/next-types.test.ts`, in a project with no Next in it. */
import xray from '@stevenmckinnon/xray';
import { withXray, type NextConfigLike } from '@stevenmckinnon/xray/next';

export const vite = xray({ source: false });
export const config: NextConfigLike = withXray();
