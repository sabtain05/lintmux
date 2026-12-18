import { agentReporter } from './agent.js';
import { prettyReporter, formatPretty } from './pretty.js';
import { sarifReporter } from './sarif.js';
import { githubReporter } from './github.js';
import { jsonReporter } from './json.js';
import type { OutputFormat, Reporter, RunResult } from '../types.js';

export { agentReporter, prettyReporter, formatPretty, sarifReporter, githubReporter, jsonReporter };

export const builtinReporters: Record<OutputFormat, Reporter> = {
  pretty: prettyReporter,
  agent: agentReporter,
  json: jsonReporter,
  sarif: sarifReporter,
  github: githubReporter,
};

export function formatResult(result: RunResult, format: OutputFormat = 'pretty'): string {
  const reporter = builtinReporters[format];
  if (!reporter) {
    throw new Error(`Unsupported output format: ${String(format)}`);
  }
  return reporter.format(result);
}
