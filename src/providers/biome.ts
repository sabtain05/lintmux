import fs from 'node:fs';
import path from 'node:path';
import { stripAnsi } from '../ansi.js';
import type { Diagnostic, LintProvider, ProviderContext, Severity } from '../types.js';

interface BiomeLocation {
  path?: { file?: string };
  span?: [number, number] | { start?: number; end?: number };
  sourceCode?: string;
  start?: { line?: number; column?: number };
  end?: { line?: number; column?: number };
}

interface BiomeDiagnostic {
  category?: string;
  severity?: string;
  description?: string;
  message?: Array<{ content?: string }> | string;
  location?: BiomeLocation;
  tags?: string[];
}

interface BiomeJsonPayload {
  diagnostics?: BiomeDiagnostic[];
}

const BIOME_CONFIG_FILES = ['biome.json', 'biome.jsonc'];

function extractJsonObject(raw: string): string | null {
  const cleaned = stripAnsi(raw).trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    return null;
  }
  return cleaned.slice(start, end + 1);
}

function mapSeverity(raw: string | undefined): Severity {
  const lower = (raw ?? '').toLowerCase();
  if (lower === 'warning') {
    return 'warning';
  }
  if (lower === 'information' || lower === 'info' || lower === 'hint') {
    return 'info';
  }
  return 'error';
}

function offsetToLineCol(source: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let column = 1;
  for (let i = 0; i < clamped; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      column = 1;
    } else {
      column++;
    }
  }
  return { line, column };
}

function extractBiomeMessage(diag: BiomeDiagnostic): string {
  if (typeof diag.description === 'string' && diag.description.trim().length > 0) {
    return diag.description.trim();
  }
  if (typeof diag.message === 'string' && diag.message.trim().length > 0) {
    return diag.message.trim();
  }
  if (Array.isArray(diag.message)) {
    return diag.message
      .map((part) => (typeof part?.content === 'string' ? part.content : ''))
      .join('')
      .trim();
  }
  return diag.category ?? 'Biome diagnostic';
}

export function parseBiomeOutput(output: string): Diagnostic[] {
  const jsonSlice = extractJsonObject(output);
  if (!jsonSlice) {
    return [];
  }

  let parsed: BiomeJsonPayload;
  try {
    parsed = JSON.parse(jsonSlice) as BiomeJsonPayload;
  } catch {
    return [];
  }

  if (!parsed || !Array.isArray(parsed.diagnostics)) {
    return [];
  }

  const diagnostics: Diagnostic[] = [];
  for (const item of parsed.diagnostics) {
    if (!item || !item.location) {
      continue;
    }
    const file = item.location.path?.file ?? '.';
    let line = 1;
    let column = 1;
    let endLine: number | undefined;
    let endColumn: number | undefined;

    if (item.location.start && typeof item.location.start.line === 'number') {
      line = item.location.start.line;
      column = item.location.start.column ?? 1;
      if (item.location.end && typeof item.location.end.line === 'number') {
        endLine = item.location.end.line;
        endColumn = item.location.end.column;
      }
    } else if (item.location.span && typeof item.location.sourceCode === 'string') {
      const startOffset = Array.isArray(item.location.span)
        ? item.location.span[0]
        : (item.location.span.start ?? 0);
      const endOffset = Array.isArray(item.location.span)
        ? item.location.span[1]
        : item.location.span.end;
      const startPos = offsetToLineCol(item.location.sourceCode, startOffset);
      line = startPos.line;
      column = startPos.column;
      if (typeof endOffset === 'number' && endOffset >= startOffset) {
        const endPos = offsetToLineCol(item.location.sourceCode, endOffset);
        endLine = endPos.line;
        endColumn = endPos.column;
      }
    }

    const diag: Diagnostic = {
      file,
      line,
      column,
      severity: mapSeverity(item.severity),
      message: extractBiomeMessage(item),
      source: 'biome',
    };
    if (endLine !== undefined) {
      diag.endLine = endLine;
    }
    if (endColumn !== undefined) {
      diag.endColumn = endColumn;
    }
    if (item.category) {
      diag.rule = item.category;
    }
    if (Array.isArray(item.tags) && item.tags.includes('fixable')) {
      diag.fixable = true;
    }
    diagnostics.push(diag);
  }

  return diagnostics;
}

export const biomeProvider: LintProvider = {
  name: 'biome',
  detect(cwd: string): boolean {
    return BIOME_CONFIG_FILES.some((file) => fs.existsSync(path.join(cwd, file)));
  },
  async lint(context: ProviderContext): Promise<Diagnostic[]> {
    const targets = context.files && context.files.length > 0 ? context.files : ['.'];
    const args = ['check', '--reporter=json', '--colors=off', ...targets];
    const result = await context.exec('biome', args, {
      cwd: context.cwd,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
    });

    if (result.cancelled) {
      return [];
    }
    if (result.notFound) {
      throw new Error('biome binary not found in local node_modules/.bin or PATH');
    }
    if (result.timedOut) {
      throw new Error(`biome timed out after ${context.timeoutMs}ms`);
    }

    const combined = result.stdout.trim() ? result.stdout : result.stderr;
    return parseBiomeOutput(combined);
  },
};
