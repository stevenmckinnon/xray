/**
 * The overlay panel, redrawn in HTML for the docs.
 *
 * Drawn rather than screenshotted so it stays sharp, follows the page's theme, and keeps its
 * text selectable. It shows a recording: `src/data/report.json`, real `inspect()` output from
 * the playground. The landing page does not use it, because there the overlay itself is one
 * press away.
 */

export interface PanelVariant {
  label: string;
  value: string;
  active?: boolean;
  wrong?: boolean;
}

export interface PanelFinding {
  prop: string;
  value: string;
  kind: string;
  message: string;
  tokens: string[];
  variants?: PanelVariant[];
}

export interface PanelReport {
  tag: string;
  source: string | null;
  counts: Record<string, number>;
  axes: { name: string; variants: { label: string; active?: boolean }[] }[];
  findings: PanelFinding[];
}

/** xray joins clauses with a colon when it shows a message. The recording predates that. */
const plain = (message: string) => message.replace(/\s*\u2014\s*/g, ': ');

export function PanelView({ report }: { report: PanelReport }) {
  return (
    <figure className="panel m-0" aria-label={`An xray report for ${report.tag}`}>
      <div className="panel-head">
        <span className="panel-tag">{report.tag}</span>
        <span className="panel-counts">
          {Object.entries(report.counts).map(([kind, count]) => (
            <span className="badge" data-kind={kind} key={kind}>
              {count} {kind}
            </span>
          ))}
        </span>
      </div>

      {report.source && <span className="panel-src">{report.source}</span>}

      {report.axes.map((axis) => (
        <div className="panel-axes" key={axis.name}>
          <span className="panel-axis">{axis.name}</span>
          {axis.variants.map((variant) => (
            <span className="panel-chip" data-on={variant.active || undefined} key={variant.label}>
              {variant.label}
            </span>
          ))}
        </div>
      ))}

      {report.findings.map((finding) => (
        <div className="finding" key={finding.prop}>
          <div className="finding-row">
            <span>{finding.prop}</span>
            <span className="finding-val">{finding.value}</span>
            <span className="badge" data-kind={finding.kind}>
              {finding.kind}
            </span>
          </div>
          <div className="finding-msg">{plain(finding.message)}</div>
          {finding.tokens.length > 0 && <div className="finding-tokens">{finding.tokens.join('  ')}</div>}
          {finding.variants && finding.variants.length > 0 && (
            <table className="variant-table">
              <tbody>
                {finding.variants.map((variant) => (
                  <tr key={variant.label} data-active={variant.active || undefined} data-wrong={variant.wrong || undefined}>
                    <th scope="row">
                      {variant.label}
                      {variant.active ? ' ·' : ''}
                    </th>
                    <td className="v">{variant.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}

      <figcaption className="panel-foot">Captured from the xray playground</figcaption>
    </figure>
  );
}
