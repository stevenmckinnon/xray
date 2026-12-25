/**
 * The element names a browser's DOM has, spelled as JSX spells them.
 *
 * Static, because a build step has no DOM to ask. Taken in December 2026 from:
 *
 * - HTML: the index of elements in the HTML Living Standard,
 *   https://html.spec.whatwg.org/multipage/indices.html#elements-3
 * - Obsolete HTML: the standard's list of non-conforming features, limited to what
 *   browsers still parse, https://html.spec.whatwg.org/multipage/obsolete.html
 * - SVG: the SVG 2 element index, https://www.w3.org/TR/SVG2/eltindex.html, with the
 *   Filter Effects and SVG Animations elements it links to
 *
 * Checked against the `html-tag-names` and `svg-tag-names` packages. A name missing from
 * here costs that element its source link, and nothing else.
 */

const names = (list: string): string[] => list.trim().split(/\s+/);

const HTML = names(`
  a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col
  colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3
  h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark math menu meta meter
  nav noscript object ol optgroup option output p picture pre progress q rp rt ruby s samp script search section select
  slot small source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr
  track u ul var video wbr
`);

const OBSOLETE_HTML = names(`
  acronym applet basefont bgsound big center dir font frame frameset listing marquee nobr noembed noframes param
  plaintext rb rtc strike tt xmp
`);

const SVG = names(`
  a animate animateMotion animateTransform audio canvas circle clipPath defs desc discard ellipse feBlend
  feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight
  feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset
  fePointLight feSpecularLighting feSpotLight feTile feTurbulence filter foreignObject g iframe image line
  linearGradient marker mask metadata mpath path pattern polygon polyline radialGradient rect script set stop style svg
  switch symbol text textPath title tspan use video view
`);

export const DOM_ELEMENTS: ReadonlySet<string> = new Set([...HTML, ...OBSOLETE_HTML, ...SVG]);

/**
 * DOM names that another React renderer uses for something else.
 *
 * React Three Fiber makes an element of every three.js class, which gives it `Audio`,
 * `Line`, `Path` and `Source`, and `Font` and `Text` for apps that register those from
 * three-stdlib and troika-three-text. Pixi's renderer has a `text` as well.
 */
export const CLAIMED_ELSEWHERE: ReadonlySet<string> = new Set(['audio', 'font', 'line', 'path', 'source', 'text']);
