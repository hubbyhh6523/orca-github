import { redact } from "./sanitize";

export class GhError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const API = "https://api.github.com";
type Q = Record<string, string | number | boolean | undefined>;
interface Opts {
  query?: Q;
  body?: unknown;
  accept?: string;
}

export class GitHub {
  constructor(private readonly token: string) {}

  private async send(method: string, path: string, o: Opts): Promise<Response> {
    if (!path.startsWith("/")) throw new GhError(400, "invalid path");
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(o.query ?? {})) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: o.accept ?? "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "personal-github-mcp",
    };
    if (o.body !== undefined) headers["Content-Type"] = "application/json";

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method,
        headers,
        body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new GhError(0, "无法连接 GitHub API 或请求超时");
    }

    if (!res.ok) {
      let msg = "";
      try {
        const t = await res.text();
        try {
          msg = JSON.parse(t).message ?? "";
        } catch {
          msg = t;
        }
      } catch {
        /* ignore */
      }
      throw new GhError(res.status, `GitHub API ${res.status}: ${redact(String(msg)).slice(0, 200)}`);
    }
    return res;
  }

  async json<T = any>(method: string, path: string, o: Opts = {}): Promise<T> {
    const res = await this.send(method, path, o);
    if (res.status === 204) return null as T;
    return (await res.json()) as T;
  }

  async text(path: string, accept: string, query?: Q): Promise<string> {
    const res = await this.send("GET", path, { accept, query });
    return res.text();
  }

  async graphql<T = any>(query: string, variables: Record<string, unknown>): Promise<T> {
    const d: any = await this.json("POST", "/graphql", { body: { query, variables } });
    if (d?.errors?.length) {
      throw new GhError(200, `GraphQL 错误: ${redact(String(d.errors[0]?.message ?? "unknown")).slice(0, 200)}`);
    }
    return d.data as T;
  }
}
