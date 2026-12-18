import { colorize, supportsColor } from '../ansi.js';
import type { Diagnostic, Reporter, RunResult, Severity } from '../types.js';

function formatSeverity(sev: Severity, color: boolean): string {
  if (sev === 'error') {
    return colorize('error  ', 31, color);
  }
  if (sev === 'warning') {
    return colorize('warning', 33, color);
  }
  return colorize('info   ', 36, color);
}

export function formatPretty(result: RunResult, useColor = supportsColor()): string {
  const lines: string[] = [];

  if (result.diagnostics.length === 0 && result.providerErrors.length === 0) {
    const providersLabel =
      result.providersRun.length > 0 ? result.providersRun.join(', ') : 'none';
    lines.push(
      `${colorize('PASS', 32, useColor)} 0 problems (${providersLabel}) in ${result.stats.durationMs}ms`
    );
    return lines.join('\n');
  }

  const grouped = new Map<string, Diagnostic[]>();
  for (const diag of result.diagnostics) {
    const list = grouped.get(diag.file) ?? [];
    list.push(diag);
    grouped.set(diag.file, list);
  }

  for (const [file, items] of grouped) {
    lines.push(colorize(file, 1, useColor));
    for (const item of items) {
      const loc = `${item.line}:${item.column}`.padEnd(8);
      const sev = formatSeverity(item.severity, useColor);
      const src = item.mergedSources && item.mergedSources.length > 1
        ? item.mergedSources.join('+')
        : item.source;
      const meta = item.rule ? `${src}/${item.rule}` : src;
      lines.push(
        `  ${colorize(loc, 90, useColor)} ${sev}  ${item.message}  ${colorize(meta, 90, useColor)}`
      );
    }
    lines.push('');
  }

  if (result.providerErrors.length > 0) {
    lines.push(colorize('Provider Errors:', 31, useColor));
    for (const pe of result.providerErrors) {
      lines.push(`  [${pe.provider}] ${pe.error}`);
    }
    lines.push('');
  }

  const summaryParts = [
    `${result.stats.total} problem${result.stats.total === 1 ? '' : 's'}`,
    `(${result.stats.errors} error${result.stats.errors === 1 ? '' : 's'}, ${result.stats.warnings} warning${result.stats.warnings === 1 ? '' : 's'}${result.stats.info > 0 ? `, ${result.stats.info} info` : ''})`,
  ];
  if (result.stats.deduplicated > 0) {
    summaryParts.push(`[${result.stats.deduplicated} deduplicated]`);
  }
  summaryParts.push(`in ${result.stats.durationMs}ms`);
  lines.push(summaryParts.join(' '));

  return lines.join('\n');
}

export const prettyReporter: Reporter = {
  name: 'pretty',
  format(result: RunResult): string {
    return formatPretty(result);
  },
};
