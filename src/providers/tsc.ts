import fs from 'node:fs';
import path from 'node:path';
import { stripAnsi } from '../ansi.js';
import type { Diagnostic, LintProvider, ProviderContext, Severity } from '../types.js';

const TSC_PAREN_RE = /^(.+?)\((\d+),(\d+)\):\s+(error|warning|message)\s+(TS\d+):\s*(.+)$/;
const TSC_COLON_RE = /^(.+?):(\d+):(\d+)\s+-\s+(error|warning|message)\s+(TS\d+):\s*(.+)$/;

function mapSeverity(raw: string): Severity {
  if (raw === 'warning') {
    return 'warning';
  }
  if (raw === 'message') {
    return 'info';
  }
  return 'error';
}

export function parseTscOutput(output: string): Diagnostic[] {
  const cleaned = stripAnsi(output);
  const lines = cleaned.split(/\r?\n/);
  const diagnostics: Diagnostic[] = [];

  for (const rawLine of lines) {
    const match = rawLine.match(TSC_PAREN_RE) ?? rawLine.match(TSC_COLON_RE);
    if (match) {
      diagnostics.push({
        file: match[1].trim(),
        line: Number.parseInt(match[2], 10),
        column: Number.parseInt(match[3], 10),
        severity: mapSeverity(match[4]),
        rule: match[5],
        message: match[6].trim(),
        source: 'tsc',
      });
    } else if (/^\s{2,}/.test(rawLine) && diagnostics.length > 0) {
      const detail = rawLine.trim();
      if (detail) {
        const last = diagnostics[diagnostics.length - 1];
        last.message = `${last.message} ${detail}`;
      }
    }
  }

  return diagnostics;
}

export const tscProvider: LintProvider = {
  name: 'tsc',
  detect(cwd: string): boolean {
    return fs.existsSync(path.join(cwd, 'tsconfig.json'));
  },
  async lint(context: ProviderContext): Promise<Diagnostic[]> {
    const result = await context.exec('tsc', ['--noEmit', '--pretty', 'false'], {
      cwd: context.cwd,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
    });

    if (result.cancelled) {
      return [];
    }
    if (result.notFound) {
      throw new Error('tsc binary not found in local node_modules/.bin or PATH');
    }
    if (result.timedOut) {
      throw new Error(`tsc timed out after ${context.timeoutMs}ms`);
    }

    const combined = [result.stdout, result.stderr].filter(Boolean).join('\n');
    const diagnostics = parseTscOutput(combined);

    if (context.files && context.files.length > 0) {
      const targets = new Set(
        context.files.map((f) => path.resolve(context.cwd, f))
      );
      return diagnostics.filter((d) =>
        targets.has(path.resolve(context.cwd, d.file))
      );
    }

    return diagnostics;
  },
};
