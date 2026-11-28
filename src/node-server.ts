// Node.js 入口：把同一个 MCP 服务跑成普通 HTTP 服务器（用于 blitz 等容器平台）。
// 与 Worker 入口（src/index.ts）行为一致：/healthz 返回 ok，/mcp 走 Bearer 鉴权，
// 未配置密钥时返回 503。全部配置来自环境变量，不写死任何密钥与策略。
import { createServer as createHttpServer } from "node:http";
import { Buffer } from "node:buffer";
import process from "node:process";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer } from "./server";
import type { Env } from "./types";

const env: Env = {
  GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? "",
  MCP_AUTH_TOKEN: process.env.MCP_AUTH_TOKEN ?? "",
  WRITE_MODE: process.env.WRITE_MODE,
  TOOL_POLICY: process.env.TOOL_POLICY,
  ALLOWED_REPOS: process.env.ALLOWED_REPOS,
  MAX_OUTPUT_CHARS: process.env.MAX_OUTPUT_CHARS,
  MAX_FILE_BYTES: process.env.MAX_FILE_BYTES,
};

// 与 src/index.ts 相同的恒时比较，避免时序侧信道。
async function safeEqual(a: string, b: string): Promise<boolean> {
  const te = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", te.encode(a)),
    crypto.subtle.digest("SHA-256", te.encode(b)),
  ]);
  const va = new Uint8Array(x);
  const vb = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

// 无状态模式（与 Worker 的 agents handler 一致）：每次请求新建一个 server 实例。
const handler = createMcpHandler(() => createServer(env));

const PORT = Number(process.env.PORT ?? "8080") || 8080;

const server = createHttpServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);

    if (url.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }

    if (!env.GITHUB_TOKEN || !env.MCP_AUTH_TOKEN || env.MCP_AUTH_TOKEN.length < 32) {
      res.writeHead(503, { "Content-Type": "text/plain" });
      res.end("Service not configured");
      return;
    }

    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    if (!m || !(await safeEqual(m[1], env.MCP_AUTH_TOKEN))) {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end("Unauthorized");
      return;
    }

    // node:http 请求 -> Web Request
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const request = new Request(url.toString(), {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: body !== undefined && req.method !== "GET" && req.method !== "HEAD" ? body : undefined,
    });

    const response = await handler.fetch(request);

    // Web Response -> node:http 响应（流式透传，支持 SSE）
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(value);
      }
    }
    res.end();
  } catch {
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("Internal Error");
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`github-mcp (node) listening on 0.0.0.0:${PORT}`);
});
