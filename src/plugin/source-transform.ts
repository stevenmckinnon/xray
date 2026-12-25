/**
 * Stamp `data-xray-src="file:line:col"` onto DOM-producing JSX elements.
 *
 * A finding is only actionable if you can get to the line that caused it. React
 * dropped `_debugSource` in 19, so we add our own attribute in dev — the same
 * trick the JSX source plugin used, narrowed to real DOM elements so component
 * props, and other renderers' own elements, are never touched.
 */

import { posix, win32 } from 'node:path';
import { parse } from '@babel/parser';
import MagicString from 'magic-string';
import { CLAIMED_ELSEWHERE, DOM_ELEMENTS } from './dom-elements.js';

interface Node {
  type: string;
  start?: number;
  end?: number;
  loc?: { start: { line: number; column: number } };
  [key: string]: unknown;
}

/** `parent` is the JSX element `node` is written inside, however deep in expressions. */
function walk(node: Node, parent: JsxParent | null, visit: (n: Node, parent: JsxParent | null) => void): void {
  visit(node, parent);
  const inside = node.type === 'JSXElement' ? { element: node, parent } : parent;
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === 'object' && typeof (child as Node).type === 'string') {
          walk(child as Node, inside, visit);
        }
      }
    } else if (value && typeof value === 'object' && typeof (value as Node).type === 'string') {
      walk(value as Node, inside, visit);
    }
  }
}

interface JsxParent {
  element: Node;
  parent: JsxParent | null;
}

/**
 * Whether React DOM will be the one to create this element.
 *
 * Lowercase is not enough. Other renderers have lowercase elements too, and an attribute
 * they do not expect can be fatal: React Three Fiber 8 reads `data-xray-src` on `<mesh>`
 * as the path `mesh.data.xray.src`, throws, and takes the app with it. So the name has to
 * be one the DOM has. A hyphen is enough on its own, since only custom elements have one.
 *
 * A few names belong to both. Those count only when written directly inside an element
 * that is the DOM's, because leaving a source link out costs less than a broken app.
 */
function isDomElement({ element, parent }: JsxParent): boolean {
  const name = (element['openingElement'] as Node)['name'] as Node;
  const raw = name['name'];
  if (name.type !== 'JSXIdentifier' || typeof raw !== 'string') return false;
  if (CLAIMED_ELSEWHERE.has(raw)) return parent !== null && isDomElement(parent);
  return DOM_ELEMENTS.has(raw) || /^[a-z].*-/.test(raw);
}

/**
 * `id` as it is written into the page: relative to `root`, with `../` for a sibling
 * package in a monorepo. Both dev servers' open-in-editor endpoints resolve that.
 *
 * Forward slashes on Windows too, so a recording made there matches one from CI. Told by
 * the shape of the root and not by the platform, because Vite and webpack disagree about
 * the slashes on Windows. A file on another drive has no relative path, and stays absolute.
 */
export function sourcePath(id: string, root: string): string {
  if (/^([a-z]:|[\\/]{2})/i.test(root)) {
    return (win32.isAbsolute(id) ? win32.relative(root, id) : id).replaceAll('\\', '/');
  }
  return posix.isAbsolute(id) ? posix.relative(root, id) : id;
}

/**
 * Null when the file does not parse, and it is then left as it is.
 *
 * No one setting takes every decorator in use: the legacy one has no `export @dec class`,
 * and the current one has no parameter decorators.
 */
function parseModule(code: string, types: 'typescript' | 'flow'): Node | null {
  for (const decorators of ['decorators-legacy', 'decorators'] as const) {
    try {
      return parse(code, {
        sourceType: 'module',
        allowReturnOutsideFunction: true,
        plugins: ['jsx', types, decorators, 'decoratorAutoAccessors', 'deferredImportEvaluation'],
      }) as unknown as Node;
    } catch {
      // Try the other one.
    }
  }
  return null;
}

export function injectSource(
  code: string,
  id: string,
  root: string,
): { code: string; map: ReturnType<MagicString['generateMap']> } | null {
  if (!code.includes('<')) return null;

  const ast = parseModule(code, /\.tsx?$/.test(id) ? 'typescript' : 'flow');
  if (!ast) return null; // let the real transform report the syntax error

  const file = sourcePath(id, root);
  const s = new MagicString(code);
  let touched = false;

  walk(ast, null, (element, parent) => {
    if (element.type !== 'JSXElement' || !isDomElement({ element, parent })) return;
    const node = element['openingElement'] as Node;
    const name = node['name'] as Node;
    const attrs = (node['attributes'] as Node[] | undefined) ?? [];
    if (attrs.some((a) => a.type === 'JSXAttribute' && (a['name'] as Node | undefined)?.['name'] === 'data-xray-src')) {
      return;
    }
    const end = name.end;
    const loc = node.loc?.start;
    if (end === undefined || !loc) return;
    s.appendLeft(end, ` data-xray-src="${file}:${loc.line}:${loc.column + 1}"`);
    touched = true;
  });

  if (!touched) return null;
  return { code: s.toString(), map: s.generateMap({ hires: true, source: id }) };
}
