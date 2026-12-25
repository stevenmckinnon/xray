/**
 * The overlay panel, redrawn in HTML for the docs.
 *
 * Drawn rather than screenshotted so it stays sharp, follows the page's theme, and keeps its
 * text selectable. It shows a recording: `src/data/report.json`, real `inspect()` output from
 * the playground. The landing page does not use it, because there the overlay itself is one
 * press away.
 */

export interface PanelFinding {
  prop: string;
  computed: string;
  specified: { value: string } | null;
  kind: string;
  message: string;
  tokens: string[];
  variants: {
    axis: string;
    values: { label: string; value: string; unset: boolean; wrong: boolean; active: boolean }[];
  } | null;
}

export interface PanelReport {
  tag: string;
  source: string | null;
  findings: PanelFinding[];
}

/** What the overlay calls each `kind`, in the order it lists them: in a count, then on a finding. */
const VERDICTS: Record<string, [count: string, label: string]> = {
  'variant-locked': ['locked', 'Locked'],
  unresolved: ['missing', 'Missing token'],
  'off-scale': ['off-scale', 'Off-scale'],
  literal: ['drift', 'Drift'],
  untokenized: ['untokenised', 'Untokenised'],
};
const ORDER = Object.keys(VERDICTS);

const others = (count: number) => `${count} more token${count === 1 ? ' has' : 's have'} this value`;

/** `show` names the properties to list. The counts are always of every finding. */
export function PanelView({ report, show }: { report: PanelReport; show: string[] }) {
  const findings = report.findings.filter((finding) => finding.kind in VERDICTS);
  const shown = findings
    .filter((finding) => show.includes(finding.prop))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  // Every axis a value is locked to, with the variant the element was in.
  const axes = new Map(findings.flatMap(({ variants }) => (variants ? [[variants.axis, variants.values]] : [])));

  return (
    <figure className="panel m-0" aria-label={`An xray report for ${report.tag}`}>
      <div className="panel-head">
        <span className="panel-tag">{report.tag}</span>
        <span className="panel-counts">
          {ORDER.map((kind) => [kind, findings.filter((finding) => finding.kind === kind).length] as const)
            .filter(([, count]) => count > 0)
            .map(([kind, count]) => (
              <span className="badge" data-kind={kind} key={kind}>
                {count} {VERDICTS[kind][0]}
              </span>
            ))}
        </span>
      </div>

      {report.source && <span className="panel-src">{report.source}</span>}

      {[...axes].map(([name, variants]) => (
        <div className="panel-axes" key={name}>
          <span className="panel-axis">{name}</span>
          {variants.map((variant) => (
            <span className="panel-chip" data-on={variant.active || undefined} key={variant.label}>
              {variant.label}
            </span>
          ))}
        </div>
      ))}

      {shown.map((finding) => (
        <div className="finding" key={finding.prop}>
          <div className="finding-row">
            <span>{finding.prop}</span>
            <span className="finding-val">{finding.specified?.value ?? finding.computed}</span>
            <span className="badge" data-kind={finding.kind}>
              {VERDICTS[finding.kind][1]}
            </span>
          </div>
          <div className="finding-msg">{finding.message}</div>
          {finding.tokens.length > 0 && <div className="finding-tokens">{finding.tokens[0]}</div>}
          {finding.tokens.length > 1 && <div className="finding-msg">{others(finding.tokens.length - 1)}</div>}
          {finding.variants && (
            <table className="variant-table">
              <tbody>
                {finding.variants.values.map((variant) => (
                  <tr key={variant.label} data-active={variant.active || undefined} data-wrong={variant.wrong || undefined}>
                    <th scope="row">
                      {variant.label}
                      {variant.active ? ' ·' : ''}
                    </th>
                    <td className="v">{variant.unset ? 'not set' : variant.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}

      <figcaption className="panel-foot">
        {shown.length < findings.length && `${shown.length} of its ${findings.length} findings. `}
        Captured from the xray playground
      </figcaption>
    </figure>
  );
}
