import { z } from "zod";
import { S, clip, defineTool, j, pick, type ToolDef } from "../types";

export const orgTools: ToolDef[] = [
  defineTool({
    name: "list_teams",
    kind: "read",
    title: "组织团队列表",
    description: "列出组织下的团队。需要组织级读权限，默认关闭。",
    input: z.object({ org: S.org, per_page: S.perPage, page: S.page }),
    run: async ({ org, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/orgs/${org}/teams`, { query: { per_page, page } });
      return j(
        d.map((t) => ({
          ...pick(t, ["name", "slug", "privacy", "html_url"]),
          description: clip(t.description, 200),
        }))
      );
    },
  }),

  defineTool({
    name: "list_collaborators",
    kind: "read",
    title: "仓库协作者列表",
    description: "列出仓库协作者及其角色。需要管理级读权限，默认关闭。",
    input: z.object({ owner: S.owner, repo: S.repo, per_page: S.perPage, page: S.page }),
    run: async ({ owner, repo, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/collaborators`, {
        query: { per_page, page },
      });
      return j(d.map((u) => pick(u, ["login", "role_name", "html_url"])));
    },
  }),

  defineTool({
    name: "list_org_members",
    kind: "read",
    title: "组织成员列表",
    description: "列出组织成员的登录名。需要组织成员读权限，默认关闭。",
    input: z.object({ org: S.org, per_page: S.perPage, page: S.page }),
    run: async ({ org, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/orgs/${org}/members`, { query: { per_page, page } });
      return j(d.map((u) => pick(u, ["login", "html_url"])));
    },
  }),

  defineTool({
    name: "list_secret_scanning_alerts",
    kind: "read",
    title: "密钥扫描告警",
    description: "列出仓库的 Secret Scanning 告警：类型、状态、时间和链接。出于安全考虑永不返回密钥本身。需要 Secret scanning alerts 读权限。",
    input: z.object({
      owner: S.owner,
      repo: S.repo,
      state: z.enum(["open", "resolved"]).optional(),
      per_page: S.perPage,
      page: S.page,
    }),
    run: async ({ owner, repo, state, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/secret-scanning/alerts`, {
        query: { state, per_page, page },
      });
      return j(
        d.map((a) => ({
          number: a.number,
          state: a.state,
          resolution: a.resolution ?? null,
          type: a.secret_type_display_name ?? a.secret_type,
          validity: a.validity ?? null,
          created_at: a.created_at,
          url: a.html_url,
        }))
      );
    },
  }),
];
