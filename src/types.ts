import { z } from "zod";
import type { GitHub } from "./github";

export interface Env {
  GITHUB_TOKEN: string;
  MCP_AUTH_TOKEN: string;
  WRITE_MODE?: string;
  TOOL_POLICY?: string;
  ALLOWED_REPOS?: string;
  MAX_OUTPUT_CHARS?: string;
  MAX_FILE_BYTES?: string;
}

// 可以安全呈给模型的错误
export class UserError extends Error {}

export interface Ctx {
  gh: GitHub;
  env: Env;
  maxBytes: number;
}

export interface ToolDef {
  name: string;
  kind: "read" | "write";
  title: string;
  description: string;
  input: z.ZodObject<any>;
  danger?: boolean;
  preview?: (args: any) => string;
  run: (args: any, ctx: Ctx) => Promise<string>;
}

export function defineTool<T extends z.ZodRawShape>(d: {
  name: string;
  kind: "read" | "write";
  title: string;
  description: string;
  input: z.ZodObject<T>;
  danger?: boolean;
  preview?: (a: z.infer<z.ZodObject<T>>) => string;
  run: (a: z.infer<z.ZodObject<T>>, c: Ctx) => Promise<string>;
}): ToolDef {
  return d as unknown as ToolDef;
}

export const NAME = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/, "名称不合法");

export const S = {
  owner: NAME.describe("仓库所有者（用户或组织）"),
  repo: NAME.describe("仓库名"),
  org: NAME.describe("组织名"),
  num: z.number().int().positive(),
  branch: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[-A-Za-z0-9_.\/-]+$/, "分支名不合法")
    .refine((v) => !v.includes(".."), "分支名不合法"),
  sha: z.string().regex(/^[0-9a-f]{7,40}$/, "sha 不合法"),
  page: z.number().int().min(1).max(100).default(1),
  perPage: z.number().int().min(1).max(50).default(20),
  state: z.enum(["open", "closed", "all"]).default("open"),
  query: z.string().min(1).max(256),
};

export const j = (v: unknown): string => JSON.stringify(v, null, 1);

export const enc = encodeURIComponent;
export const encPath = (p: string): string => p.split("/").map(enc).join("/");

export function clip(s: unknown, n = 500): string {
  const t = typeof s === "string" ? s : "";
  return t.length > n ? t.slice(0, n) + "…" : t;
}

export function pick(o: any, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!o) return out;
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) out[k] = o[k];
  return out;
}

export const login = (u: any): string | null => u?.login ?? null;

export function toB64(s: string): string {
  const b = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) {
    bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// 二进制内容返回 null
export function fromB64(b64: string): string | null {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (bytes.includes(0)) return null;
  return new TextDecoder("utf-8").decode(bytes);
}
