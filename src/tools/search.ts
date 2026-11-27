import { z } from "zod";
import type { GitHub } from "../github";
import { isRepoAllowed } from "../policy";
import { isSensitivePath } from "../sanitize";
import { S, clip, defineTool, j, login, type Env, type ToolDef } from "../types";

const Q = { query: S.query, per_page: S.perPage, page: S.page };

const allowedFull = (full: unknown, env: Env): boolean => {
  const [o, r] = String(full ?? "").split("/");
  return !!o && !!r && isRepoAllowed(o, r, env);
};

const repoFromUrl = (u: unknown): string => String(u ?? "").split("/").slice(-2).join("/");

const search = (gh: GitHub, kind: string, q: string, per_page: number, page: number):
Promise<any> =>
  gh.json("GET", `/search/${kind}`, { query: { q, per_page, page } });

export const searchTools: ToolDef[] = [
  defineTool({
    name: "search_code",
    kind: "read",
    title: "搜索代码",
    description: "搜索代码。只返回仓库、路径和链接，不返回代码片段。可用 repo:、org:、language:、path: 等限定词。",
    input: z.object(Q),
    run: async ({ query, per_page, page }, { gh, env }) => {
      const d = await search(gh, "code", query, per_page, page);
      const items = (d.items ?? [])
        .filter((i: any) => allowedFull(i.repository?.full_name, env) && !isSensitivePath(String(i.path)))
        .map((i: any) => ({ repo: i.repository?.full_name, path: i.path, url: i.html_url }));
      return j({ total_count: d.total_count, items });
    },
  }),

  defineTool({
    name: "search_commits",
    kind: "read",
    title: "搜索提交",
    description: "按提交信息、作者、仓库等条件搜索提交。",
    input: z.object(Q),
    run: async ({ query, per_page, page }, { gh, env }) => {
      const d = await search(gh, "commits", query, per_page, page);
      const items = (d.items ?? [])
        .filter((c: any) => allowedFull(c.repository?.full_name, env))
        .map((c: any) => ({
          repo: c.repository?.full_name,
          sha: String(c.sha).slice(0, 7),
          message: clip(String(c.commit?.message ?? "").split("\n")[0], 200),
          author: c.commit?.author?.name,
          date: c.commit?.author?.date,
          url: c.html_url,
        }));
      return j({ total_count: d.total_count, items });
    },
  }),

  defineTool({
    name: "search_issues",
    kind: "read",
    title: "搜索 Issue",
    description: "搜索 Issue（自动加上 is:issue）。",
    input: z.object(Q),
    run: async ({ query, per_page, page }, { gh, env }) => {
      const d = await search(gh, "issues", `is:issue ${query}`, per_page, page);
      const items = (d.items ?? [])
        .filter((i: any) => allowedFull(repoFromUrl(i.repository_url), env))
        .map((i: any) => ({
          repo: repoFromUrl(i.repository_url),
          number: i.number,
          title: clip(i.title, 200),
          state: i.state,
          user: login(i.user),
          url: i.html_url,
        }));
      return j({ total_count: d.total_count, items });
    },
  }),

  defineTool({
    name: "search_pull_requests",
    kind: "read",
    title: "搜索 PR",
    description: "搜索 Pull Request（自动加上 is:pr）。",
    input: z.object(Q),
    run: async ({ query, per_page, page }, { gh, env }) => {
      const d = await search(gh, "issues", `is:pr ${query}`, per_page, page);
      const items = (d.items ?? [])
        .filter((i: any) => allowedFull(repoFromUrl(i.repository_url), env))
        .map((i: any) => ({
          repo: repoFromUrl(i.repository_url),
          number: i.number,
          title: clip(i.title, 200),
          state: i.state,
          user: login(i.user),
          url: i.html_url,
        }));
      return j({ total_count: d.total_count, items });
    },
  }),

  defineTool({
    name: "search_repositories",
    kind: "read",
    title: "搜索仓库",
    description: "搜索仓库。",
    input: z.object(Q),
    run: async ({ query, per_page, page }, { gh, env }) => {
      const d = await search(gh, "repositories", query, per_page, page);
      const items = (d.items ?? [])
        .filter((r: any) => allowedFull(r.full_name, env))
        .map((r: any) => ({
          full_name: r.full_name,
          description: clip(r.description, 200),
          stars: r.stargazers_count,
          language: r.language,
          pushed_at: r.pushed_at,
          private: r.private,
          url: r.html_url,
        }));
      return j({ total_count: d.total_count, items });
    },
  }),

  defineTool({
    name: "search_users",
    kind: "read",
    title: "搜索用户",
    description: "搜索 GitHub 用户或组织，只返回登录名、类型和主页链接。",
    input: z.object(Q),
    run: async ({ query, per_page, page }, { gh }) => {
      const d = await search(gh, "users", query, per_page, page);
      const items = (d.items ?? []).map((u: any) => ({
        login: u.login,
        type: u.type,
        url: u.html_url,
      }));
      return j({ total_count: d.total_count, items });
    },
  }),
];
