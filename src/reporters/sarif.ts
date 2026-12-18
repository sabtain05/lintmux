import type { Diagnostic, Reporter, RunResult, Severity } from '../types.js';

function sarifLevel(severity: Severity): 'error' | 'warning' | 'note' {
  if (severity === 'error') {
    return 'error';
  }
  if (severity === 'warning') {
    return 'warning';
  }
  return 'note';
}

export const sarifReporter: Reporter = {
  name: 'sarif',
  format(result: RunResult): string {
    const bySource = new Map<string, Diagnostic[]>();
    for (const diag of result.diagnostics) {
      const list = bySource.get(diag.source) ?? [];
      list.push(diag);
      bySource.set(diag.source, list);
    }

    if (bySource.size === 0) {
      const names = result.providersRun.length > 0 ? result.providersRun : ['lintmux'];
      for (const name of names) {
        bySource.set(name, []);
      }
    }

    const runs = [...bySource.entries()].map(([source, items]) => {
      const rulesMap = new Map<string, { id: string }>();
      const results = items.map((item) => {
        const ruleId = item.rule ?? `${source}/diagnostic`;
        if (!rulesMap.has(ruleId)) {
          rulesMap.set(ruleId, { id: ruleId });
        }
        const region: Record<string, number> = {
          startLine: item.line,
          startColumn: item.column,
        };
        if (item.endLine !== undefined) {
          region.endLine = item.endLine;
        }
        if (item.endColumn !== undefined) {
          region.endColumn = item.endColumn;
        }
        return {
          ruleId,
          level: sarifLevel(item.severity),
          message: { text: item.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: item.file },
                region,
              },
            },
          ],
        };
      });

      return {
        tool: {
          driver: {
            name: source,
            informationUri: 'https://github.com/sabtain05/lintmux',
            rules: [...rulesMap.values()],
          },
        },
        results,
      };
    });

    return JSON.stringify(
      {
        $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
        version: '2.1.0',
        runs,
      },
      null,
      2
    );
  },
};
