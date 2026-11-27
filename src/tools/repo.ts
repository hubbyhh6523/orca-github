import { z } from "zod";
import {
  S, UserError, clip, defineTool, enc, encPath, fromB64, j, pick, toB64, type ToolDef,
} from "../types";
import { hasSecret, isSensitivePath } from "../sanitize";

const cleanPath = (p: string): string => {
  const v = p.replace(/^\/+|\/+$/g, "");
  if (v.split("/").some((s) => s === ".." || s === "")) throw new UserError("路径不合法。");
  return v;
};

const guardWrite = (path: string, content: string): void => {
  if (isSensitivePath(path)) throw new UserError(`拒绝写入敏感文件类型: ${path}`);
  if (hasSecret(content)) throw new UserError(`内容疑似包含密钥或令牌，已拒绝写入: ${path}`);
};

const RO = { owner: S.owner, repo: S.repo };

export const repoTools: ToolDef[] = [
  defineTool({
    name: "get_repository",
    kind: "read",
    title: "仓库信息",
    description: "获取仓库基本信息。",
    input: z.object(RO),
    run: async ({ owner, repo }, { gh }) => {
      const d = await gh.json("GET", `/repos/${owner}/${repo}`);
      return j({
        ...pick(d, [
          "full_name", "description", "private", "visibility", "default_branch", "language",
          "topics", "archived", "fork", "stargazers_count", "forks_count", "open_issues_count",
          "pushed_at", "html_url",
        ]),
        license: d.license?.spdx_id ?? null,
      });
    },
  }),

  defineTool({
    name: "get_file_contents",
    kind: "read",
    title: "读取文件或目录",
    description: "读取文件内容或列出目录。敏感文件、二进制和超大文件只返回提示或元信息。",
    input: z.object({
      ...RO,
      path: z.string().max(500).default(""),
      ref: S.branch.optional(),
    }),
    run: async ({ owner, repo, path, ref }, { gh, maxBytes }) => {
      const p = cleanPath(path);
      const d: any = await gh.json("GET", `/repos/${owner}/${repo}/contents/${encPath(p)}`, {
        query: { ref },
      });
      if (Array.isArray(d)) {
        return j(d.slice(0, 200).map((f) => pick(f, ["name", "path", "type", "size"])));
      }
      const meta = pick(d, ["name", "path", "type", "size", "sha", "html_url"]);
      if (d.type !== "file") return j(meta);
      if (isSensitivePath(d.path)) return j(`文件 ${d.path} 属于敏感文件类型，已拦截内容。`);
      if (d.size > maxBytes) return j(`文件过大（${d.size} 字节，上限 ${maxBytes}），仅返回元信息: 
${j(meta)}`);
      if (!d.content || d.encoding !== "base64") return j(`无法内联读取内容，仅返回元信息: 
${j(meta)}`);
      const text = fromB64(d.content);
      if (text === null) return j(`二进制文件，不返回内容: 
${j(meta)}`);
      return j(`# ${d.path} (${d.size} 字节，sha ${d.sha}) \n${text}`);
    },
  }),

  defineTool({
    name: "list_commits",
    kind: "read",
    title: "提交列表",
    description: "列出提交，可按分支、路径、作者过滤。",
    input: z.object({
      ...RO,
      ref: S.branch.optional(),
      path: z.string().max(500).optional(),
      author: z.string().max(100).optional(),
      per_page: S.perPage,
      page: S.page,
    }),
    run: async ({ owner, repo, ref, path, author, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/commits`, {
        query: { sha: ref, path, author, per_page, page },
      });
      return j(
        d.map((c) => ({
          sha: String(c.sha).slice(0, 7),
          message: clip(String(c.commit?.message ?? "").split("\n")[0], 200),
          author: c.commit?.author?.name,
          date: c.commit?.author?.date,
        }))
      );
    },
  }),

  defineTool({
    name: "get_commit",
    kind: "read",
    title: "提交详情",
    description: "读取单个提交的信息和改动文件列表（不含 patch 内容）。",
    input: z.object({ ...RO, sha: S.sha }),
    run: async ({ owner, repo, sha }, { gh }) => {
      const d: any = await gh.json("GET", `/repos/${owner}/${repo}/commits/${sha}`);
      return j({
        sha: d.sha,
        message: clip(d.commit?.message, 2000),
        author: d.commit?.author?.name,
        date: d.commit?.author?.date,
        stats: d.stats,
        url: d.html_url,
        files: (d.files ?? [])
          .slice(0, 100)
          .map((f: any) => pick(f, ["filename", "status", "additions", "deletions"])),
      });
    },
  }),

  defineTool({
    name: "list_branches",
    kind: "read",
    title: "分支列表",
    description: "列出仓库分支。",
    input: z.object({ ...RO, per_page: S.perPage, page: S.page }),
    run: async ({ owner, repo, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/branches`, {
        query: { per_page, page },
      });
      return j(d.map((b) => ({ name: b.name, protected: b.protected })));
    },
  }),

  defineTool({
    name: "list_tags",
    kind: "read",
    title: "标签列表",
    description: "列出仓库标签。",
    input: z.object({ ...RO, per_page: S.perPage, page: S.page }),
    run: async ({ owner, repo, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/tags`, {
        query: { per_page, page },
      });
      return j(d.map((t) => ({ name: t.name, sha: String(t.commit?.sha ?? "").slice(0, 7) })));
    },
  }),

  defineTool({
    name: "list_releases",
    kind: "read",
    title: "Release 列表",
    description: "列出仓库 Release。",
    input: z.object({ ...RO, per_page: S.perPage, page: S.page }),
    run: async ({ owner, repo, per_page, page }, { gh }) => {
      const d: any[] = await gh.json("GET", `/repos/${owner}/${repo}/releases`, {
        query: { per_page, page },
      });
      return j(
        d.map((r) => ({
          tag: r.tag_name,
          name: r.name,
          draft: r.draft,
          prerelease: r.prerelease,
          published_at: r.published_at,
          body: clip(r.body, 800),
        }))
      );
    },
  }),

  defineTool({
    name: "create_or_update_file",
    kind: "write",
    title: "创建或更新文件",
    description: "在指定分支创建或更新单个文件。更新已有文件必须提供原文件 sha。",
    input: z.object({
      ...RO,
      path: z.string().min(1).max(500),
      content: z.string().max(200000),
      message: z.string().min(1).max(500),
      branch: S.branch,
      sha: S.sha.optional(),
    }),
    preview: (a) => `在 ${a.owner}/${a.repo} 的分支 ${a.branch} 写入 ${a.path} (${a.content.length} 字符)`,
    run: async ({ owner, repo, path, content, message, branch, sha }, { gh }) => {
      const p = cleanPath(path);
      guardWrite(p, content);
      const d: any = await gh.json("PUT", `/repos/${owner}/${repo}/contents/${encPath(p)}`, {
        body: { message, content: toB64(content), branch, ...(sha ? { sha } : {}) },
      });
      return j({ path: d.content?.path, commit: d.commit?.sha, url: d.commit?.html_url });
    },
  }),

  defineTool({
    name: "delete_file",
    kind: "write",
    title: "删除文件",
    description: "从指定分支删除文件，需要文件当前 sha。",
    danger: true,
    input: z.object({
      ...RO,
      path: z.string().min(1).max(500),
      message: z.string().min(1).max(500),
      branch: S.branch,
      sha: S.sha,
    }),
    preview: (a) => `从 ${a.owner}/${a.repo} 的分支 ${a.branch} 删除 ${a.path}`,
    run: async ({ owner, repo, path, message, branch, sha }, { gh }) => {
      const p = cleanPath(path);
      const d: any = await gh.json("DELETE", `/repos/${owner}/${repo}/contents/${encPath(p)}`, {
        body: { message, branch, sha },
      });
      return j({ deleted: p, commit: d.commit?.sha });
    },
  }),

  defineTool({
    name: "push_files",
    kind: "write",
    title: "批量提交文件",
    description: "把多个文件作为一次提交推送到已有分支 (最多 20 个文件)。",
    danger: true,
    input: z.object({
      ...RO,
      branch: S.branch,
      message: z.string().min(1).max(500),
      files: z
        .array(z.object({ path: z.string().min(1).max(300), content: z.string().max(200000) }))
        .min(1)
        .max(20),
    }),
    preview: (a) =>
      `向 ${a.owner}/${a.repo} 的分支 ${a.branch} 一次提交 ${a.files.length} 个文件: ${a.files
        .map((f) => f.path)
        .join("、")}`,
    run: async ({ owner, repo, branch, message, files }, { gh }) => {
      const tree = files.map((f) => {
        const p = cleanPath(f.path);
        guardWrite(p, f.content);
        return { path: p, mode: "100644", type: "blob", content: f.content };
      });
      const base = `/repos/${owner}/${repo}`;
      const ref: any = await gh.json("GET", `${base}/git/ref/heads/${encPath(branch)}`);
      const head: string = ref.object.sha;
      const headCommit: any = await gh.json("GET", `${base}/git/commits/${head}`);
      const newTree: any = await gh.json("POST", `${base}/git/trees`, {
        body: { base_tree: headCommit.tree.sha, tree },
      });
      const commit: any = await gh.json("POST", `${base}/git/commits`, {
        body: { message, tree: newTree.sha, parents: [head] },
      });
      await gh.json("PATCH", `${base}/git/refs/heads/${encPath(branch)}`, {
        body: { sha: commit.sha, force: false },
      });
      return j({ branch, commit: commit.sha, files: tree.map((t) => t.path) });
    },
  }),

  defineTool({
    name: "create_branch",
    kind: "write",
    title: "创建分支",
    description: "基于已有分支创建新分支。默认基于仓库默认分支。",
    input: z.object({ ...RO, branch: S.branch, from_branch: S.branch.optional() }),
    preview: (a) => `在 ${a.owner}/${a.repo} 创建分支 ${a.branch} (基于 ${a.from_branch ?? "默认分支"})`,
    run: async ({ owner, repo, branch, from_branch }, { gh }) => {
      const base = `/repos/${owner}/${repo}`;
      const from: string = from_branch ?? (await gh.json("GET", base)).default_branch;
      const ref: any = await gh.json("GET", `${base}/git/ref/heads/${encPath(from)}`);
      await gh.json("POST", `${base}/git/refs`, {
        body: { ref: `refs/heads/${branch}`, sha: ref.object.sha },
      });
      return j({ created: branch, from, sha: String(ref.object.sha).slice(0, 7) });
    },
  }),

  defineTool({
    name: "create_repository",
    kind: "write",
    title: "创建仓库",
    description: "在当前账号下创建仓库，默认私有。",
    input: z.object({
      name: S.repo,
      description: z.string().max(350).optional(),
      private: z.boolean().default(true),
      auto_init: z.boolean().default(false),
    }),
    preview: (a) => `创建${a.private ? "私有" : "公开"}仓库 ${a.name}`,
    run: async ({ name, description, private: isPrivate, auto_init }, { gh }) => {
      const d: any = await gh.json("POST", "/user/repos", {
        body: { name, description, private: isPrivate, auto_init },
      });
      return j(pick(d, ["full_name", "private", "html_url", "default_branch"]));
    },
  }),

  defineTool({
    name: "fork_repository",
    kind: "write",
    title: "Fork 仓库",
    description: "Fork 仓库到当前账号或指定组织，仅复制默认分支。",
    input: z.object({ ...RO, organization: S.org.optional() }),
    preview: (a) => `Fork ${a.owner}/${a.repo}${a.organization ? ` 到组织 ${a.organization}` : ""}`,
    run: async ({ owner, repo, organization }, { gh }) => {
      const d: any = await gh.json("POST", `/repos/${owner}/${repo}/forks`, {
        body: { ...(organization ? { organization } : {}), default_branch_only: true },
      });
      return j(pick(d, ["full_name", "private", "html_url"]));
    },
  }),
];

void enc;
