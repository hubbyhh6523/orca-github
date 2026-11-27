import { z } from "zod";
import { S, UserError, clip, defineTool, j, login, pick, type ToolDef } from "../types";

const RO = { owner: S.owner, repo: S.repo };
const issueBrief = (i: any) => ({
  number: i.number,
  title: clip(i.title, 200),
  state: i.state,
  user: login(i.user),
  labels: (i.labels ?? []).map((l: any) => (typeof l === "string" ? l : l.name)),
  comments: i.comments,
  updated_at: i.updated_at,
  url: i.html_url,
});

export const issueTools: ToolDef[] = [
  defineTool({
    name: "list_issues",
    kind: "read",
    title: "Issue 列表",
    description: "列出 Issue（不含 Pull Request）。",
    input: z.object({
      ...RO,
      state: S.state,
      labels: z.string().max(200).optional(),
      per_page: S.perPage,
      page: S.page,
    }),
    run: async ({ owner, repo, state, labels, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/issues`, {
        query: { state, labels, per_page, page },
      });
      return j(d.filter((i) => !i.pull_request).map(issueBrief));
    },
  }),

  defineTool({
    name: "get_issue",
    kind: "read",
    title: "Issue 详情",
    description: "读取单个 Issue 的正文和元信息。",
    input: z.object({ ...RO, number: S.num }),
    run: async ({ owner, repo, number }, { gh }) => {
      const d: any = await gh.json("GET", `/repos/${owner}/${repo}/issues/${number}`);
      return j({
        ...issueBrief(d),
        assignees: (d.assignees ?? []).map(login),
        created_at: d.created_at,
        body: clip(d.body, 6000),
      });
    },
  }),

  defineTool({
    name: "get_issue_comments",
    kind: "read",
    title: "Issue 评论",
    description: "读取 Issue 的评论。",
    input: z.object({ ...RO, number: S.num, per_page: S.perPage, page: S.page }),
    run: async ({ owner, repo, number, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/issues/${number}/comments`, {
        query: { per_page, page },
      });
      return j(
        d.map((c) => ({ id: c.id, user: login(c.user), created_at: c.created_at, body: clip(c.body, 2000) }))
      );
    },
  }),

  defineTool({
    name: "list_sub_issues",
    kind: "read",
    title: "子 Issue 列表",
    description: "列出某个 Issue 下的子 Issue。",
    input: z.object({ ...RO, number: S.num, per_page: S.perPage, page: S.page }),
    run: async ({ owner, repo, number, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/issues/${number}/sub_issues`, {
        query: { per_page, page },
      });
      return j(d.map((i) => pick(i, ["number", "title", "state", "html_url"])));
    },
  }),

  defineTool({
    name: "create_issue",
    kind: "write",
    title: "创建 Issue",
    description: "创建 Issue。",
    input: z.object({
      ...RO,
      title: z.string().min(1).max(256),
      body: z.string().max(20000).optional(),
      labels: z.array(z.string().max(50)).max(20).optional(),
      assignees: z.array(z.string().max(50)).max(10).optional(),
    }),
    preview: (a) => `在 ${a.owner}/${a.repo} 创建 Issue「${clip(a.title, 80)}」`,
    run: async ({ owner, repo, ...body }, { gh }) => {
      const d: any = await gh.json("POST", `/repos/${owner}/${repo}/issues`, { body });
      return j(pick(d, ["number", "html_url"]));
    },
  }),

  defineTool({
    name: "update_issue",
    kind: "write",
    title: "更新 Issue",
    description: "修改 Issue 的标题、正文、状态、标签或负责人。",
    input: z.object({
      ...RO,
      number: S.num,
      title: z.string().min(1).max(256).optional(),
      body: z.string().max(20000).optional(),
      state: z.enum(["open", "closed"]).optional(),
      state_reason: z.enum(["completed", "not_planned", "reopened"]).optional(),
      labels: z.array(z.string().max(50)).max(20).optional(),
      assignees: z.array(z.string().max(50)).max(10).optional(),
    }),
    preview: (a) => `更新 ${a.owner}/${a.repo} 的 Issue #${a.number}`,
    run: async ({ owner, repo, number, ...patch }, { gh }) => {
      const d: any = await gh.json("PATCH", `/repos/${owner}/${repo}/issues/${number}`, { body: patch });
      return j(pick(d, ["number", "state", "html_url"]));
    },
  }),

  defineTool({
    name: "add_issue_comment",
    kind: "write",
    title: "评论 Issue",
    description: "给 Issue 或 Pull Request 添加评论。",
    input: z.object({ ...RO, number: S.num, body: z.string().min(1).max(20000) }),
    preview: (a) => `在 ${a.owner}/${a.repo} 的 #${a.number} 发表评论 (${a.body.length} 字符)`,
    run: async ({ owner, repo, number, body }, { gh }) => {
      const d: any = await gh.json("POST", `/repos/${owner}/${repo}/issues/${number}/comments`, {
        body: { body },
      });
      return j(pick(d, ["id", "html_url"]));
    },
  }),

  defineTool({
    name: "manage_sub_issues",
    kind: "write",
    title: "管理子 Issue",
    description: "为父 Issue 添加、移除子 Issue，或调整子 Issue 顺序。编号均为 Issue 编号。",
    input: z.object({
      ...RO,
      number: S.num.describe("父 Issue 编号"),
      action: z.enum(["add", "remove", "reprioritize"]),
      sub_issue_number: S.num,
      after_number: S.num.optional().describe("reprioritize 时，放在哪个子 Issue 之后"),
      replace_parent: z.boolean().default(false),
    }),
    preview: (a) => `对 ${a.owner}/${a.repo} 的 #${a.number} 执行子 Issue 操作 ${a.action} (子 #${a.sub_issue_number})`,
    run: async ({ owner, repo, number, action, sub_issue_number, after_number, replace_parent }, { gh }) => {
      const base = `/repos/${owner}/${repo}/issues/${number}`;
      const idOf = async (n: number): Promise<number> =>
        (await gh.json("GET", `/repos/${owner}/${repo}/issues/${n}`)).id as number;
      const sub = await idOf(sub_issue_number);
      if (action === "add") {
        await gh.json("POST", `${base}/sub_issues`, { body: { sub_issue_id: sub, replace_parent } });
      } else if (action === "remove") {
        await gh.json("DELETE", `${base}/sub_issue`, { body: { sub_issue_id: sub } });
      } else {
        if (!after_number) throw new UserError("reprioritize 需要提供 after_number。");
        await gh.json("PATCH", `${base}/sub_issues/priority`, {
          body: { sub_issue_id: sub, after_id: await idOf(after_number) },
        });
      }
      return j({ ok: true, action });
    },
  }),
];
