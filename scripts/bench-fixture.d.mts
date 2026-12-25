export interface FixtureOptions {
  seed?: number;
  /** List rows in the table, at nine elements each. */
  rows?: number;
  /** Component classes in the stylesheet. */
  components?: number;
}

/** A complete HTML document, the same one every time for the same options. */
export function buildFixture(options?: FixtureOptions): string;
