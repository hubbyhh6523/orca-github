# github-mcp

个人自用的 GitHub MCP 服务，部署在 Cloudflare Workers，使用 Streamable HTTP，端点为 `/mcp`。

## 1. 安全模型

- GitHub PAT 只存在 Worker Secret `GITHUB_TOKEN` 中，不写进代码、日志或返回内容。
- 访问 `/mcp` 需要 `Authorization: Bearer <MCP_AUTH_TOKEN>`，该值是另一个 Worker Secret，至少 32 字符。缺少任一 Secret 时服务返回 503。
- 默认 `WRITE_MODE=off`：所有写工具不会注册，模型看不到。
- 三层权限：PAT 权限、`TOOL_POLICY` 权限（allow/ask/off）、写操作 `confirm=true` 二次确认。
- 所有输出会打码常见密钥格式，并按 `MAX_OUTPUT_CHARS` 截断。敏感文件（`.env`、私钥等）、二进制和超大文件不返回内容。
- 默认关闭：`list_teams`、`list_collaborators`、`list_org_members`、`create_repository`、`fork_repository`。

## 2. 部署步骤

### 2.1 创建最小权限 PAT

GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token:

- Repository access 选 Only select repositories，只勾选你要让 AI 访问的仓库。
- Repository permissions（只读阶段）: Metadata: Read、Contents: Read、Issues: Read、Pull requests: Read。
- 需要 `get_pull_request_status` 时再加 Commit statuses: Read、Checks: Read。
- 需要 `list_secret_scanning_alerts` 时再加 Secret scanning alerts: Read。
- 设置较短的过期时间（例如 90 天），生成后立即复制，页面只显示一次。

### 2.2 安装与类型检查

```bash
cd github-mcp
node -v          # 需要 Node.js 20 或更高
npm install
npm ls agents @modelcontextprotocol/server  # 检查有无 peer 依赖警告
npm run typecheck
```

`npm run typecheck` 无报错再继续。如果提示找不到模块 `cloudflare:workers`，新建 `src/cloudflare-workers.d.ts`，内容如下，然后重新运行：

```ts
declare module "cloudflare:workers" {
  export const env: Record<string, string | undefined>;
}
```

### 2.3 本地调试

```bash
cp .dev.vars.example .dev.vars
export MCP_TOKEN=$(openssl rand -hex 32)
# 用编辑器打开 .dev.vars:
#   GITHUB_TOKEN=
#   MCP_AUTH_TOKEN=
npm run dev
```

另开一个终端验证：

```bash
curl -i http://localhost:8787/healthz          # 期望 200 ok
curl -i -X POST http://localhost:8787/mcp      # 期望 401
curl -s -X POST http://localhost:8787/mcp \
  -H "Authorization: Bearer $MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | grep -o '"name":"[a-z_]*"' | sort -u | wc -l
```

当前配置（`WRITE_MODE=ask`、`TOOL_POLICY={}`）下，最后一串应输出 46：28 个只读工具加 18 个写工具，全部启用。如果 curl 返回协议错误，改用 MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
# Transport 选 Streamable HTTP，URL 填 http://localhost:8787/mcp
# 在 Authentication / Headers 里添加 Authorization: Bearer
```

在 Inspector 里调用 `get_repository` 查一个你授权过的仓库，确认能返回数据。

### 2.4 部署到 Cloudflare

```bash
npx wrangler login
npx wrangler whoami
npm run deploy
```

部署输出里会有形如 `https://github-mcp.<你的子域>.workers.dev` 的地址。此时还没有 Secrets，访问 `/mcp` 会得到 503，这是预期行为。

### 2.5 写入 Secrets

```bash
# GitHub PAT：按提示粘贴，不会进入 shell 历史
npx wrangler secret put GITHUB_TOKEN

# MCP 访问令牌：生成后同时写入 Worker 和本地环境变量
export MCP_TOKEN=$(openssl rand -hex 32)
printf "%s" "$MCP_TOKEN" | npx wrangler secret put MCP_AUTH_TOKEN
echo "export GITHUB_MCP_TOKEN=$MCP_TOKEN" >> ~/.zshrc
unset MCP_TOKEN
```

如果你用 bash，把 `~/.zshrc` 换成 `~/.bashrc`。写入 Secret 后会自动生成新版本并生效。

### 2.6 线上验证

```bash
export URL=https://github-mcp.<你的子域>.workers.dev
source ~/.zshrc

curl -i $URL/healthz                        # 期望 200
curl -i -X POST $URL/mcp                    # 期望 401
curl -s -X POST $URL/mcp \
  -H "Authorization: Bearer $GITHUB_MCP_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | grep -o '"name":"[a-z_]*"' | sort -u | wc -l    # 期望 46
```

### 2.7 部署到 blitz（Node 容器）

同一份代码还有一个 Node 入口 `src/node-server.ts`：普通 `node:http` 服务器，不依赖 Workers 运行时，与 Worker 入口行为一致（`/healthz`、`/mcp` 鉴权、未配置时 503）。用于 Cloudflare 不可达的环境（例如 workers.dev 的 DNS 被污染）。

```bash
npm run build:node   # esbuild 打包成单个文件 dist/node-server.mjs
npm run start:node   # node dist/node-server.mjs，监听 0.0.0.0:$PORT（默认 8080）
```

仓库里已有 `Dockerfile`（多阶段构建：构建阶段打包，运行阶段只有 Node + 单文件镜像）。在 blitz 新建应用时选该仓库的 main 分支、Dockerfile 构建，端口填 `8080`，并在面板里设置以下环境变量（密钥只填在面板里，绝不写进代码或仓库）：

| 变量 | 说明 |
| --- | --- |
| `PORT` | 监听端口，默认 `8080` |
| `GITHUB_TOKEN` | GitHub PAT（与 Worker 的 Secret 同值） |
| `MCP_AUTH_TOKEN` | MCP 访问令牌，至少 32 字符（与 Worker 的 Secret 同值） |
| `WRITE_MODE` | `ask`（写操作二次确认） |
| `TOOL_POLICY` | `{}`（全部 46 个工具都启用） |
| `ALLOWED_REPOS` | 为空表示不额外限制 |
| `MAX_OUTPUT_CHARS` | `20000` |
| `MAX_FILE_BYTES` | `100000` |

验证（把 `<blitz域名>` 换成应用实际域名）：

```bash
curl -i https://<blitz域名>/healthz          # 期望 200 ok
curl -i -X POST https://<blitz域名>/mcp      # 期望 401
# 带令牌调 tools/list，期望 46
```

Magpie 里接 blitz 部署时，url 填 `https://<blitz域名>/mcp`，headers 与接 Worker 时相同。

## 3. 接入 Magpie

要求 Magpie v0.1.1112 或更高，该版本起远程 MCP 的 headers 支持 `${NAME}` 占位符。

在 Magpie 的 Library → MCP servers 里添加远程 server（推荐用界面添加）：

- transport: http
- url: `https://github-mcp.<你的子域>.workers.dev/mcp`
- headers: `Authorization` = `Bearer ${GITHUB_MCP_TOKEN}`

对应 `~/.config/magpie/library.json` 里的条目：

```json
{
  "name": "github-personal",
  "transport": "http",
  "url": "https://github-mcp.<你的子域>.workers.dev/mcp",
  "headers": {"Authorization": "Bearer ${GITHUB_MCP_TOKEN}" },
  "agents": ["claude", "codex", "opencode"]
}
```

如果手动编辑文件，请照抄文件里已有条目的外层结构，我没有 library.json 的完整格式规范。

注意事项：

- 环境变量必须在启动 agent 的那个环境里设好。在 `~/.zshrc` 里 export 后，重新打开终端再启动 agent。
- 如果 Magpie 从程序坞打开，读不到该变量，库里的连通检查会提示变量未设置，这不影响 agent 使用。
- 读不到环境变量的 agent（例如 Claude Desktop、Cline、Kimi 等）不会收到这个 server。
- 不要把 token 直接写成明文值，否则 Magpie 会把明文写进每个 agent 的配置文件。

接入后，让 agent 调用 `get_repository` 或 `list_issues` 验证。

## 4. 开启写操作（可选）

1. 在 GitHub 上把 PAT 对应权限改为 Read and write，例如 Contents、Issues、Pull requests。
2. 把 `wrangler.toml` 里的 `WRITE_MODE` 改为 `"ask"`，然后 `npm run deploy`。
3. 写工具第一次调用只会返回预览，不会执行。确认内容无误后，带 `confirm=true` 再调用一次才会真正执行。
4. 想关掉某个工具，在 `TOOL_POLICY` 里加上 `"工具名":"off"`，例如 `"delete_file":"off"`。
5. 开启 ask 后工具数量为 41：25 个只读加 16 个写，`create_repository` 和 `fork_repository` 仍被关闭。当前线上部署把 `TOOL_POLICY` 清空为 `{}`，46 个工具全部启用（28 个读 + 18 个写）。

## 5. 轮换与撤消

```bash
# 轮换 MCP 访问令牌
export MCP_TOKEN=$(openssl rand -hex 32)
printf "%s" "$MCP_TOKEN" | npx wrangler secret put MCP_AUTH_TOKEN
# 然后更新 ~/.zshrc 里的 GITHUB_MCP_TOKEN，并重新打开终端

# 轮换 GitHub PAT：先在 GitHub 生成新的，再写入，最后撤销旧的
npx wrangler secret put GITHUB_TOKEN

# 彻底下线
npx wrangler delete
```

怀疑泄露时，先在 GitHub 上 Revoke PAT，再轮换 `MCP_AUTH_TOKEN`。

## 6. 常见问题

- 返回 401：Authorization 头不对，或本机 `GITHUB_MCP_TOKEN` 与 Worker 里的 `MCP_AUTH_TOKEN` 不一致。
- 返回 503：`GITHUB_TOKEN` 或 `MCP_AUTH_TOKEN` 未设置，或后者短于 32 字符。
- 看不到写工具：`WRITE_MODE` 是 `off`，或 `TOOL_POLICY` 里把它关了。
- 提示仓库不在允许列表：检查 `ALLOWED_REPOS`，格式是 `owner/repo` 或 `owner/*`。
- GitHub API 返回 404：仓库不存在，或 PAT 没有该仓库。
- 输出被截断：调大 `MAX_OUTPUT_CHARS`，上限 100000。
