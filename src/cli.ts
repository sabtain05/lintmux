import path from 'node:path';
import { DiagnosticHub } from './hub.js';
import { startMcpServer } from './mcp.js';
import type { OutputFormat } from './types.js';

const VERSION = '1.0.0';
const VALID_FORMATS = new Set<OutputFormat>(['pretty', 'agent', 'json', 'sarif', 'github']);

export interface ParsedCliArgs {
  command: 'check' | 'detect' | 'mcp' | 'help' | 'version';
  files: string[];
  format: OutputFormat;
  cwd: string;
  providers?: string[];
  watch: boolean;
  debounceMs: number;
  timeoutMs: number;
  failOnWarning: boolean;
  dedupe: boolean;
  json: boolean;
}

export function parseCliArgs(argv: string[], defaultCwd = process.cwd()): ParsedCliArgs {
  const result: ParsedCliArgs = {
    command: 'check',
    files: [],
    format: 'pretty',
    cwd: path.resolve(defaultCwd),
    watch: false,
    debounceMs: 150,
    timeoutMs: 30_000,
    failOnWarning: false,
    dedupe: true,
    json: false,
  };

  let commandSet = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '-h' || arg === '--help') {
      result.command = 'help';
      return result;
    }
    if (arg === '-v' || arg === '--version') {
      result.command = 'version';
      return result;
    }
    if (arg === '--mcp') {
      result.command = 'mcp';
      commandSet = true;
      continue;
    }
    if (arg === '--agent') {
      result.format = 'agent';
      continue;
    }
    if (arg === '--json') {
      result.json = true;
      result.format = 'json';
      continue;
    }
    if (arg === '--watch' || arg === '-w') {
      result.watch = true;
      continue;
    }
    if (arg === '--fail-on-warning') {
      result.failOnWarning = true;
      continue;
    }
    if (arg === '--no-dedupe') {
      result.dedupe = false;
      continue;
    }

    if (arg === '--format' || arg === '-f') {
      const value = argv[++i];
      if (!value || !VALID_FORMATS.has(value as OutputFormat)) {
        throw new Error(
          `Invalid --format value "${value ?? ''}". Expected one of: pretty, agent, json, sarif, github`
        );
      }
      result.format = value as OutputFormat;
      continue;
    }
    if (arg.startsWith('--format=')) {
      const value = arg.slice('--format='.length);
      if (!VALID_FORMATS.has(value as OutputFormat)) {
        throw new Error(
          `Invalid --format value "${value}". Expected one of: pretty, agent, json, sarif, github`
        );
      }
      result.format = value as OutputFormat;
      continue;
    }

    if (arg === '--providers' || arg === '-p') {
      const value = argv[++i];
      if (!value) {
        throw new Error('Missing value for --providers');
      }
      result.providers = value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      continue;
    }
    if (arg.startsWith('--providers=')) {
      result.providers = arg
        .slice('--providers='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      continue;
    }

    if (arg === '--cwd') {
      const value = argv[++i];
      if (!value) {
        throw new Error('Missing value for --cwd');
      }
      result.cwd = path.resolve(defaultCwd, value);
      continue;
    }
    if (arg.startsWith('--cwd=')) {
      result.cwd = path.resolve(defaultCwd, arg.slice('--cwd='.length));
      continue;
    }

    if (arg === '--timeout') {
      const value = Number.parseInt(argv[++i] ?? '', 10);
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error('Invalid --timeout value');
      }
      result.timeoutMs = value;
      continue;
    }
    if (arg.startsWith('--timeout=')) {
      const value = Number.parseInt(arg.slice('--timeout='.length), 10);
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error('Invalid --timeout value');
      }
      result.timeoutMs = value;
      continue;
    }

    if (arg === '--debounce') {
      const value = Number.parseInt(argv[++i] ?? '', 10);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error('Invalid --debounce value');
      }
      result.debounceMs = value;
      continue;
    }
    if (arg.startsWith('--debounce=')) {
      const value = Number.parseInt(arg.slice('--debounce='.length), 10);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error('Invalid --debounce value');
      }
      result.debounceMs = value;
      continue;
    }

    if (!commandSet && (arg === 'check' || arg === 'detect' || arg === 'mcp')) {
      result.command = arg;
      commandSet = true;
      continue;
    }

    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }

    result.files.push(arg);
  }

  return result;
}

export function getHelpText(): string {
  return [
    `lintmux v${VERSION} - Zero-dependency diagnostic hub and MCP server`,
    '',
    'Usage:',
    '  lintmux check [files...] [options]',
    '  lintmux detect [--cwd <dir>] [--json]',
    '  lintmux --mcp [--cwd <dir>]',
    '',
    'Options:',
    '  --agent                     Shortcut for --format agent (compact LLM JSON)',
    '  -f, --format <fmt>          Output format: pretty | agent | json | sarif | github',
    '  -p, --providers <list>      Comma-separated providers (e.g. tsc,eslint,biome)',
    '  --cwd <dir>                 Working directory to inspect',
    '  -w, --watch                 Watch files and cancel stale runs automatically',
    '  --debounce <ms>             Watch debounce window in ms (default: 150)',
    '  --timeout <ms>              Per-provider timeout in ms (default: 30000)',
    '  --fail-on-warning           Exit with code 1 when warnings are present',
    '  --no-dedupe                 Disable cross-tool diagnostic deduplication',
    '  --mcp                       Start stdio MCP server for Cursor / Claude Code',
    '  -v, --version               Print version',
    '  -h, --help                  Show this help message',
  ].join('\n');
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  io: {
    stdout?: NodeJS.WritableStream;
    stderr?: NodeJS.WritableStream;
    cwd?: string;
  } = {}
): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;

  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv, io.cwd ?? process.cwd());
  } catch (err) {
    stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  if (parsed.command === 'help') {
    stdout.write(`${getHelpText()}\n`);
    return 0;
  }

  if (parsed.command === 'version') {
    stdout.write(`${VERSION}\n`);
    return 0;
  }

  const hub = new DiagnosticHub({
    cwd: parsed.cwd,
    timeoutMs: parsed.timeoutMs,
    dedupe: parsed.dedupe,
  });

  if (parsed.command === 'mcp') {
    startMcpServer({ hub, cwd: parsed.cwd, version: VERSION });
    return 0;
  }

  if (parsed.command === 'detect') {
    const detected = await hub.detectProviders(parsed.cwd);
    const names = detected.map((p) => p.name);
    if (parsed.json || parsed.format === 'json' || parsed.format === 'agent') {
      stdout.write(`${JSON.stringify({ cwd: parsed.cwd, detected: names })}\n`);
    } else {
      stdout.write(
        names.length > 0
          ? `Detected providers (${names.length}): ${names.join(', ')}\n`
          : 'No supported linter configs detected (tsconfig.json, eslint config, biome.json).\n'
      );
    }
    return 0;
  }

  if (parsed.watch) {
    const handle = hub.watch({
      cwd: parsed.cwd,
      files: parsed.files.length > 0 ? parsed.files : undefined,
      providers: parsed.providers,
      debounceMs: parsed.debounceMs,
      timeoutMs: parsed.timeoutMs,
      dedupe: parsed.dedupe,
      onResult: (result) => {
        stdout.write(`${hub.format(result, parsed.format)}\n`);
      },
      onError: (err) => {
        stderr.write(`${err.message}\n`);
      },
    });

    const shutdown = (): void => {
      handle.close();
      hub.dispose();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return 0;
  }

  const result = await hub.run({
    cwd: parsed.cwd,
    files: parsed.files.length > 0 ? parsed.files : undefined,
    providers: parsed.providers,
    timeoutMs: parsed.timeoutMs,
    dedupe: parsed.dedupe,
  });

  const formatted = hub.format(result, parsed.format);
  if (formatted) {
    stdout.write(`${formatted}\n`);
  }

  hub.dispose();

  if (result.providerErrors.length > 0 || result.stats.errors > 0) {
    return 1;
  }
  if (parsed.failOnWarning && result.stats.warnings > 0) {
    return 1;
  }
  return 0;
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('lintmux'));

if (isDirectExecution) {
  runCli().then((code) => {
    if (code !== 0) {
      process.exitCode = code;
    }
  });
}
