export type ToolMode = "allow" | "ask" | "off";
export type ToolKind = "read" | "write";

export interface PolicyEnv {
  WRITE_MODE?: string;
  TOOL_POLICY?: string;
  ALLOWED_REPOS?: string;
}

export class PolicyError extends Error {}

const RANK: Record<ToolMode, number> = { allow: 0, ask: 1, off: 2 };
const isMode = (v: unknown): v is ToolMode =>
  v === "allow" || v === "ask" || v === "off";

// 配置缺失或拼写错误一律 off 处理
export function parseWriteMode(v?: string): ToolMode {
  return v === "ask" || v === "allow" ? v : "off";
}

function parseOverrides(raw?: string): Record<string, ToolMode> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    const out: Record<string, ToolMode> = {};
    for (const [k, v] of Object.entries(obj ?? {})) if (isMode(v)) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

// 只读工具默认 allow；写工具取 WRITE_MODE。
// 单工具覆盖对工具只能收紧，不能超过 WRITE_MODE。
export function resolveMode(name: string, kind: ToolKind, env: PolicyEnv): ToolMode {
  const base: ToolMode = kind === "read" ? "allow" : parseWriteMode(env.WRITE_MODE);
  const o = parseOverrides(env.TOOL_POLICY)[name];
  if (!o) return base;
  if (kind === "read") return o;
  return RANK[o] > RANK[base] ? o : base;
}

export type Decision =
  | { action: "run" }
  | { action: "confirm"; message: string }
  | { action: "deny"; message: string };

export function decide(
  name: string,
  kind: ToolKind,
  env: PolicyEnv,
  confirm: boolean | undefined,
  summary: string
): Decision {
  const mode = resolveMode(name, kind, env);
  if (mode === "off") return { action: "deny", message: `工具 ${name} 已被策略关闭。` };
  if (mode === "ask" && confirm !== true) {
    return {
      action: "confirm",
      message: `需要确认：${summary}。尚未执行。确认无误后请带 confirm=true 重新调用。`,
    };
  }
  return { action: "run" };
}

// off 的工具不注册，对模型完全隐藏
export const isVisible = (name: string, kind: ToolKind, env: PolicyEnv): boolean =>
  resolveMode(name, kind, env) !== "off";

// ALLOWED_REPOS：逗号分隔，格式 "owner/repo" 或 "owner/*"，空表示不额外限制
export function isRepoAllowed(owner: string, repo: string, env: PolicyEnv): boolean {
  const list = (env.ALLOWED_REPOS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.length === 0) return true;
  const o = owner.toLowerCase();
  const r = repo.toLowerCase();
  return list.some((p) => p === `${o}/${r}` || p === `${o}/*`);
}

export function assertRepoAllowed(owner: string, repo: string, env: PolicyEnv): void {
  if (!isRepoAllowed(owner, repo, env)) throw new PolicyError("该仓库不在允许列表内。");
}
