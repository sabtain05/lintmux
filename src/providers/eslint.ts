import fs from 'node:fs';
import path from 'node:path';
import { stripAnsi } from '../ansi.js';
import type { Diagnostic, LintProvider, ProviderContext, Severity } from '../types.js';

interface EslintMessage {
  ruleId?: string | null;
  severity?: number;
  message?: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  fix?: unknown;
}

interface EslintFileResult {
  filePath?: string;
  messages?: EslintMessage[];
}

const ESLINT_CONFIG_FILES = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
];

function hasPackageJsonEslintConfig(cwd: string): boolean {
  const pkgPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return false;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      eslintConfig?: unknown;
    };
    return parsed.eslintConfig !== undefined;
  } catch {
    return false;
  }
}

function extractJsonArray(raw: string): string | null {
  const cleaned = stripAnsi(raw).trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) {
    return null;
  }
  return cleaned.slice(start, end + 1);
}

function mapSeverity(level: number | undefined): Severity {
  if (level === 1) {
    return 'warning';
  }
  if (level === 2) {
    return 'error';
  }
  return 'info';
}

export function parseEslintOutput(output: string): Diagnostic[] {
  const jsonSlice = extractJsonArray(output);
  if (!jsonSlice) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSlice);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];
  for (const entry of parsed as EslintFileResult[]) {
    if (!entry || typeof entry.filePath !== 'string' || !Array.isArray(entry.messages)) {
      continue;
    }
    for (const msg of entry.messages) {
      if (!msg || typeof msg.message !== 'string') {
        continue;
      }
      const diag: Diagnostic = {
        file: entry.filePath,
        line: typeof msg.line === 'number' && msg.line > 0 ? msg.line : 1,
        column: typeof msg.column === 'number' && msg.column > 0 ? msg.column : 1,
        severity: mapSeverity(msg.severity),
        message: msg.message,
        source: 'eslint',
      };
      if (typeof msg.endLine === 'number' && msg.endLine > 0) {
        diag.endLine = msg.endLine;
      }
      if (typeof msg.endColumn === 'number' && msg.endColumn > 0) {
        diag.endColumn = msg.endColumn;
      }
      if (typeof msg.ruleId === 'string' && msg.ruleId.length > 0) {
        diag.rule = msg.ruleId;
      }
      if (msg.fix !== undefined) {
        diag.fixable = true;
      }
      diagnostics.push(diag);
    }
  }

  return diagnostics;
}

export const eslintProvider: LintProvider = {
  name: 'eslint',
  detect(cwd: string): boolean {
    for (const file of ESLINT_CONFIG_FILES) {
      if (fs.existsSync(path.join(cwd, file))) {
        return true;
      }
    }
    return hasPackageJsonEslintConfig(cwd);
  },
  async lint(context: ProviderContext): Promise<Diagnostic[]> {
    const targets = context.files && context.files.length > 0 ? context.files : ['.'];
    const args = ['--format', 'json', '--no-color', ...targets];
    const result = await context.exec('eslint', args, {
      cwd: context.cwd,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
    });

    if (result.cancelled) {
      return [];
    }
    if (result.notFound) {
      throw new Error('eslint binary not found in local node_modules/.bin or PATH');
    }
    if (result.timedOut) {
      throw new Error(`eslint timed out after ${context.timeoutMs}ms`);
    }

    const diagnostics = parseEslintOutput(result.stdout);
    if (diagnostics.length === 0 && result.exitCode !== null && result.exitCode >= 2) {
      const errText = stripAnsi(result.stderr || result.stdout).trim();
      throw new Error(errText || `eslint exited with code ${result.exitCode}`);
    }

    return diagnostics;
  },
};
