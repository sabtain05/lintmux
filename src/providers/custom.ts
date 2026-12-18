import fs from 'node:fs';
import path from 'node:path';
import type { CommandProviderConfig, Diagnostic, LintProvider, ProviderContext } from '../types.js';

export function createCommandProvider(config: CommandProviderConfig): LintProvider {
  return {
    name: config.name,
    detect(cwd: string): Promise<boolean> | boolean {
      if (config.detect) {
        return config.detect(cwd);
      }
      if (config.detectFiles && config.detectFiles.length > 0) {
        return config.detectFiles.some((file) => fs.existsSync(path.join(cwd, file)));
      }
      return true;
    },
    async lint(context: ProviderContext): Promise<Diagnostic[]> {
      const args = typeof config.args === 'function' ? config.args(context) : config.args;
      const result = await context.exec(config.command, args, {
        cwd: context.cwd,
        timeoutMs: context.timeoutMs,
        signal: context.signal,
      });

      if (result.cancelled) {
        return [];
      }
      if (result.notFound) {
        throw new Error(`${config.command} binary not found in local node_modules/.bin or PATH`);
      }
      if (result.timedOut) {
        throw new Error(`${config.name} timed out after ${context.timeoutMs}ms`);
      }

      return config.parse(result, context).map((diag) => ({
        ...diag,
        source: diag.source || config.name,
      }));
    },
  };
}
