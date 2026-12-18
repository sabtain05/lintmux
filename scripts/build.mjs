import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const esmDir = path.join(distDir, 'esm');
const cjsDir = path.join(distDir, 'cjs');

fs.rmSync(distDir, { recursive: true, force: true });

const tscScript = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');

execFileSync(process.execPath, [tscScript, '-p', path.join(rootDir, 'tsconfig.json')], {
  cwd: rootDir,
  stdio: 'inherit',
});

execFileSync(process.execPath, [tscScript, '-p', path.join(rootDir, 'tsconfig.cjs.json')], {
  cwd: rootDir,
  stdio: 'inherit',
});

fs.writeFileSync(
  path.join(esmDir, 'package.json'),
  `${JSON.stringify({ type: 'module' }, null, 2)}\n`,
  'utf8'
);

fs.writeFileSync(
  path.join(cjsDir, 'package.json'),
  `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`,
  'utf8'
);

const cliFile = path.join(esmDir, 'cli.js');
const cliContent = fs.readFileSync(cliFile, 'utf8');
if (!cliContent.startsWith('#!/usr/bin/env node')) {
  fs.writeFileSync(cliFile, `#!/usr/bin/env node\n${cliContent}`, 'utf8');
}
fs.chmodSync(cliFile, 0o755);
