import type { CSSProperties, ReactNode } from 'react';

/**
 * A real element carrying one value chosen to earn the verdict beside it.
 *
 * Each was checked against the engine at all six combinations of theme and density, and
 * reports the same thing in every one:
 *
 * | verdict   | property       | value              | because                                     |
 * | --------- | -------------- | ------------------ | ------------------------------------------- |
 * | locked    | `height`       | `36px`             | equals `--control-height` at regular only   |
 * | off-scale | `background`   | `#7ed4fd`          | ΔE 0.003 from `--surface-accent` in blueprint |
 * | drift     | `border-width` | `1px`              | equals `--border-width-hairline`, a constant |
 * | tokenised | `padding`      | `var(--spacing-2)` | it is a `var()`                             |
 *
 * The first two only hold in one variant, so `scope` pins that variant around the element,
 * the way a nested theme provider does in an app. Switching the page leaves them alone.
 */
export function VerdictSpecimen({
  css,
  code,
  scope,
  children,
}: {
  css: CSSProperties;
  /** The declaration that earns the verdict, as written. */
  code: string;
  scope?: { 'data-theme'?: 'blueprint'; 'data-density'?: 'regular' };
  children?: ReactNode;
}) {
  return (
    <div className="specimen">
      <div className="specimen-stage" {...scope}>
        <div className="verdict-specimen" style={css} aria-hidden="true">
          {children}
        </div>
      </div>
      <code>{code}</code>
    </div>
  );
}
