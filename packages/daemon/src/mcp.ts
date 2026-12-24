import readline from "node:readline";
import { PRMPTD_VERSION, type RewriteResponse } from "@prmptd/shared";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const DAEMON_URL = (process.env.PRMPTD_URL || "http://127.0.0.1:4318").replace(/\/+$/, "");
const AUTH_TOKEN = process.env.PRMPTD_AUTH_TOKEN?.trim();

const TOOL_DEFINITION = {
  name: "rewrite_prompt",
  description:
    "Rewrite and scope a draft AI prompt for web, gemini, copilot, codex, or antigravity via the local prmptd daemon (/v1/rewrite).",
  inputSchema: {
    type: "object",
    required: ["draft"],
    properties: {
      draft: {
        type: "string",
        description: "The raw prompt draft to rewrite and scope."
      },
      target: {
        type: "string",
        enum: ["auto", "web", "gemini", "copilot", "codex", "antigravity", "claude"],
        description: "Target AI assistant profile (defaults to auto intent routing)."
      },
      framing: {
        type: "string",
        enum: ["auto", "web", "ai"],
        description: "Optional framing override: auto, web (chat/tutor/Q&A), or ai (agent/coding)."
      },
      provider: {
        type: "string",
        enum: ["openai", "gemini", "anthropic", "local"],
        description: "Optional provider override."
      },
      model: {
        type: "string",
        description: "Optional model override."
      },
      humanize: {
        type: "boolean",
        description: "De-robotize phrasing while preserving target-specific constraints."
      },
      lockedSpans: {
        type: "array",
        items: { type: "string" },
        description: "Exact phrases or requirements that must be preserved verbatim."
      },
      presetId: {
        type: "string",
        description: "Optional workspace preset identifier."
      },
      context: {
        type: "object",
        description: "Optional lightweight workspace and git context.",
        properties: {
          workspaceName: { type: "string" },
          activeFile: { type: "string" },
          languageId: { type: "string" },
          selection: { type: "string" },
          gitBranch: { type: "string" },
          modifiedFiles: { type: "array", items: { type: "string" } },
          packageScripts: { type: "object", additionalProperties: { type: "string" } },
          notes: { type: "string" }
        }
      }
    }
  }
};

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id: string | number | null, result: unknown): void {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id: string | number | null, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleToolCall(args: Record<string, unknown>): Promise<unknown> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (AUTH_TOKEN) {
    headers["X-Prmptd-Token"] = AUTH_TOKEN;
  }

  const res = await fetch(`${DAEMON_URL}/v1/rewrite`, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(35000)
  });

  const text = await res.text();
  if (!res.ok) {
    return {
      isError: true,
      content: [{ type: "text", text: `prmptd daemon error (${res.status}): ${text}` }]
    };
  }

  const parsed = JSON.parse(text) as RewriteResponse;
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(parsed, null, 2)
      }
    ]
  };
}

async function handleMessage(msg: JsonRpcRequest): Promise<void> {
  const id = msg.id ?? null;

  if (!msg.method) {
    if (msg.id !== undefined) sendError(id, -32600, "Invalid Request");
    return;
  }

  if (msg.method === "notifications/initialized" || msg.id === undefined) {
    return;
  }

  if (msg.method === "initialize") {
    const requestedVersion =
      typeof msg.params?.protocolVersion === "string"
        ? msg.params.protocolVersion
        : "2024-11-05";
    sendResult(id, {
      protocolVersion: requestedVersion,
      capabilities: {
        tools: {}
      },
      serverInfo: {
        name: "prmptd-mcp",
        version: PRMPTD_VERSION
      }
    });
    return;
  }

  if (msg.method === "tools/list") {
    sendResult(id, {
      tools: [TOOL_DEFINITION]
    });
    return;
  }

  if (msg.method === "tools/call") {
    const name = msg.params?.name;
    if (name !== "rewrite_prompt") {
      sendError(id, -32602, `Unknown tool: ${String(name)}`);
      return;
    }
    const args =
      msg.params?.arguments && typeof msg.params.arguments === "object"
        ? (msg.params.arguments as Record<string, unknown>)
        : {};
    try {
      const result = await handleToolCall(args);
      sendResult(id, result);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      sendResult(id, {
        isError: true,
        content: [
          {
            type: "text",
            text: `Failed to reach prmptd daemon at ${DAEMON_URL}: ${detail}`
          }
        ]
      });
    }
    return;
  }

  sendError(id, -32601, `Method not found: ${msg.method}`);
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed: JsonRpcRequest;
  try {
    parsed = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    sendError(null, -32700, "Parse error");
    return;
  }
  handleMessage(parsed).catch((err) => {
    console.error("[prmptd-mcp] unhandled error:", err);
  });
});

process.stdin.on("end", () => {
  process.exit(0);
});
