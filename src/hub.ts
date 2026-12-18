import fs from 'node:fs';
import path from 'node:path';
import { deduplicateDiagnostics, normalizeDiagnostic, normalizePath, sortDiagnostics } from './dedupe.js';
import { ProcessManager } from './process.js';
import { builtinProviders } from './providers/index.js';
import { builtinReporters } from './reporters/index.js';
import type {
  Diagnostic,
  ExecFn,
  HubOptions,
  IndieDelegate,
  LintProvider,
  OutputFormat,
  ProviderFailure,
  Reporter,
  RunOptions,
  RunResult,
  RunStats,
  WatchHandle,
  WatchOptions,
} from './types.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_DEBOUNCE_MS = 150;
const DEFAULT_WATCH_IGNORE = ['node_modules', '.git', 'dist', 'build', '.next', 'coverage'];

function computeStats(
  diagnostics: Diagnostic[],
  deduplicated: number,
  durationMs: number
): RunStats {
  let errors = 0;
  let warnings = 0;
  let info = 0;
  for (const d of diagnostics) {
    if (d.severity === 'error') {
      errors++;
    } else if (d.severity === 'warning') {
      warnings++;
    } else {
      info++;
    }
  }
  return {
    total: diagnostics.length,
    errors,
    warnings,
    info,
    deduplicated,
    durationMs,
  };
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  const concurrency = Math.max(1, Math.min(limit, items.length || 1));
  let index = 0;

  async function next(): Promise<void> {
    while (index < items.length) {
      const current = index++;
      await worker(items[current]);
    }
  }

  const workers: Array<Promise<void>> = [];
  for (let i = 0; i < concurrency; i++) {
    workers.push(next());
  }
  await Promise.all(workers);
}

export class DiagnosticHub {
  private readonly defaultCwd: string;
  private readonly defaultTimeoutMs: number;
  private readonly defaultDedupe: boolean;
  private readonly concurrency: number;
  private readonly processManager = new ProcessManager();
  private readonly providers = new Map<string, LintProvider>();
  private readonly reporters = new Map<string, Reporter>();
  private readonly indieStore = new Map<string, Map<string, Diagnostic[]>>();
  private readonly subscribers = new Set<(result: RunResult) => void>();
  private readonly watchers = new Set<WatchHandle>();
  private lastPullDiagnostics: Diagnostic[] = [];
  private lastProvidersRun: string[] = [];
  private lastProviderErrors: ProviderFailure[] = [];
  private lastResult: RunResult | null = null;
  private activeRunController: AbortController | null = null;

  constructor(options: HubOptions = {}) {
    this.defaultCwd = path.resolve(options.cwd ?? process.cwd());
    this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultDedupe = options.dedupe ?? true;
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;

    const initialProviders = options.providers ?? builtinProviders;
    for (const provider of initialProviders) {
      this.providers.set(provider.name, provider);
    }

    for (const reporter of Object.values(builtinReporters)) {
      this.reporters.set(reporter.name, reporter);
    }
  }

  public registerProvider(provider: LintProvider): void {
    this.providers.set(provider.name, provider);
  }

  public unregisterProvider(name: string): boolean {
    return this.providers.delete(name);
  }

  public getProviders(): LintProvider[] {
    return [...this.providers.values()];
  }

  public registerReporter(reporter: Reporter): void {
    this.reporters.set(reporter.name, reporter);
  }

  public getReporter(name: string): Reporter | undefined {
    return this.reporters.get(name);
  }

  public format(result: RunResult, format: OutputFormat | string = 'pretty'): string {
    const reporter = this.reporters.get(format);
    if (!reporter) {
      throw new Error(`Unknown reporter: ${format}`);
    }
    return reporter.format(result);
  }

  public subscribe(listener: (result: RunResult) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  public registerIndie(name: string): IndieDelegate {
    if (!this.indieStore.has(name)) {
      this.indieStore.set(name, new Map());
    }

    let disposed = false;

    const emitUpdate = (): void => {
      const snapshot = this.buildSnapshot(this.defaultCwd, this.defaultDedupe, 0);
      this.lastResult = snapshot;
      this.notifySubscribers(snapshot);
    };

    return {
      name,
      setMessages: (filePath: string, diagnostics: Diagnostic[]): void => {
        if (disposed) {
          return;
        }
        const bucket = this.indieStore.get(name);
        if (!bucket) {
          return;
        }
        const key = normalizePath(filePath, this.defaultCwd);
        if (diagnostics.length === 0) {
          bucket.delete(key);
        } else {
          bucket.set(
            key,
            diagnostics.map((d) => ({ ...d, file: d.file || key, source: d.source || name }))
          );
        }
        emitUpdate();
      },
      setAllMessages: (diagnostics: Diagnostic[]): void => {
        if (disposed) {
          return;
        }
        const bucket = this.indieStore.get(name);
        if (!bucket) {
          return;
        }
        bucket.clear();
        for (const diag of diagnostics) {
          const key = normalizePath(diag.file, this.defaultCwd);
          const list = bucket.get(key) ?? [];
          list.push({ ...diag, file: key, source: diag.source || name });
          bucket.set(key, list);
        }
        emitUpdate();
      },
      clearMessages: (): void => {
        if (disposed) {
          return;
        }
        const bucket = this.indieStore.get(name);
        if (!bucket) {
          return;
        }
        bucket.clear();
        emitUpdate();
      },
      getMessages: (): Diagnostic[] => {
        const bucket = this.indieStore.get(name);
        if (!bucket) {
          return [];
        }
        const out: Diagnostic[] = [];
        for (const list of bucket.values()) {
          out.push(...list);
        }
        return out;
      },
      dispose: (): void => {
        if (disposed) {
          return;
        }
        disposed = true;
        this.indieStore.delete(name);
        emitUpdate();
      },
    };
  }

  public async detectProviders(cwd?: string): Promise<LintProvider[]> {
    const targetCwd = path.resolve(cwd ?? this.defaultCwd);
    const detected: LintProvider[] = [];
    for (const provider of this.providers.values()) {
      try {
        const matched = await provider.detect(targetCwd);
        if (matched) {
          detected.push(provider);
        }
      } catch {
        continue;
      }
    }
    return detected;
  }

  public async run(options: RunOptions = {}): Promise<RunResult> {
    const start = Date.now();
    const cwd = path.resolve(options.cwd ?? this.defaultCwd);
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const shouldDedupe = options.dedupe ?? this.defaultDedupe;
    const keyPrefix = options.uniqueKeyPrefix ?? `run:${cwd}`;

    let selected: LintProvider[];
    const providerErrors: ProviderFailure[] = [];

    if (options.providers && options.providers.length > 0) {
      selected = [];
      for (const name of options.providers) {
        const provider = this.providers.get(name);
        if (provider) {
          selected.push(provider);
        } else {
          providerErrors.push({
            provider: name,
            error: `Provider "${name}" is not registered`,
          });
        }
      }
    } else {
      selected = await this.detectProviders(cwd);
    }

    const controller = new AbortController();
    const externalSignal = options.signal;
    const onExternalAbort = (): void => {
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    this.activeRunController = controller;
    const rawPullDiagnostics: Diagnostic[] = [];
    const providersRun: string[] = [];

    try {
      await runWithConcurrency(selected, this.concurrency, async (provider) => {
        if (controller.signal.aborted) {
          return;
        }
        providersRun.push(provider.name);
        const scopedExec: ExecFn = (cmd, args, execOpts) =>
          this.processManager.exec(cmd, args, {
            ...execOpts,
            cwd: execOpts.cwd ?? cwd,
            timeoutMs: execOpts.timeoutMs ?? timeoutMs,
            signal: execOpts.signal ?? controller.signal,
            uniqueKey: execOpts.uniqueKey ?? `${keyPrefix}:${provider.name}`,
          });

        try {
          const items = await provider.lint({
            cwd,
            files: options.files,
            signal: controller.signal,
            timeoutMs,
            exec: scopedExec,
          });
          rawPullDiagnostics.push(...items);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          providerErrors.push({
            provider: provider.name,
            error: message,
          });
        }
      });
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (this.activeRunController === controller) {
        this.activeRunController = null;
      }
    }

    this.lastPullDiagnostics = rawPullDiagnostics;
    this.lastProvidersRun = providersRun;
    this.lastProviderErrors = providerErrors;

    const result = this.buildSnapshot(cwd, shouldDedupe, Date.now() - start);
    this.lastResult = result;
    this.notifySubscribers(result);
    return result;
  }

  public getSnapshot(cwd?: string): RunResult {
    if (this.lastResult && !cwd) {
      return this.lastResult;
    }
    return this.buildSnapshot(path.resolve(cwd ?? this.defaultCwd), this.defaultDedupe, 0);
  }

  public watch(options: WatchOptions = {}): WatchHandle {
    const cwd = path.resolve(options.cwd ?? this.defaultCwd);
    const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    const ignoreList = options.ignore ?? DEFAULT_WATCH_IGNORE;

    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    let currentController: AbortController | null = null;

    const isIgnored = (filename: string): boolean => {
      const normalized = filename.split(path.sep).join('/');
      return ignoreList.some(
        (pattern) =>
          normalized === pattern ||
          normalized.startsWith(`${pattern}/`) ||
          normalized.includes(`/${pattern}/`)
      );
    };

    const triggerRun = (): void => {
      if (closed) {
        return;
      }
      if (currentController) {
        currentController.abort();
      }
      const controller = new AbortController();
      currentController = controller;

      this.run({
        ...options,
        cwd,
        signal: controller.signal,
        uniqueKeyPrefix: `watch:${cwd}`,
      })
        .then((res) => {
          if (!closed && !controller.signal.aborted) {
            options.onResult?.(res);
          }
        })
        .catch((err) => {
          if (!closed && !controller.signal.aborted) {
            options.onError?.(err instanceof Error ? err : new Error(String(err)));
          }
        });
    };

    const schedule = (): void => {
      if (closed) {
        return;
      }
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(triggerRun, debounceMs);
    };

    let watcher: fs.FSWatcher;
    try {
      watcher = fs.watch(cwd, { recursive: true }, (_eventType, filename) => {
        if (typeof filename === 'string' && isIgnored(filename)) {
          return;
        }
        schedule();
      });
    } catch {
      watcher = fs.watch(cwd, (_eventType, filename) => {
        if (typeof filename === 'string' && isIgnored(filename)) {
          return;
        }
        schedule();
      });
    }

    triggerRun();

    const handle: WatchHandle = {
      close: (): void => {
        if (closed) {
          return;
        }
        closed = true;
        if (timer) {
          clearTimeout(timer);
        }
        if (currentController) {
          currentController.abort();
        }
        watcher.close();
        this.watchers.delete(handle);
      },
    };

    this.watchers.add(handle);
    return handle;
  }

  public dispose(): void {
    for (const watcher of [...this.watchers]) {
      watcher.close();
    }
    if (this.activeRunController) {
      this.activeRunController.abort();
      this.activeRunController = null;
    }
    this.processManager.cancelAll();
    this.indieStore.clear();
    this.subscribers.clear();
  }

  private collectIndieDiagnostics(): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const bucket of this.indieStore.values()) {
      for (const list of bucket.values()) {
        out.push(...list);
      }
    }
    return out;
  }

  private buildSnapshot(cwd: string, shouldDedupe: boolean, durationMs: number): RunResult {
    const combined = [...this.lastPullDiagnostics, ...this.collectIndieDiagnostics()].map((d) =>
      normalizeDiagnostic(d, cwd)
    );

    const { diagnostics, deduplicatedCount } = shouldDedupe
      ? deduplicateDiagnostics(combined)
      : { diagnostics: sortDiagnostics(combined), deduplicatedCount: 0 };

    const indieNames = [...this.indieStore.keys()];
    const providersRun = [...new Set([...this.lastProvidersRun, ...indieNames])];

    return {
      cwd,
      diagnostics,
      providersRun,
      providerErrors: [...this.lastProviderErrors],
      stats: computeStats(diagnostics, deduplicatedCount, durationMs),
      timestamp: Date.now(),
    };
  }

  private notifySubscribers(result: RunResult): void {
    for (const listener of this.subscribers) {
      try {
        listener(result);
      } catch {
        continue;
      }
    }
  }
}

export function createHub(options?: HubOptions): DiagnosticHub {
  return new DiagnosticHub(options);
}
