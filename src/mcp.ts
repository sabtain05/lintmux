import path from 'node:path';
import readline from 'node:readline';
import { DiagnosticHub } from './hub.js';
import { agentReporter } from './reporters/agent.js';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpServerOptions {
  hub?: DiagnosticHub;
  cwd?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  version?: string;
}

export interface McpServerHandle {
  handleMessage(raw: string): Promise<JsonRpcResponse | null>;
  start(): void;
  close(): void;
}

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_NAME = 'lintmux';
const DEFAULT_VERSION = '1.0.0';

const MCP_TOOLS = [
  {
    name: 'lintmux_check',
    description:
      'Run auto-detected or specified linters (tsc, eslint, biome, or custom providers) in parallel and return token-efficient deduplicated diagnostics.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: 'Target project directory to lint. Defaults to current working directory.',
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of file paths relative to cwd.',
        },
        providers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of provider names (e.g. ["tsc", "eslint", "biome"]).',
        },
        timeoutMs: {
          type: 'number',
          description: 'Per-provider execution timeout in milliseconds.',
        },
        dedupe: {
          type: 'boolean',
          description: 'Enable cross-tool deduplication. Defaults to true.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lintmux_detect',
    description:
      'Auto-detect configured linters and compilers in a project directory without executing them.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: 'Target project directory to inspect.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lintmux_status',
    description:
      'Return the latest cached and indie-pushed diagnostic snapshot and registered providers.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: {
          type: 'string',
          description: 'Optional directory context for relative path normalization.',
        },
      },
      additionalProperties: false,
    },
  },
];

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const filtered = value.filter((v): v is string => typeof v === 'string' && v.length > 0);
  return filtered.length > 0 ? filtered : undefined;
}

export function createMcpServer(options: McpServerOptions = {}): McpServerHandle {
  const defaultCwd = path.resolve(options.cwd ?? process.cwd());
  const hub = options.hub ?? new DiagnosticHub({ cwd: defaultCwd });
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const version = options.version ?? DEFAULT_VERSION;
  let rl: readline.Interface | null = null;

  async function dispatchToolCall(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
    const cwd = typeof args.cwd === 'string' && args.cwd.trim()
      ? path.resolve(defaultCwd, args.cwd)
      : defaultCwd;

    if (name === 'lintmux_check') {
      const result = await hub.run({
        cwd,
        files: asStringArray(args.files),
        providers: asStringArray(args.providers),
        timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
        dedupe: typeof args.dedupe === 'boolean' ? args.dedupe : true,
        uniqueKeyPrefix: `mcp:${cwd}`,
      });
      return {
        content: [{ type: 'text', text: agentReporter.format(result) }],
        isError: result.providerErrors.length > 0 && result.diagnostics.length === 0,
      };
    }

    if (name === 'lintmux_detect') {
      const detected = await hub.detectProviders(cwd);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              cwd,
              detected: detected.map((p) => p.name),
              registered: hub.getProviders().map((p) => p.name),
            }),
          },
        ],
      };
    }

    if (name === 'lintmux_status') {
      const snapshot = hub.getSnapshot(cwd);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              registered: hub.getProviders().map((p) => p.name),
              snapshot: JSON.parse(agentReporter.format(snapshot)),
            }),
          },
        ],
      };
    }

    return {
      content: [{ type: 'text', text: JSON.stringify({ error: `Unknown tool: ${name}` }) }],
      isError: true,
    };
  }

  async function handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const hasId = req.id !== undefined;
    const id = req.id ?? null;

    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return null;
    }

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: SERVER_NAME,
            version,
          },
        },
      };
    }

    if (req.method === 'ping') {
      return {
        jsonrpc: '2.0',
        id,
        result: {},
      };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };
    }

    if (req.method === 'tools/call') {
      const params = req.params ?? {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      const toolArgs =
        params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};

      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: 'Missing required tool name',
          },
        };
      }

      try {
        const result = await dispatchToolCall(toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result,
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (!hasId) {
      return null;
    }

    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${req.method}`,
      },
    };
  }

  async function handleMessage(raw: string): Promise<JsonRpcResponse | null> {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32700,
          message: 'Parse error: invalid JSON',
        },
      };
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed as JsonRpcRequest).jsonrpc !== '2.0' ||
      typeof (parsed as JsonRpcRequest).method !== 'string'
    ) {
      return {
        jsonrpc: '2.0',
        id: (parsed as JsonRpcRequest)?.id ?? null,
        error: {
          code: -32600,
          message: 'Invalid JSON-RPC 2.0 request',
        },
      };
    }

    return handleRequest(parsed as JsonRpcRequest);
  }

  function start(): void {
    if (rl) {
      return;
    }
    rl = readline.createInterface({
      input,
      crlfDelay: Infinity,
    });

    rl.on('line', (line) => {
      handleMessage(line)
        .then((response) => {
          if (response) {
            output.write(`${JSON.stringify(response)}\n`);
          }
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          const fallback: JsonRpcResponse = {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32603,
              message,
            },
          };
          output.write(`${JSON.stringify(fallback)}\n`);
        });
    });

    rl.on('close', () => {
      hub.dispose();
    });
  }

  function close(): void {
    if (rl) {
      rl.close();
      rl = null;
    }
    hub.dispose();
  }

  return {
    handleMessage,
    start,
    close,
  };
}

export function startMcpServer(options?: McpServerOptions): McpServerHandle {
  const server = createMcpServer(options);
  server.start();
  return server;
}
