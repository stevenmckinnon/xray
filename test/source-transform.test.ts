import { describe, expect, it } from 'vitest';
import { injectSource, sourcePath } from '../src/plugin/source-transform';
import xrayLoader from '../src/next/loader';

/** The names of the elements that were stamped, in order. */
const stamped = (code: string, id = '/app/src/A.jsx') =>
  [...(injectSource(code, id, '/app')?.code ?? '').matchAll(/<([\w.:-]+) data-xray-src=/g)].map((m) => m[1]);

describe('which elements are stamped', () => {
  it.each(['div', 'button', 'h1', 'input', 'search', 'video', 'center'])('stamps the HTML element <%s>', (tag) => {
    expect(stamped(`x = <${tag} />`)).toEqual([tag]);
  });

  it.each(['svg', 'g', 'circle', 'linearGradient', 'foreignObject', 'clipPath', 'feGaussianBlur', 'textPath'])(
    'stamps the SVG element <%s>',
    (tag) => {
      expect(stamped(`x = <${tag} />`)).toEqual([tag]);
    },
  );

  it.each(['shadow-card', 'my-element'])('stamps the custom element <%s>', (tag) => {
    expect(stamped(`x = <${tag} />`)).toEqual([tag]);
  });

  // React Three Fiber 8 reads the attribute as a path into a three.js object, and throws.
  it.each(['mesh', 'boxGeometry', 'meshBasicMaterial', 'ambientLight', 'primitive', 'group', 'points', 'color'])(
    'leaves <%s>, which is another renderer’s',
    (tag) => {
      expect(stamped(`x = <${tag} args={[1]} />`)).toEqual([]);
      expect(stamped(`x = <div><${tag} /></div>`)).toEqual(['div']);
    },
  );

  it.each(['Button', 'motion.div', 'svg:rect', 'this.tag'])('leaves <%s>', (tag) => {
    expect(stamped(`x = <${tag} />`)).toEqual([]);
  });

  it('leaves fragments, and stamps what is in them', () => {
    expect(stamped('x = <><div /></>')).toEqual(['div']);
    expect(stamped('x = <Fragment><div /></Fragment>')).toEqual(['div']);
  });

  it('leaves an element that is already stamped', () => {
    expect(injectSource('x = <div data-xray-src="a:1:1" />', '/app/A.jsx', '/app')).toBeNull();
  });
});

// React Three Fiber's <line> is a THREE.Line, and SVG has one too.
describe('names the DOM shares with another renderer', () => {
  it('are stamped directly inside a DOM element', () => {
    expect(stamped('x = <svg><path d="" /><g><line /></g></svg>')).toEqual(['svg', 'path', 'g', 'line']);
    expect(stamped('x = <svg><>{on && <path />}{all.map((d) => <line d={d} />)}</></svg>')).toEqual(['svg', 'path', 'line']);
    expect(stamped('x = <video><source /></video>')).toEqual(['video', 'source']);
    expect(stamped('x = <div><audio><source /></audio></div>')).toEqual(['div', 'audio', 'source']);
  });

  it('are left alone anywhere else', () => {
    expect(stamped('x = <line />')).toEqual([]);
    expect(stamped('x = <><line /></>')).toEqual([]);
    expect(stamped('x = <group><line /></group>')).toEqual([]);
    expect(stamped('x = <line><path /></line>')).toEqual([]);
    expect(stamped('x = <div><Canvas><line /><audio /></Canvas></div>')).toEqual(['div']);
  });
});

it('the Next loader stamps Windows paths with forward slashes', () => {
  let out = '';
  xrayLoader.call(
    { resourcePath: 'C:\\app\\src\\B.tsx', rootContext: 'C:\\app', callback: (_, code) => void (out = code!) },
    'x = <div />',
  );
  expect(out).toBe('x = <div data-xray-src="src/B.tsx:1:5" />');
});

it('the Next loader leaves a file it has already been through', () => {
  const code = 'x = <div data-xray-src="src/A.jsx:1:5"><p>added by another loader</p></div>';
  let out = '';
  xrayLoader.call({ resourcePath: '/app/src/A.jsx', rootContext: '/app', callback: (_, c) => void (out = c!) }, code);
  expect(out).toBe(code);
});

it('the Next loader follows the same rule', () => {
  let out = '';
  xrayLoader.call(
    { resourcePath: '/app/src/A.jsx', rootContext: '/app', callback: (_, code) => void (out = code!) },
    'x = <div><Canvas><mesh /></Canvas></div>',
  );
  expect(out).toBe('x = <div data-xray-src="src/A.jsx:1:5"><Canvas><mesh /></Canvas></div>');
});

describe('the path a stamp carries', () => {
  it.each([
    ['/repo/web/src/A.tsx', '/repo/web', 'src/A.tsx'],
    ['/repo/web/src/A.tsx', '/repo/web/', 'src/A.tsx'],
    ['/src/A.tsx', '/', 'src/A.tsx'],
    // `web` is a prefix of `web-ui` and not a parent of it.
    ['/repo/web-ui/src/B.tsx', '/repo/web', '../web-ui/src/B.tsx'],
    ['/repo/packages/ui/B.tsx', '/repo/apps/web', '../../packages/ui/B.tsx'],
    ['virtual:page.jsx', '/repo/web', 'virtual:page.jsx'],
    // Webpack's spelling, then Vite's, then one of each.
    ['C:\\app\\src\\B.tsx', 'C:\\app', 'src/B.tsx'],
    ['C:/app/src/B.tsx', 'C:/app', 'src/B.tsx'],
    ['c:/app/src/B.tsx', 'C:\\app\\', 'src/B.tsx'],
    ['C:\\repo\\web-ui\\B.tsx', 'C:\\repo\\web', '../web-ui/B.tsx'],
    ['D:\\ui\\B.tsx', 'C:\\app', 'D:/ui/B.tsx'],
    ['\\\\host\\share\\app\\B.tsx', '\\\\host\\share\\app', 'B.tsx'],
    // A legal name everywhere but Windows.
    ['/app/odd\\name.tsx', '/app', 'odd\\name.tsx'],
  ])('%s in %s is %s', (id, root, expected) => {
    expect(sourcePath(id, root)).toBe(expected);
    expect(injectSource('x = <div />', id, root)?.code).toContain(`data-xray-src="${expected}:1:5"`);
  });
});

describe('newer syntax', () => {
  it.each([
    ['accessor', 'class A { accessor x = 1 }'],
    ['a decorator before export', '@dec export class A {}'],
    ['a decorator after export', 'export @dec class A {}'],
    ['import defer', 'import defer * as a from "a";'],
  ])('does not cost a file its stamps: %s', (_, code) => {
    for (const id of ['/app/A.jsx', '/app/A.tsx']) expect(stamped(`${code}\nx = <div />`, id)).toEqual(['div']);
  });

  it('takes a parameter decorator in TypeScript', () => {
    expect(stamped('class A { constructor(@inject() a) {} }\nx = <div />', '/app/A.tsx')).toEqual(['div']);
  });

  it('leaves a file that does not parse to the real transform', () => {
    expect(injectSource('x = <div', '/app/A.jsx', '/app')).toBeNull();
  });
});
