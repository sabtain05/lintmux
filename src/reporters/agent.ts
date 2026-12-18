import type { Diagnostic, Reporter, RunResult, Severity } from '../types.js';

interface CompactDiagnostic {
  f: string;
  l: number;
  c: number;
  s: 'E' | 'W' | 'I';
  src: string;
  r?: string;
  m: string;
  fix?: 1;
}

interface AgentPayload {
  ok: boolean;
  n: number;
  e: number;
  w: number;
  i?: number;
  dedup?: number;
  d: CompactDiagnostic[];
  err?: Array<{ p: string; m: string }>;
}

function shortSeverity(sev: Severity): 'E' | 'W' | 'I' {
  if (sev === 'error') {
    return 'E';
  }
  if (sev === 'warning') {
    return 'W';
  }
  return 'I';
}

function toCompact(diag: Diagnostic): CompactDiagnostic {
  const entry: CompactDiagnostic = {
    f: diag.file,
    l: diag.line,
    c: diag.column,
    s: shortSeverity(diag.severity),
    src: diag.mergedSources && diag.mergedSources.length > 1
      ? diag.mergedSources.join('+')
      : diag.source,
    m: diag.message,
  };
  if (diag.rule) {
    entry.r = diag.rule;
  }
  if (diag.fixable) {
    entry.fix = 1;
  }
  return entry;
}

export const agentReporter: Reporter = {
  name: 'agent',
  format(result: RunResult): string {
    const payload: AgentPayload = {
      ok: result.stats.errors === 0 && result.providerErrors.length === 0,
      n: result.stats.total,
      e: result.stats.errors,
      w: result.stats.warnings,
      d: result.diagnostics.map(toCompact),
    };
    if (result.stats.info > 0) {
      payload.i = result.stats.info;
    }
    if (result.stats.deduplicated > 0) {
      payload.dedup = result.stats.deduplicated;
    }
    if (result.providerErrors.length > 0) {
      payload.err = result.providerErrors.map((pe) => ({
        p: pe.provider,
        m: pe.error,
      }));
    }
    return JSON.stringify(payload);
  },
};
