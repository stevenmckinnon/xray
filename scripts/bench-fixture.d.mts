export interface FixtureOptions {
  seed?: number;
  /** List rows in the table, at nine elements each. */
  rows?: number;
  /** Component classes in the stylesheet. */
  components?: number;
}

/** A complete HTML document, the same one every time for the same options. */
export function buildFixture(options?: FixtureOptions): string;

/** `cards` elements that each have a rule of their own for dark, or none of them if not `themed`. */
export function buildCards(cards: number, options?: { themed?: boolean }): string;
