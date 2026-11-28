import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { GhError, GitHub } from "./github";
import { PolicyError, assertRepoAllowed, decide, isVisible, resolveMode } from "./policy";
import { redact, truncate } from "./sanitize";
import { UserError, type Env, type ToolDef } from "./types";
import { repoTools } from "./tools/repo";
import { issueTools } from "./tools/issues";
import { pullTools } from "./tools/pulls";
import { searchTools } from "./tools/search";
import { orgTools } from "./tools/org";

const ALL_TOOLS: ToolDef[] = [
  ...repoTools,
  ...issueTools,
  ...pullTools,
  ...searchTools,
  ...orgTools,
];

const num = (v: string | undefined, d: number, lo: number, hi: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d;
};

function errText(e: unknown): string {
  if (e instanceof GhError || e instanceof UserError || e instanceof PolicyError) return e.message;
  return "内部错误，请稍后再试。";
}

type Register = (
  name: string,
  config: unknown,
  cb: (args: any) => Promise<unknown>
) => unknown;

// env 可由调用方传入（Node 入口传 process.env 拼出的 Env）；
// Worker 入口的 handler 传的是 McpRequestContext，此时改从 Cloudflare Workers
// 绑定读取。动态 import 保证 Node 下永远不加载 cloudflare:workers。
export async function createServer(envOrCtx?: Env | McpRequestContext): Promise<McpServer> {
  const e: Env =
    envOrCtx !== undefined &&
    typeof (envOrCtx as Env).GITHUB_TOKEN === "string"
      ? (envOrCtx as Env)
      : ((await import("cloudflare:workers")).env as unknown as Env);
  const server = new McpServer({ name: "github-mcp-personal", version: "1.0.0" });
  const register = server.registerTool.bind(server) as unknown as Register;
  const gh = new GitHub(e.GITHUB_TOKEN);
  const maxOut = num(e.MAX_OUTPUT_CHARS, 20000, 1000, 100000);
  const maxBytes = num(e.MAX_FILE_BYTES, 100000, 1000, 1000000);
  const secrets = [e.GITHUB_TOKEN, e.MCP_AUTH_TOKEN];

  const out = (text: string, isError = false) => ({
    content: [{ type: "text" as const, text: truncate(redact(text, secrets), maxOut) }],
    ...(isError ? { isError: true } : {}),
  });

  for (const def of ALL_TOOLS) {
    if (!isVisible(def.name, def.kind, e)) continue;

    const withConfirm = def.kind === "write" || resolveMode(def.name, def.kind, e) === "ask";
    const schema = withConfirm
      ? def.input.extend({
          confirm: z.boolean().optional().describe("确认执行。首次调用不带，用于预览。"),
        })
      : def.input;

    const title = def.kind === "write" ? `${def.title} (写操作${def.danger ? "，高危" : ""})` : def.title;
    const annotations =
      def.kind === "read"
        ? { readOnlyHint: true, openWorldHint: true }
        : { readOnlyHint: false, destructiveHint: !!def.danger, openWorldHint: true };

    register(
      def.name,
      { title, description: def.description, inputSchema: schema, annotations },
      async (args: any) => {
        try {
          if (typeof args.owner === "string" && typeof args.repo === "string") {
            assertRepoAllowed(args.owner, args.repo, e);
          }
          const { confirm, ...rest } = args ?? {};
          const summary = def.preview ? def.preview(rest) : `执行 ${def.name}`;
          const d = decide(def.name, def.kind, e, confirm, summary);
          if (d.action === "deny") return out(d.message, true);
          if (d.action === "confirm") {
            return out(`${d.message}\n参数: ${JSON.stringify(rest).slice(0, 800)}`);
          }
          return out(await def.run(rest, { gh, env: e, maxBytes }));
        } catch (err) {
          return out(errText(err), true);
        }
      }
    );
  }
  return server;
}
