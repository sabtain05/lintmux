import type { Reporter, RunResult, Severity } from '../types.js';

function escapeData(value: string): string {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(value: string): string {
  return escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function githubCommand(severity: Severity): 'error' | 'warning' | 'notice' {
  if (severity === 'error') {
    return 'error';
  }
  if (severity === 'warning') {
    return 'warning';
  }
  return 'notice';
}

export const githubReporter: Reporter = {
  name: 'github',
  format(result: RunResult): string {
    const lines: string[] = [];
    for (const diag of result.diagnostics) {
      const cmd = githubCommand(diag.severity);
      const title = diag.rule ? `${diag.source} (${diag.rule})` : diag.source;
      const props = [
        `file=${escapeProperty(diag.file)}`,
        `line=${diag.line}`,
        `col=${diag.column}`,
      ];
      if (diag.endLine !== undefined) {
        props.push(`endLine=${diag.endLine}`);
      }
      if (diag.endColumn !== undefined) {
        props.push(`endColumn=${diag.endColumn}`);
      }
      props.push(`title=${escapeProperty(title)}`);
      lines.push(`::${cmd} ${props.join(',')}::${escapeData(diag.message)}`);
    }
    for (const pe of result.providerErrors) {
      lines.push(`::error title=${escapeProperty(`lintmux (${pe.provider})`)}::${escapeData(pe.error)}`);
    }
    return lines.join('\n');
  },
};
