const assert = require('node:assert/strict');
const lintmux = require('../dist/cjs/index.js');

assert.equal(typeof lintmux.DiagnosticHub, 'function');
assert.equal(typeof lintmux.createHub, 'function');
assert.equal(typeof lintmux.ProcessManager, 'function');
assert.equal(typeof lintmux.createMcpServer, 'function');
assert.equal(typeof lintmux.parseTscOutput, 'function');
assert.equal(typeof lintmux.parseEslintOutput, 'function');
assert.equal(typeof lintmux.parseBiomeOutput, 'function');
assert.equal(typeof lintmux.deduplicateDiagnostics, 'function');
assert.equal(typeof lintmux.agentReporter.format, 'function');
assert.equal(typeof lintmux.sarifReporter.format, 'function');

const hub = lintmux.createHub();
assert.ok(hub.getProviders().length >= 3);
hub.dispose();
process.stdout.write('CJS smoke test passed\n');
