import type { Reporter, RunResult } from '../types.js';

export const jsonReporter: Reporter = {
  name: 'json',
  format(result: RunResult): string {
    return JSON.stringify(result, null, 2);
  },
};
