import path from 'node:path';
import { stripAnsi } from './ansi.js';
import type { Diagnostic, Severity } from './types.js';

const SEVERITY_RANK: Record<Severity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

export function normalizePath(file: string, cwd: string): string {
  const cleaned = stripAnsi(file).trim();
  if (!cleaned) {
    return '.';
  }
  const resolved = path.isAbsolute(cleaned) ? cleaned : path.resolve(cwd, cleaned);
  const rel = path.relative(cwd, resolved);
  const candidate = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : cleaned;
  return candidate.split(path.sep).join('/').replace(/^\.\//, '');
}

export function normalizeMessage(message: string): string {
  return stripAnsi(message)
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeDiagnostic(diagnostic: Diagnostic, cwd: string): Diagnostic {
  const normalized: Diagnostic = {
    file: normalizePath(diagnostic.file, cwd),
    line: Number.isFinite(diagnostic.line) && diagnostic.line > 0 ? Math.floor(diagnostic.line) : 1,
    column:
      Number.isFinite(diagnostic.column) && diagnostic.column > 0
        ? Math.floor(diagnostic.column)
        : 1,
    severity: diagnostic.severity,
    message: normalizeMessage(diagnostic.message),
    source: stripAnsi(diagnostic.source).trim() || 'unknown',
  };

  if (diagnostic.endLine !== undefined && diagnostic.endLine > 0) {
    normalized.endLine = Math.floor(diagnostic.endLine);
  }
  if (diagnostic.endColumn !== undefined && diagnostic.endColumn > 0) {
    normalized.endColumn = Math.floor(diagnostic.endColumn);
  }
  if (diagnostic.rule) {
    normalized.rule = stripAnsi(diagnostic.rule).trim();
  }
  if (diagnostic.fixable !== undefined) {
    normalized.fixable = diagnostic.fixable;
  }
  if (diagnostic.mergedSources && diagnostic.mergedSources.length > 0) {
    normalized.mergedSources = [...diagnostic.mergedSources];
  }
  return normalized;
}

function canonicalMessageKey(message: string): string {
  return message
    .toLowerCase()
    .replace(/[`'"]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenize(text: string): Set<string> {
  const tokens = canonicalMessageKey(text)
    .split(' ')
    .filter((token) => token.length > 2);
  return new Set(tokens);
}

function areMessagesEquivalent(a: Diagnostic, b: Diagnostic): boolean {
  const keyA = canonicalMessageKey(a.message);
  const keyB = canonicalMessageKey(b.message);
  if (keyA === keyB) {
    return true;
  }
  if (a.rule && b.rule && a.rule.toLowerCase() === b.rule.toLowerCase()) {
    return true;
  }
  if (keyA.includes(keyB) || keyB.includes(keyA)) {
    const minLen = Math.min(keyA.length, keyB.length);
    if (minLen >= 12) {
      return true;
    }
  }
  const tokensA = tokenize(a.message);
  const tokensB = tokenize(b.message);
  if (tokensA.size === 0 || tokensB.size === 0) {
    return false;
  }
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection++;
    }
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 && intersection / union >= 0.72;
}

function mergeTwo(primary: Diagnostic, incoming: Diagnostic): Diagnostic {
  const primaryRank = SEVERITY_RANK[primary.severity];
  const incomingRank = SEVERITY_RANK[incoming.severity];
  const best = incomingRank < primaryRank ? incoming : primary;
  const other = best === primary ? incoming : primary;

  const sources = new Set<string>([
    primary.source,
    ...(primary.mergedSources ?? []),
    incoming.source,
    ...(incoming.mergedSources ?? []),
  ]);

  const merged: Diagnostic = {
    ...best,
    message: best.message.length >= other.message.length ? best.message : other.message,
    rule: best.rule ?? other.rule,
    fixable: Boolean(primary.fixable || incoming.fixable) || undefined,
    endLine: best.endLine ?? other.endLine,
    endColumn: best.endColumn ?? other.endColumn,
  };

  if (sources.size > 1) {
    merged.mergedSources = [...sources].sort();
  }
  return merged;
}

export function sortDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => {
    if (a.file !== b.file) {
      return a.file.localeCompare(b.file);
    }
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    if (a.column !== b.column) {
      return a.column - b.column;
    }
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    if (a.source !== b.source) {
      return a.source.localeCompare(b.source);
    }
    return a.message.localeCompare(b.message);
  });
}

export function deduplicateDiagnostics(diagnostics: Diagnostic[]): {
  diagnostics: Diagnostic[];
  deduplicatedCount: number;
} {
  const buckets = new Map<string, Diagnostic[]>();
  let deduplicatedCount = 0;

  for (const item of diagnostics) {
    const bucketKey = `${item.file}:${item.line}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = [];
      buckets.set(bucketKey, bucket);
    }

    let mergedIndex = -1;
    for (let i = 0; i < bucket.length; i++) {
      const existing = bucket[i];
      const sameSourceExact =
        existing.source === item.source &&
        existing.column === item.column &&
        existing.rule === item.rule &&
        canonicalMessageKey(existing.message) === canonicalMessageKey(item.message);
      const crossSourceOverlap =
        existing.source !== item.source && areMessagesEquivalent(existing, item);

      if (sameSourceExact || crossSourceOverlap) {
        mergedIndex = i;
        break;
      }
    }

    if (mergedIndex >= 0) {
      bucket[mergedIndex] = mergeTwo(bucket[mergedIndex], item);
      deduplicatedCount++;
    } else {
      bucket.push(item);
    }
  }

  const flattened: Diagnostic[] = [];
  for (const bucket of buckets.values()) {
    for (const item of bucket) {
      flattened.push(item);
    }
  }

  return {
    diagnostics: sortDiagnostics(flattened),
    deduplicatedCount,
  };
}
