/**
 * GitHub Actions workflow commands, one per finding.
 *
 * The runner reads these from the log and pins each to a line of the pull
 * request. Format and escaping:
 * https://docs.github.com/actions/reference/workflow-commands-for-github-actions
 */

import { displayMessage, displayValue, KIND_LABEL, type RecordedFinding } from '../shared/recording.js';

export type AnnotationLevel = 'error' | 'warning' | 'notice';

function escapeData(text: string): string {
  return text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(text: string): string {
  return escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

/** An annotation about the run rather than about a line. */
export function runAnnotation(level: AnnotationLevel, title: string, message: string): string {
  return `::${level} title=${escapeProperty(title)}::${escapeData(message)}`;
}

export function annotation(
  finding: RecordedFinding,
  level: AnnotationLevel,
  mapFile: (file: string) => string = (file) => file,
): string {
  const properties: string[] = [];
  if (finding.file) {
    properties.push(`file=${escapeProperty(mapFile(finding.file))}`);
    if (finding.line !== null) {
      properties.push(`line=${finding.line}`);
      if (finding.column !== null) properties.push(`col=${finding.column}`);
    }
  }
  properties.push(`title=${escapeProperty(`${KIND_LABEL[finding.kind]} ${finding.prop}`)}`);

  // With no line to pin it to, the element is the only clue to where it is.
  const where = !finding.file
    ? ` (${finding.example}, no source location)`
    : finding.exact
      ? ''
      : ` (on ${finding.example}, a child of this element)`;
  const message = `${finding.prop}: ${displayValue(finding)} - ${displayMessage(finding)}${where}`;
  return `::${level} ${properties.join(',')}::${escapeData(message)}`;
}
