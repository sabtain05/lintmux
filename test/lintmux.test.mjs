import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  DiagnosticHub,
  ProcessManager,
  stripAnsi,
  parseTscOutput,
  parseEslintOutput,
  parseBiomeOutput,
  deduplicateDiagnostics,
  createCommandProvider,
  agentReporter,
  formatPretty,
  sarifReporter,
  githubReporter,
  createMcpServer,
  parseCliArgs,
  runCli,
} from '../dist/esm/index.js';

describe('ANSI stripping', () => {
  it('removes color and cursor escape codes cleanly', () => {
    const raw = '\u001b[31merror\u001b[0m: \u001b[1mTS2322\u001b[22m Type mismatch';
    assert.equal(stripAnsi(raw), 'error: TS2322 Type mismatch');
  });
});

describe('Built-in parsers', () => {
  it('parses tsc parenthesis, colon, and continuation lines', () => {
    const sample = [
      'src/app.ts(12,5): error TS2322: Type \'string\' is not assignable to type \'number\'.',
      '  The expected type comes from property \'count\'.',
      'src/util.ts:4:10 - warning TS6133: \'unused\' is declared but its value is never read.',
    ].join('\n');

    const diags = parseTscOutput(sample);
    assert.equal(diags.length, 2);
    assert.equal(diags[0].file, 'src/app.ts');
    assert.equal(diags[0].line, 12);
    assert.equal(diags[0].column, 5);
    assert.equal(diags[0].severity, 'error');
    assert.equal(diags[0].rule, 'TS2322');
    assert.match(diags[0].message, /expected type comes from property/);
    assert.equal(diags[1].severity, 'warning');
    assert.equal(diags[1].rule, 'TS6133');
  });

  it('parses eslint JSON output even with non-JSON preamble', () => {
    const sample = `Warning: noisy banner\n${JSON.stringify([
      {
        filePath: '/repo/src/index.ts',
        messages: [
          {
            ruleId: 'no-unused-vars',
            severity: 2,
            message: "'foo' is defined but never used.",
            line: 7,
            column: 7,
            endLine: 7,
            endColumn: 10,
            fix: { range: [0, 1], text: '' },
          },
          {
            ruleId: 'prefer-const',
            severity: 1,
            message: "'bar' is never reassigned.",
            line: 10,
            column: 5,
          },
        ],
      },
    ])}`;

    const diags = parseEslintOutput(sample);
    assert.equal(diags.length, 2);
    assert.equal(diags[0].source, 'eslint');
    assert.equal(diags[0].rule, 'no-unused-vars');
    assert.equal(diags[0].fixable, true);
    assert.equal(diags[1].severity, 'warning');
  });

  it('parses biome JSON output with byte span offset conversion', () => {
    const sourceCode = 'const a = 1;\nconst b = 2;\n';
    const sample = JSON.stringify({
      diagnostics: [
        {
          category: 'lint/correctness/noUnusedVariables',
          severity: 'warning',
          description: 'This variable b is unused.',
          tags: ['fixable'],
          location: {
            path: { file: 'src/main.ts' },
            span: [19, 20],
            sourceCode,
          },
        },
      ],
    });

    const diags = parseBiomeOutput(sample);
    assert.equal(diags.length, 1);
    assert.equal(diags[0].file, 'src/main.ts');
    assert.equal(diags[0].line, 2);
    assert.equal(diags[0].column, 7);
    assert.equal(diags[0].severity, 'warning');
    assert.equal(diags[0].rule, 'lint/correctness/noUnusedVariables');
    assert.equal(diags[0].fixable, true);
  });
});

describe('Deduplication and normalization', () => {
  it('merges overlapping cross-tool diagnostics and keeps highest severity', () => {
    const { diagnostics, deduplicatedCount } = deduplicateDiagnostics([
      {
        file: 'src/a.ts',
        line: 5,
        column: 7,
        severity: 'warning',
        message: 'unused variable count is declared but never read',
        source: 'eslint',
        rule: 'no-unused-vars',
      },
      {
        file: 'src/a.ts',
        line: 5,
        column: 7,
        severity: 'error',
        message: 'unused variable count is declared but never read',
        source: 'tsc',
        rule: 'TS6133',
      },
      {
        file: 'src/b.ts',
        line: 1,
        column: 1,
        severity: 'info',
        message: 'Distinct info diagnostic',
        source: 'biome',
      },
    ]);

    assert.equal(deduplicatedCount, 1);
    assert.equal(diagnostics.length, 2);
    assert.equal(diagnostics[0].severity, 'error');
    assert.deepEqual(diagnostics[0].mergedSources, ['eslint', 'tsc']);
  });
});

describe('ProcessManager uniqueKey cancellation', () => {
  it('cancels the previous running process when spawned with the same uniqueKey', async () => {
    const pm = new ProcessManager();
    const firstPromise = pm.exec(
      process.execPath,
      ['-e', 'setTimeout(() => console.log("first"), 5000)'],
      { cwd: process.cwd(), uniqueKey: 'same-linter-key', timeoutMs: 10_000 }
    );

    await new Promise((r) => setTimeout(r, 60));

    const secondPromise = pm.exec(
      process.execPath,
      ['-e', 'console.log("second")'],
      { cwd: process.cwd(), uniqueKey: 'same-linter-key', timeoutMs: 10_000 }
    );

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(first.cancelled, true);
    assert.equal(second.cancelled, false);
    assert.equal(second.stdout.trim(), 'second');
    assert.equal(pm.activeCount, 0);
  });
});

describe('DiagnosticHub Pull + Indie Push + Consumers', () => {
  it('runs custom pull providers, merges indie push diagnostics, and formats all reporters', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lintmux-hub-'));
    try {
      const customProvider = createCommandProvider({
        name: 'custom-check',
        command: process.execPath,
        args: ['-e', 'console.log("src/app.ts:10:2:broken")'],
        detect: () => true,
        parse: (res) => {
          const [file, line, col, message] = res.stdout.trim().split(':');
          return [
            {
              file,
              line: Number(line),
              column: Number(col),
              severity: 'error',
              message,
              source: 'custom-check',
              rule: 'CUSTOM01',
            },
          ];
        },
      });

      const hub = new DiagnosticHub({
        cwd: tmpDir,
        providers: [customProvider],
      });

      let notifications = 0;
      const unsubscribe = hub.subscribe(() => {
        notifications++;
      });

      const indie = hub.registerIndie('type-daemon');
      indie.setMessages('src/app.ts', [
        {
          file: 'src/app.ts',
          line: 20,
          column: 1,
          severity: 'warning',
          message: 'Implicit any detected',
          source: 'type-daemon',
          rule: 'NO_ANY',
        },
      ]);

      const result = await hub.run();
      assert.equal(result.diagnostics.length, 2);
      assert.equal(result.stats.errors, 1);
      assert.equal(result.stats.warnings, 1);
      assert.ok(notifications >= 2);

      const agentJson = JSON.parse(agentReporter.format(result));
      assert.equal(agentJson.ok, false);
      assert.equal(agentJson.n, 2);
      assert.equal(agentJson.e, 1);
      assert.equal(agentJson.w, 1);
      assert.equal(agentJson.d[0].s, 'E');
      assert.equal(agentJson.d[0].r, 'CUSTOM01');

      const pretty = formatPretty(result, false);
      assert.match(pretty, /src\/app\.ts/);
      assert.match(pretty, /2 problems/);

      const sarif = JSON.parse(sarifReporter.format(result));
      assert.equal(sarif.version, '2.1.0');
      assert.equal(sarif.runs.length, 2);

      const gh = githubReporter.format(result);
      assert.match(gh, /^::error file=src\/app\.ts,line=10,col=2/m);
      assert.match(gh, /^::warning file=src\/app\.ts,line=20,col=1/m);

      indie.clearMessages();
      assert.equal(indie.getMessages().length, 0);
      indie.dispose();
      unsubscribe();
      hub.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('MCP Server JSON-RPC 2.0 protocol', () => {
  it('handles initialize, tools/list, lintmux_detect, and lintmux_check', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lintmux-mcp-'));
    fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'biome.json'), '{}\n', 'utf8');

    try {
      const mockProvider = {
        name: 'mock',
        detect: () => true,
        lint: async () => [
          {
            file: 'src/demo.ts',
            line: 3,
            column: 9,
            severity: 'error',
            message: 'Demo failure',
            source: 'mock',
            rule: 'MOCK1',
          },
        ],
      };

      const hub = new DiagnosticHub({ cwd: tmpDir });
      hub.registerProvider(mockProvider);

      const server = createMcpServer({ hub, cwd: tmpDir });

      const initRes = await server.handleMessage(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      );
      assert.equal(initRes.result.serverInfo.name, 'lintmux');
      assert.equal(initRes.result.protocolVersion, '2024-11-05');

      const listRes = await server.handleMessage(
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      );
      assert.equal(listRes.result.tools.length, 3);

      const detectRes = await server.handleMessage(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'lintmux_detect', arguments: { cwd: tmpDir } },
        })
      );
      const detectPayload = JSON.parse(detectRes.result.content[0].text);
      assert.ok(detectPayload.detected.includes('tsc'));
      assert.ok(detectPayload.detected.includes('biome'));
      assert.ok(detectPayload.detected.includes('mock'));

      const checkRes = await server.handleMessage(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'lintmux_check',
            arguments: { cwd: tmpDir, providers: ['mock'] },
          },
        })
      );
      const checkPayload = JSON.parse(checkRes.result.content[0].text);
      assert.equal(checkPayload.ok, false);
      assert.equal(checkPayload.n, 1);
      assert.equal(checkPayload.d[0].r, 'MOCK1');

      const badJson = await server.handleMessage('{not valid json');
      assert.equal(badJson.error.code, -32700);

      server.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('CLI argument parsing and execution', () => {
  it('parses flags and runs detect cleanly', async () => {
    const parsed = parseCliArgs([
      'check',
      'src/index.ts',
      '--agent',
      '--providers=tsc,eslint',
      '--timeout',
      '5000',
      '--no-dedupe',
    ]);
    assert.equal(parsed.command, 'check');
    assert.equal(parsed.format, 'agent');
    assert.deepEqual(parsed.providers, ['tsc', 'eslint']);
    assert.equal(parsed.timeoutMs, 5000);
    assert.equal(parsed.dedupe, false);
    assert.deepEqual(parsed.files, ['src/index.ts']);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lintmux-cli-'));
    fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), '{}\n', 'utf8');

    try {
      const out = new PassThrough();
      let captured = '';
      out.on('data', (chunk) => {
        captured += chunk.toString('utf8');
      });

      const code = await runCli(['detect', '--cwd', tmpDir, '--json'], {
        stdout: out,
      });
      assert.equal(code, 0);
      const payload = JSON.parse(captured.trim());
      assert.deepEqual(payload.detected, ['tsc']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
