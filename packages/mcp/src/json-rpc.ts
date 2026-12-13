import type { JsonObject, JsonValue } from "@0xsarwagya/ontoly-core";
import type { McpCapability } from "./index";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

export interface McpToolOutcome {
  readonly payload: unknown;
  readonly isError: boolean;
}

export interface McpToolServer {
  readonly serverInfo: { readonly name: string; readonly version: string };
  readonly listTools: () => Promise<readonly McpCapability[]>;
  readonly callTool: (name: string, input: JsonObject) => Promise<McpToolOutcome>;
}

export interface JsonRpcMessage {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null | undefined;
  readonly method?: string | undefined;
  readonly params?: JsonValue | undefined;
}

type JsonRpcId = string | number | null;
type MethodHandler = (server: McpToolServer, params: JsonObject) => Promise<JsonValue>;

class JsonRpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

const METHOD_HANDLERS = new Map<string, MethodHandler>([
  ["initialize", async (server, params) => ({
    protocolVersion: negotiateProtocolVersion(params.protocolVersion),
    capabilities: { tools: { listChanged: false } },
    serverInfo: server.serverInfo,
  })],
  ["ping", async () => ({})],
  ["tools/list", async (server) => ({
    tools: (await server.listTools()).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  })],
  ["tools/call", callTool],
]);

export function isJsonRpcMessage(message: unknown): message is JsonRpcMessage {
  return typeof message === "object" && message !== null && (message as { jsonrpc?: unknown }).jsonrpc === "2.0";
}

/** Answers one MCP JSON-RPC message; notifications and client responses get no answer. */
export async function answerJsonRpcMessage(server: McpToolServer, message: JsonRpcMessage): Promise<JsonObject | undefined> {
  if (message.id === undefined || message.method === undefined) {
    return undefined;
  }

  const handler = METHOD_HANDLERS.get(message.method);
  if (!handler) {
    return errorReply(message.id, METHOD_NOT_FOUND, `Method not found: ${message.method}`);
  }

  try {
    const params = isPlainObject(message.params) ? message.params : {};
    return { jsonrpc: "2.0", id: message.id, result: await handler(server, params) };
  } catch (error) {
    return error instanceof JsonRpcError
      ? errorReply(message.id, error.code, error.message)
      : errorReply(message.id, INTERNAL_ERROR, error instanceof Error ? error.message : String(error));
  }
}

async function callTool(server: McpToolServer, params: JsonObject): Promise<JsonValue> {
  const name = params.name;
  const tools = await server.listTools();
  if (typeof name !== "string" || !tools.some((tool) => tool.name === name)) {
    throw new JsonRpcError(INVALID_PARAMS, `Unknown tool: ${String(name)}. Call tools/list for the tool names.`);
  }

  const toolInput = isPlainObject(params.arguments) ? params.arguments : {};
  const outcome = await server.callTool(name, toolInput);
  return {
    content: [{ type: "text", text: JSON.stringify(outcome.payload) }],
    isError: outcome.isError,
  };
}

function errorReply(id: JsonRpcId, code: number, message: string): JsonObject {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function negotiateProtocolVersion(requested: JsonValue | undefined): string {
  return SUPPORTED_PROTOCOL_VERSIONS.find((version) => version === requested) ?? LATEST_PROTOCOL_VERSION;
}

function isPlainObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
