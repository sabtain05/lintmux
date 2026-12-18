export type Severity = 'error' | 'warning' | 'info';

export type OutputFormat = 'pretty' | 'agent' | 'json' | 'sarif' | 'github';

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  severity: Severity;
  message: string;
  source: string;
  rule?: string;
  fixable?: boolean;
  mergedSources?: string[];
}

export interface ExecOptions {
  cwd: string;
  uniqueKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  stdin?: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  cancelled: boolean;
  timedOut: boolean;
  notFound: boolean;
  durationMs: number;
}

export type ExecFn = (command: string, args: string[], options: ExecOptions) => Promise<ExecResult>;

export interface ProviderContext {
  cwd: string;
  files?: string[];
  signal: AbortSignal;
  timeoutMs: number;
  exec: ExecFn;
}

export interface LintProvider {
  readonly name: string;
  detect(cwd: string): Promise<boolean> | boolean;
  lint(context: ProviderContext): Promise<Diagnostic[]>;
}

export interface IndieDelegate {
  readonly name: string;
  setMessages(filePath: string, diagnostics: Diagnostic[]): void;
  setAllMessages(diagnostics: Diagnostic[]): void;
  clearMessages(): void;
  getMessages(): Diagnostic[];
  dispose(): void;
}

export interface ProviderFailure {
  provider: string;
  error: string;
}

export interface RunStats {
  total: number;
  errors: number;
  warnings: number;
  info: number;
  deduplicated: number;
  durationMs: number;
}

export interface RunResult {
  cwd: string;
  diagnostics: Diagnostic[];
  providersRun: string[];
  providerErrors: ProviderFailure[];
  stats: RunStats;
  timestamp: number;
}

export interface Reporter {
  readonly name: string;
  format(result: RunResult): string;
}

export interface HubOptions {
  cwd?: string;
  providers?: LintProvider[];
  timeoutMs?: number;
  dedupe?: boolean;
  concurrency?: number;
}

export interface RunOptions {
  cwd?: string;
  files?: string[];
  providers?: string[];
  timeoutMs?: number;
  dedupe?: boolean;
  signal?: AbortSignal;
  uniqueKeyPrefix?: string;
}

export interface WatchOptions extends RunOptions {
  debounceMs?: number;
  ignore?: string[];
  onResult?: (result: RunResult) => void;
  onError?: (error: Error) => void;
}

export interface WatchHandle {
  close(): void;
}

export interface CommandProviderConfig {
  name: string;
  command: string;
  args: string[] | ((context: ProviderContext) => string[]);
  detectFiles?: string[];
  detect?: (cwd: string) => Promise<boolean> | boolean;
  parse: (result: ExecResult, context: ProviderContext) => Diagnostic[];
}
