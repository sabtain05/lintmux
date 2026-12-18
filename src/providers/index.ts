export { tscProvider, parseTscOutput } from './tsc.js';
export { eslintProvider, parseEslintOutput } from './eslint.js';
export { biomeProvider, parseBiomeOutput } from './biome.js';
export { createCommandProvider } from './custom.js';

import { tscProvider } from './tsc.js';
import { eslintProvider } from './eslint.js';
import { biomeProvider } from './biome.js';
import type { LintProvider } from '../types.js';

export const builtinProviders: readonly LintProvider[] = [
  tscProvider,
  eslintProvider,
  biomeProvider,
];
