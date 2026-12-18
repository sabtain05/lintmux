import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ExecOptions, ExecResult } from './types.js';

interface RunningEntry {
  child: ChildProcess;
  cancel: () => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;
const KILL_GRACE_MS = 1_500;

function quoteWinArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:\\-]+$/.test(arg)) {
    return arg;
  }
  return `"${arg.replace(/"/g, '""')}"`;
}

export function resolveLocalBinary(command: string, cwd: string): string {
  if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return command;
  }
  const isWin = process.platform === 'win32';
  const extensions = isWin ? ['.cmd', '.exe', '.bat', ''] : [''];
  let current = path.resolve(cwd);

  while (true) {
    const binDir = path.join(current, 'node_modules', '.bin');
    for (const ext of extensions) {
      const candidate = path.join(binDir, command + ext);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return command;
}

function buildAugmentedEnv(cwd: string, customEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...customEnv };
  const binDirs: string[] = [];
  let current = path.resolve(cwd);

  while (true) {
    const binDir = path.join(current, 'node_modules', '.bin');
    if (fs.existsSync(binDir)) {
      binDirs.push(binDir);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const existingPath = env[pathKey] ?? '';
  if (binDirs.length > 0) {
    env[pathKey] = [...binDirs, existingPath].filter(Boolean).join(path.delimiter);
  }
  return env;
}

function terminateProcess(child: ChildProcess): void {
  if (child.killed || child.exitCode !== null) {
    return;
  }
  const pid = child.pid;
  if (process.platform === 'win32' && pid) {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        return;
      }
    }
    return;
  }

  try {
    if (pid) {
      process.kill(-pid, 'SIGTERM');
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      return;
    }
  }

  const timer = setTimeout(() => {
    if (child.exitCode !== null) {
      return;
    }
    try {
      if (pid) {
        process.kill(-pid, 'SIGKILL');
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        return;
      }
    }
  }, KILL_GRACE_MS);

  timer.unref();
}

export class ProcessManager {
  private readonly activeByKey = new Map<string, RunningEntry>();
  private readonly allActive = new Set<RunningEntry>();

  public cancelKey(uniqueKey: string): boolean {
    const existing = this.activeByKey.get(uniqueKey);
    if (!existing) {
      return false;
    }
    this.activeByKey.delete(uniqueKey);
    existing.cancel();
    return true;
  }

  public cancelAll(): void {
    for (const entry of [...this.allActive]) {
      entry.cancel();
    }
    this.activeByKey.clear();
    this.allActive.clear();
  }

  public get activeCount(): number {
    return this.allActive.size;
  }

  public exec(command: string, args: string[], options: ExecOptions): Promise<ExecResult> {
    const start = Date.now();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;

    if (options.uniqueKey) {
      this.cancelKey(options.uniqueKey);
    }

    if (options.signal?.aborted) {
      return Promise.resolve({
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: null,
        cancelled: true,
        timedOut: false,
        notFound: false,
        durationMs: Date.now() - start,
      });
    }

    const resolvedCommand = resolveLocalBinary(command, options.cwd);
    const isWindowsCmd =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedCommand);
    const env = buildAugmentedEnv(options.cwd, options.env);

    return new Promise<ExecResult>((resolve) => {
      let settled = false;
      let cancelled = false;
      let timedOut = false;
      let notFound = false;
      let stdoutLen = 0;
      let stderrLen = 0;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];

      const spawnCommand = isWindowsCmd
        ? (process.env.ComSpec || 'cmd.exe')
        : resolvedCommand;
      const spawnArgs = isWindowsCmd
        ? [
            '/d',
            '/s',
            '/c',
            `"${[quoteWinArg(resolvedCommand), ...args.map(quoteWinArg)].join(' ')}"`,
          ]
        : args;

      const child = spawn(spawnCommand, spawnArgs, {
        cwd: options.cwd,
        env,
        detached: process.platform !== 'win32',
        shell: false,
        windowsVerbatimArguments: isWindowsCmd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let timeoutTimer: NodeJS.Timeout | undefined;

      const cleanup = (): void => {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = undefined;
        }
        if (options.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
        this.allActive.delete(entry);
        if (options.uniqueKey && this.activeByKey.get(options.uniqueKey) === entry) {
          this.activeByKey.delete(options.uniqueKey);
        }
      };

      const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          exitCode,
          signal,
          cancelled,
          timedOut,
          notFound,
          durationMs: Date.now() - start,
        });
      };

      const cancel = (): void => {
        if (settled) {
          return;
        }
        cancelled = true;
        terminateProcess(child);
        finish(null, 'SIGTERM');
      };

      const onAbort = (): void => {
        cancel();
      };

      const entry: RunningEntry = { child, cancel };
      this.allActive.add(entry);
      if (options.uniqueKey) {
        this.activeByKey.set(options.uniqueKey, entry);
      }

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      if (timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (settled) {
            return;
          }
          timedOut = true;
          terminateProcess(child);
          finish(null, 'SIGTERM');
        }, timeoutMs);
        timeoutTimer.unref();
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdoutLen < maxBuffer) {
          const remaining = maxBuffer - stdoutLen;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          stdoutChunks.push(slice);
          stdoutLen += slice.length;
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrLen < maxBuffer) {
          const remaining = maxBuffer - stderrLen;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          stderrChunks.push(slice);
          stderrLen += slice.length;
        }
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          notFound = true;
        } else {
          stderrChunks.push(Buffer.from(err.message, 'utf8'));
        }
        finish(null, null);
      });

      child.on('close', (code: number | null, sig: NodeJS.Signals | null) => {
        finish(code, sig);
      });

      if (options.stdin !== undefined) {
        child.stdin?.end(options.stdin);
      } else {
        child.stdin?.end();
      }
    });
  }
}