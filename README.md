# lintmux

Zero-dependency diagnostic hub, linter multiplexer, and native MCP server for AI coding agents, CLIs, and CI/CD pipelines.

Inspired by the pluggable three-layer architecture of `steelbrain/linter` (Pull Providers, Indie Push API, Decoupled Consumers, and `uniqueKey` process cancellation), built for 2026 developer workflows across Cursor, Claude Code, Windsurf, Codex, terminal CLIs, and GitHub Actions.

## Why lintmux?

AI coding agents and CI pipelines routinely run 4-6 separate verification tools (`tsc`, `eslint`, `biome`, custom linters). Each emits incompatible stdout formats, ANSI color noise, and duplicate errors that burn LLM context tokens and clutter logs.

`lintmux` solves this N x M integration problem with a single lightweight, zero-dependency hub:

- **Zero Runtime Dependencies**: Built strictly on Node.js native APIs (`node:child_process`, `node:fs`, `node:readline`).
- **Dual ESM + CJS + TypeScript**: Full `.d.ts` definitions with subpath exports (`lintmux`, `lintmux/providers`, `lintmux/reporters`, `lintmux/mcp`).
- **Auto-Detection**: Detects `tsconfig.json`, ESLint flat/legacy configs, and `biome.json` automatically and executes them in parallel.
- **`uniqueKey` Process Cancellation**: In watch mode or rapid MCP/agent runs, spawning a new check for the same provider cancels the previous in-flight child process cleanly.
- **Cross-Tool Deduplication**: Normalizes file paths, strips ANSI noise, merges duplicate diagnostics across tools, and preserves highest severity.
- **Token-Efficient Agent Output (`--agent`)**: Ultra-compact JSON schema with zero ANSI codes and short deterministic keys.
- **Native Stdio MCP Server (`--mcp`)**: Connect Cursor, Claude Code, or any MCP client directly with zero extra packages.

## Quick Start

```bash
npx lintmux check
```

### AI Coding Agent Mode (Compact JSON)

```bash
npx lintmux check --agent
```

Example output:

```json
{"ok":false,"n":2,"e":1,"w":1,"dedup":1,"d":[{"f":"src/app.ts","l":12,"c":5,"s":"E","src":"eslint+tsc","r":"TS2322","m":"Type 'string' is not assignable to type 'number'."}]}
```

### CI / GitHub Actions & SARIF 2.1.0

```bash
npx lintmux check --format github
npx lintmux check --format sarif > results.sarif
```

### Watch Mode (with Automatic Process Cancellation)

```bash
npx lintmux check --watch --debounce 150
```

### Detect Configured Linters

```bash
npx lintmux detect
```

## MCP Server Setup (Cursor / Claude Code)

Start the built-in stdio MCP server:

```bash
npx lintmux --mcp
```

Add to your MCP configuration (`claude_desktop_config.json`, `.cursor/mcp.json`, or Claude Code MCP settings):

```json
{
  "mcpServers": {
    "lintmux": {
      "command": "npx",
      "args": ["-y", "lintmux", "--mcp"]
    }
  }
}
```

Exposed MCP tools:

| Tool | Description |
|---|---|
| `lintmux_check` | Run auto-detected or specified providers in parallel and return compact deduplicated diagnostics. |
| `lintmux_detect` | Inspect a workspace and list detected linter/compiler configurations. |
| `lintmux_status` | Return the latest cached and indie-pushed diagnostic snapshot. |

## CLI Reference

```text
Usage:
  lintmux check [files...] [options]
  lintmux detect [--cwd <dir>] [--json]
  lintmux --mcp [--cwd <dir>]

Options:
  --agent                     Shortcut for --format agent (compact LLM JSON)
  -f, --format <fmt>          Output format: pretty | agent | json | sarif | github
  -p, --providers <list>      Comma-separated providers (e.g. tsc,eslint,biome)
  --cwd <dir>                 Working directory to inspect
  -w, --watch                 Watch files and cancel stale runs automatically
  --debounce <ms>             Watch debounce window in ms (default: 150)
  --timeout <ms>              Per-provider timeout in ms (default: 30000)
  --fail-on-warning           Exit with code 1 when warnings are present
  --no-dedupe                 Disable cross-tool diagnostic deduplication
  --mcp                       Start stdio MCP server for Cursor / Claude Code
  -v, --version               Print version
  -h, --help                  Show this help message
```

## Programmatic API

```bash
npm install -D lintmux
```

### Pull Providers & Custom Tools

```ts
import { createHub, createCommandProvider } from 'lintmux';

const ruffProvider = createCommandProvider({
  name: 'ruff',
  command: 'ruff',
  args: ['check', '--output-format', 'json', '.'],
  detectFiles: ['pyproject.toml', 'ruff.toml'],
  parse(result) {
    const items = JSON.parse(result.stdout || '[]');
    return items.map((item) => ({
      file: item.filename,
      line: item.location.row,
      column: item.location.column,
      severity: 'error',
      rule: item.code,
      message: item.message,
      source: 'ruff',
    }));
  },
});

const hub = createHub({ cwd: process.cwd() });
hub.registerProvider(ruffProvider);

const result = await hub.run();
console.log(hub.format(result, 'agent'));
hub.dispose();
```

### Indie Linter Push API

Long-running background servers or file watchers can push diagnostics directly into the hub:

```ts
import { createHub } from 'lintmux';

const hub = createHub();
const indie = hub.registerIndie('type-daemon');

const unsubscribe = hub.subscribe((snapshot) => {
  console.log(hub.format(snapshot, 'agent'));
});

indie.setMessages('src/server.ts', [
  {
    file: 'src/server.ts',
    line: 42,
    column: 3,
    severity: 'error',
    rule: 'CUSTOM_RULE',
    message: 'Unhandled promise rejection',
    source: 'type-daemon',
  },
]);

indie.clearMessages();
indie.dispose();
unsubscribe();
```

## License

MIT

---

<strong>A Sabtain Ali production</strong>
