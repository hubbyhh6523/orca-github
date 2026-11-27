import { z } from "zod";
import { S, UserError, clip, defineTool, j, login, pick, type ToolDef } from "../types";
import { isSensitivePath } from "../sanitize";

const RO = { owner: S.owner, repo: S.repo };

function filterDiff(diff: string): string {
  return diff
    .split(/(?=^diff --git )/m)
    .map((part) => {
      const m = /^diff --git a\/(.+?) b\/(.+?)$/m.exec(part);
      if (m && (isSensitivePath(m[1]) || isSensitivePath(m[2]))) {
        return `diff --git a/${m[1]} b/${m[2]}\n[敏感文件，内容已省略]\n`;
      }
      return part;
    })
    .join("");
}

const THREADS_Q = 'query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:50){nodes{id isResolved isOutdated path line comments(first:20){nodes{databaseId author{login} body createdAt}}}}}}}';
const THREAD_REPO_Q = 'query($id:ID!){node(id:$id){... on PullRequestReviewThread{pullRequest{repository{nameWithOwner}}}}}';
const RESOLVE_M = 'mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}';

export const pullTools: ToolDef[] = [
  defineTool({
    name: "list_pull_requests",
    kind: "read",
    title: "PR 列表",
    description: "列出 Pull Request。",
    input: z.object({
      ...RO,
      state: S.state,
      head: z.string().max(200).optional(),
      base: S.branch.optional(),
      per_page: S.perPage,
      page: S.page,
    }),
    run: async ({ owner, repo, state, head, base, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/pulls`, {
        query: { state, head, base, per_page, page },
      });
      return j(
        d.map((p) => ({
          number: p.number,
          title: clip(p.title, 200),
          state: p.state,
          draft: p.draft,
          user: login(p.user),
          head: p.head?.ref,
          base: p.base?.ref,
          updated_at: p.updated_at,
          url: p.html_url,
        }))
      );
    },
  }),

  defineTool({
    name: "get_pull_request",
    kind: "read",
    title: "PR 详情",
    description: "读取 Pull Request 的详情、合并状态和改动规模。",
    input: z.object({ ...RO, number: S.num }),
    run: async ({ owner, repo, number }, { gh }) => {
      const p: any = await gh.json("GET", `/repos/${owner}/${repo}/pulls/${number}`);
      return j({
        ...pick(p, [
          "number", "title", "state", "draft", "merged", "mergeable", "mergeable_state",
          "additions", "deletions", "changed_files", "commits", "comments", "review_comments",
          "created_at", "updated_at", "html_url",
        ]),
        user: login(p.user),
        head: p.head?.ref,
        head_sha: p.head?.sha,
        base: p.base?.ref,
        body: clip(p.body, 6000),
      });
    },
  }),

  defineTool({
    name: "get_pull_request_diff",
    kind: "read",
    title: "PR diff",
    description: "读取 Pull Request 的 diff。敏感文件的改动内容会被省略，整体输出会被截断。",
    input: z.object({ ...RO, number: S.num }),
    run: async ({ owner, repo, number }, { gh }) => {
      const t = await gh.text(`/repos/${owner}/${repo}/pulls/${number}`, "application/vnd.github.v3.diff");
      return filterDiff(t);
    },
  }),

  defineTool({
    name: "get_pull_request_files",
    kind: "read",
    title: "PR 改动文件",
    description: "列出 Pull Request 改动的文件 (不含 patch)。",
    input: z.object({ ...RO, number: S.num, per_page: z.number().int().min(1).max(100).default(50), page: S.page }),
    run: async ({ owner, repo, number, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/pulls/${number}/files`, {
        query: { per_page, page },
      });
      return j(d.map((f) => pick(f, ["filename", "status", "additions", "deletions"])));
    },
  }),

  defineTool({
    name: "get_pull_request_comments",
    kind: "read",
    title: "PR 评审讨论",
    description: "读取 Pull Request 的评审讨论线程，包含线程 ID (可用于 resolve_review_thread) 和评论 ID (可用于 reply_to_review_comment)。",
    input: z.object({ ...RO, number: S.num }),
    run: async ({ owner, repo, number }, { gh }) => {
      const d: any = await gh.graphql(THREADS_Q, { o: owner, r: repo, n: number });
      const nodes: any[] = d?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
      return j(
        nodes.map((t) => ({
          thread_id: t.id,
          resolved: t.isResolved,
          outdated: t.isOutdated,
          path: t.path,
          line: t.line,
          comments: (t.comments?.nodes ?? []).map((c: any) => ({
            comment_id: c.databaseId,
            user: c.author?.login ?? null,
            created_at: c.createdAt,
            body: clip(c.body, 1500),
          })),
        }))
      );
    },
  }),

  defineTool({
    name: "get_pull_request_reviews",
    kind: "read",
    title: "PR Review 列表",
    description: "读取 Pull Request 的 Review (批准、请求修改等)。",
    input: z.object({ ...RO, number: S.num }),
    run: async ({ owner, repo, number }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/pulls/${number}/reviews`, {
        query: { per_page: 50 },
      });
      return j(
        d.map((r) => ({
          id: r.id,
          user: login(r.user),
          state: r.state,
          submitted_at: r.submitted_at,
          body: clip(r.body, 1500),
        }))
      );
    },
  }),

  defineTool({
    name: "get_pull_request_status",
    kind: "read",
    title: "PR 检查状态",
    description: "读取 Pull Request 最新提交的 CI 状态和 Check Runs。",
    input: z.object({ ...RO, number: S.num }),
    run: async ({ owner, repo, number }, { gh }) => {
      const p: any = await gh.json("GET", `/repos/${owner}/${repo}/pulls/${number}`);
      const sha: string = p.head.sha;
      const [st, ck]: any[] = await Promise.all([
        gh.json("GET", `/repos/${owner}/${repo}/commits/${sha}/status`),
        gh.json("GET", `/repos/${owner}/${repo}/commits/${sha}/check-runs`, { query: { per_page: 50 } }),
      ]);
      return j({
        sha: sha.slice(0, 7),
        combined_state: st.state,
        statuses: (st.statuses ?? []).map((s: any) => ({ context: s.context, state: s.state })),
        check_runs: (ck.check_runs ?? []).map((c: any) => ({
          name: c.name,
          status: c.status,
          conclusion: c.conclusion,
        })),
      });
    },
  }),

  defineTool({
    name: "create_pull_request",
    kind: "write",
    title: "创建 PR",
    description: "创建 Pull Request。",
    input: z.object({
      ...RO,
      title: z.string().min(1).max(256),
      head: z.string().min(1).max(200),
      base: S.branch,
      body: z.string().max(20000).optional(),
      draft: z.boolean().default(false),
    }),
    preview: (a) => `在 ${a.owner}/${a.repo} 创建 PR「${clip(a.title, 80)}」(${a.head} → ${a.base})`,
    run: async ({ owner, repo, ...body }, { gh }) => {
      const d: any = await gh.json("POST", `/repos/${owner}/${repo}/pulls`, { body });
      return j(pick(d, ["number", "html_url", "draft"]));
    },
  }),

  defineTool({
    name: "update_pull_request",
    kind: "write",
    title: "更新 PR",
    description: "修改 Pull Request 的标题、正文、状态或目标分支。",
    input: z.object({
      ...RO,
      number: S.num,
      title: z.string().min(1).max(256).optional(),
      body: z.string().max(20000).optional(),
      state: z.enum(["open", "closed"]).optional(),
      base: S.branch.optional(),
    }),
    preview: (a) => `更新 ${a.owner}/${a.repo} 的 PR #${a.number}`,
    run: async ({ owner, repo, number, ...patch }, { gh }) => {
      const d: any = await gh.json("PATCH", `/repos/${owner}/${repo}/pulls/${number}`, { body: patch });
      return j(pick(d, ["number", "state", "html_url"]));
    },
  }),

  defineTool({
    name: "merge_pull_request",
    kind: "write",
    title: "合并 PR",
    description: "合并 Pull Request。建议传入 expected_sha，防止合并了审查之后新增的提交。",
    danger: true,
    input: z.object({
      ...RO,
      number: S.num,
      merge_method: z.enum(["merge", "squash", "rebase"]).default("squash"),
      commit_title: z.string().max(256).optional(),
      commit_message: z.string().max(5000).optional(),
      expected_sha: S.sha.optional(),
    }),
    preview: (a) => `合并 ${a.owner}/${a.repo} 的 PR #${a.number} (方式 ${a.merge_method})`,
    run: async ({ owner, repo, number, merge_method, commit_title, commit_message, expected_sha }, { gh }) => {
      const d: any = await gh.json("PUT", `/repos/${owner}/${repo}/pulls/${number}/merge`, {
        body: { merge_method, commit_title, commit_message, sha: expected_sha },
      });
      return j(pick(d, ["merged", "sha", "message"]));
    },
  }),

  defineTool({
    name: "update_pull_request_branch",
    kind: "write",
    title: "更新 PR 分支",
    description: "把目标分支的最新提交合并进 PR 的分支。",
    input: z.object({ ...RO, number: S.num, expected_head_sha: S.sha.optional() }),
    preview: (a) => `更新 ${a.owner}/${a.repo} 的 PR #${a.number} 的分支`,
    run: async ({ owner, repo, number, expected_head_sha }, { gh }) => {
      const d: any = await gh.json("PUT", `/repos/${owner}/${repo}/pulls/${number}/update-branch`, {
        body: expected_head_sha ? { expected_head_sha } : {},
      });
      return j(pick(d, ["message"]));
    },
  }),

  defineTool({
    name: "request_copilot_review",
    kind: "write",
    title: "请求 Copilot 审查",
    description: "请求 GitHub Copilot 审查 Pull Request。需要账号已启用 Copilot 代码审查。",
    input: z.object({ ...RO, number: S.num }),
    preview: (a) => `请求 Copilot 审查 ${a.owner}/${a.repo} 的 PR #${a.number}`,
    run: async ({ owner, repo, number }, { gh }) => {
      const d: any = await gh.json("POST", `/repos/${owner}/${repo}/pulls/${number}/requested_reviewers`, {
        body: { reviewers: ["copilot-pull-request-reviewer[bot]"] },
      });
      return j(pick(d, ["number", "html_url"]));
    },
  }),

  defineTool({
    name: "create_pull_request_review",
    kind: "write",
    title: "提交 PR Review",
    description: "对 Pull Request 提交 Review：批准、请求修改或评论，可附带行内评论。",
    input: z.object({
      ...RO,
      number: S.num,
      event: z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]),
      body: z.string().max(20000).optional(),
      commit_id: S.sha.optional(),
      comments: z
        .array(
          z.object({
            path: z.string().min(1).max(500),
            line: z.number().int().positive(),
            side: z.enum(["LEFT", "RIGHT"]).default("RIGHT"),
            body: z.string().min(1).max(5000),
          })
        )
        .max(30)
        .optional(),
    }),
    preview: (a) =>
      `在 ${a.owner}/${a.repo} 的 PR #${a.number} 提交 Review (${a.event}，行内评论 ${a.comments?.length ?? 0} 条)`,
    run: async ({ owner, repo, number, ...body }, { gh }) => {
      const d: any = await gh.json("POST", `/repos/${owner}/${repo}/pulls/${number}/reviews`, { body });
      return j(pick(d, ["id", "state", "html_url"]));
    },
  }),

  defineTool({
    name: "reply_to_review_comment",
    kind: "write",
    title: "回复评审评论",
    description: "回复 PR 里的某条行内评审评论。comment_id 可从 get_pull_request_comments 获取。",
    input: z.object({
      ...RO,
      number: S.num,
      comment_id: z.number().int().positive(),
      body: z.string().min(1).max(20000),
    }),
    preview: (a) => `回复 ${a.owner}/${a.repo} 的 PR #${a.number} 中的评论 ${a.comment_id}`,
    run: async ({ owner, repo, number, comment_id, body }, { gh }) => {
      const d: any = await gh.json(
        "POST",
        `/repos/${owner}/${repo}/pulls/${number}/comments/${comment_id}/replies`,
        { body: { body } }
      );
      return j(pick(d, ["id", "html_url"]));
    },
  }),

  defineTool({
    name: "resolve_review_thread",
    kind: "write",
    title: "解决评审讨论",
    description: "把某个评审讨论线程标记为已解决。thread_id 可从 get_pull_request_comments 获取。",
    input: z.object({
      ...RO,
      thread_id: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/, "thread_id 不合法"),
    }),
    preview: (a) => `把 ${a.owner}/${a.repo} 的讨论线程 ${a.thread_id} 标记为已解决`,
    run: async ({ owner, repo, thread_id }, { gh }) => {
      const n: any = await gh.graphql(THREAD_REPO_Q, { id: thread_id });
      const full = String(n?.node?.pullRequest?.repository?.nameWithOwner ?? "").toLowerCase();
      if (full !== `${owner}/${repo}`.toLowerCase()) {
        throw new UserError("该讨论线程不属于指定仓库。");
      }
      const r: any = await gh.graphql(RESOLVE_M, { id: thread_id });
      return j(r?.resolveReviewThread?.thread ?? {});
    },
  }),
];
