import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";
import type { Env } from "./types";

const handler = createMcpHandler(createServer, { route: "/mcp", corsOptions: false });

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

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return new Response("ok");
    if (url.pathname !== "/mcp") return new Response("Not Found", { status: 404 });

    if (!env.GITHUB_TOKEN || !env.MCP_AUTH_TOKEN || env.MCP_AUTH_TOKEN.length < 32) {
      return new Response("Service not configured", { status: 503 });
    }

    const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "");
    if (!m || !(await safeEqual(m[1], env.MCP_AUTH_TOKEN))) {
      return new Response("Unauthorized", { status: 401 });
    }

    try {
      return await handler(request, env, ctx);
    } catch {
      return new Response("Internal Error", { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
