# 多站点发布与适配器

从 **2.2.0** 开始，插件仍使用四个历史工具名，但每个工具都接受同一个可选的 `siteId` 参数，按站点选择适配器，不再为每个站点增加一套工具：

- `wordpress_publish_post`
- `wordpress_auto_publish_post`
- `wordpress_search_content`
- `wordpress_test_connection`

省略 `siteId` 时使用 `defaultSiteId`。`wordpress_test_connection` 会在结果的 `availableSites` 中返回已配置站点及默认站点标记；站点 ID 未知或未设置默认站点时，错误信息也会列出可用 ID。

## 多站点配置文件

默认读取 `$DSH_HOME/wordpress-publisher/sites.json`（Linux 上通常是 `~/.dsh/wordpress-publisher/sites.json`）。可以用插件配置项 `sitesFile` 指定其他路径，也可以用 `config.sites` 直接写内联数组。内联配置会覆盖文件中同 ID 的站点。

文件格式为 JSON：

```json
{
  "version": 1,
  "defaultSiteId": "main-site",
  "sites": [
    {
      "id": "main-site",
      "adapter": "wordpress",
      "baseUrlRef": "WP_BASE_URL",
      "usernameRef": "WP_USERNAME",
      "applicationPasswordEnv": "WP_APP_PASSWORD"
    },
    {
      "id": "cms",
      "adapter": "rest",
      "baseUrl": "https://cms.example.com",
      "auth": { "type": "bearer", "tokenEnv": "CMS_TOKEN" },
      "paths": {
        "create": "/api/articles",
        "update": "/api/articles/{id}",
        "get": "/api/articles/{id}",
        "search": "/api/articles",
        "health": "/api/health"
      },
      "defaultStatus": "draft"
    }
  ]
}
```

完整示例见 [sites.example.json](sites.example.json)。

### 凭据规则

站点文件只放路由和非敏感信息。密码、令牌必须写凭据引用名，运行时从 DSH credential store（找不到时再读进程环境变量）解析：

- WordPress：`baseUrl` / `baseUrlRef`、`username` / `usernameRef`、`applicationPasswordEnv`
- REST bearer：`auth.tokenEnv`
- REST basic：`auth.username` 或 `auth.usernameEnv`，以及 `auth.passwordEnv`
- REST header：`auth.headerName` 和 `auth.tokenEnv`（可选 `auth.prefix`）
- 静态站预留：`pushTokenEnv`

站点对象（包括嵌套的 `auth`）里出现 `password`、`applicationPassword`、`token`、`apiKey`、`secret`、`accessToken`、`refreshToken`、`authorization`、`cookie` 这类明文键会被直接拒绝；只接受 `...Env` / `...Ref` 形式的引用名。站点 base URL 也不能通过 `https://user:password@host` 或查询串夹带凭据，路径配置不能带查询串/片段。不要把 `sites.json` 或凭据文件提交到仓库。

### 保持 guanshangji 现有定时任务

不创建 `sites.json`、不配置 `sites` 时，插件继续使用旧的单站点模式：`config.baseUrl` / `config.username` 或 `WP_BASE_URL` / `WP_USERNAME` / `WP_APP_PASSWORD` 引用，默认站点 ID 为 `default`，工具默认仍只发草稿。现有定时任务不需要改提示词或工具调用。

以后要新增站点，又不想改变现有任务的默认目标，可以在 site 文件里把旧站点显式写为默认站点：

```json
{
  "version": 1,
  "defaultSiteId": "guanshangji",
  "sites": [
    {
      "id": "guanshangji",
      "adapter": "wordpress",
      "baseUrlRef": "WP_BASE_URL",
      "usernameRef": "WP_USERNAME",
      "applicationPasswordEnv": "WP_APP_PASSWORD"
    }
  ]
}
```

这样定时任务即使省略 `siteId` 也仍然发布到 `guanshangji`。一旦配置了 `sites` 或站点文件，旧的顶层 `baseUrl` / `username` 就不再自动生成站点，必须在上面的列表里保留默认站点。配置/站点文件由用户自己维护，插件不会改写它；本仓库不包含任何站点密码。

## 适配器范围

| 适配器 | 发布 | 搜索 | 自动内链/配图 | 说明 |
| --- | --- | --- | --- | --- |
| `wordpress` | 是 | 是 | 是 | 多 WordPress 站点均支持完整自动优化；应用密码按站点引用读取 |
| `rest` | 是 | 配置了搜索路径时 | 否 | 通用 JSON API；发布返回警告，不静默假装做过优化 |
| `static-git` | 否（骨架） | 否 | 否 | 只验证仓库并生成计划，不写文件、不执行 git |

### WordPress

字段：

- `baseUrl` 或 `baseUrlRef`（base URL 不能带用户信息、查询串或片段）
- `username` 或 `usernameRef`
- `applicationPasswordEnv`（省略时继承顶层 `applicationPasswordEnv`）
- `defaultStatus`（省略时继承顶层默认值，最终缺省为 `draft`）
- `timeoutMs`

站点地址、用户名、应用密码都按调用时的凭据引用解析；每个 WordPress 站点可以使用不同引用名。

### 通用 REST

字段：

- `baseUrl`（必填；必须是 http/https 的站点根地址，不能带用户信息、查询串或片段）
- `auth`（`none` / `bearer` / `basic` / `header`）
- `paths`（相对路径，不能是绝对 URL；默认 `create`、`update`、`get`、`search` 分别为 `/articles`、`/articles/{id}`、`/articles/{id}`、`/articles`；`health` 可选）
- `updateMethod`（`PUT`、`PATCH` 或 `POST`，默认 `PATCH`）
- `queryParam` / `limitParam`（默认 `q` / `limit`）
- `defaultStatus`、`timeoutMs`

调用约定：

- 创建：`POST {paths.create}`，JSON 包含 `title`、`content`（HTML）、`contentFormat: "html"`、`status`、可选 `excerpt`、`slug`、`categories`、`tags`、`featuredMedia`、`meta`，并带 `Idempotency-Key` 请求头。
- 更新：`PATCH {paths.update}`（`{id}` 会替换为真实 ID；没有占位符时自动追加 ID）。
- 读取：`GET {paths.get}`。
- 搜索：`GET {paths.search}`；响应可以是数组、`{ items: [...] }`，或 `{ posts, media, categories }`。
- 响应可以是文章对象本身，也可以包在 `data`、`article`、`post` 或 `item` 中。文章至少需要 `id`；可选 `status`、`title`、`link`、`url`、`editLink`。
- 站点库/外链图片搜索只对 WordPress 实现；REST 适配器不会上传媒体。

### 静态站 Git（骨架）

字段：

- `repositoryPath`（绝对路径，必填）
- `contentDir`（已发布内容目录，默认 `content`）
- `draftsDir`（草稿目录，默认 `drafts`）
- `fileExtension`（`md` 或 `mdx`，默认 `md`）
- `branch`
- `pushTokenEnv`（预留引用名）
- `defaultStatus`

当前阶段只做：

- 检查 `repositoryPath`、`.git` 是否存在；
- `test_connection` 返回 `writable: false` 并说明是骨架；
- 内部 `planStaticGitArticle()` 生成确定性目标路径和 front matter；
- 任何 `publish` / `update` / `get` 操作返回 `unsupported` 分类错误。

不会写文件、commit、push，也不调用 git 子进程。

## 默认草稿与幂等

- 新文章状态解析顺序：本次 `status` → 站点 `defaultStatus` → 顶层 `defaultStatus` → `draft`。只有调用方显式传 `status: "publish"` 才会公开；WordPress 自动工具仍默认只写草稿。
- 创建操作默认启用本地幂等账本，路径为 `$DSH_HOME/wordpress-publisher/idempotency.json`。通过 `config.idempotency` 可关闭或换路径：

```yaml
idempotency:
  enabled: true
  file: /path/to/idempotency.json
  maxRecords: 1000
```

  或 `idempotency: false`。

- 幂等键由站点目标配置、操作类型和完整请求身份计算：标题、slug、规范化后的正文、摘要、状态、分类/标签、特色图，以及自动发布开关/词表配置等。同一站点 ID 被改指向另一个 baseUrl 或适配器时不会复用旧回执。完全相同的重复调用返回已创建的文章，结果带 `deduplicated: true`，不会再写一次；同一进程内的并发重复调用共享进行中的结果。
- 更新已有文章按目标 ID 幂等，不走创建账本。
- 账本只保存站点、文章 ID、状态、标题、链接和自动发布结果摘要，不保存文章正文，也不保存任何凭据。
- WordPress 没有请求级幂等键，因此如果远端已经创建成功、但响应在写入账本前丢失，下一次仍可能重复创建；REST 适配器会同时发送 `Idempotency-Key`，服务端如果支持可进一步兜底。
- 账本的读改写用锁文件串行化，避免多个进程互相覆盖记录；但“检查账本 → 远端创建 → 写账本”本身不是跨进程原子事务。如果同时运行多个 DSH 进程并对同一文章发起同一创建请求，WordPress 仍可能收到重复创建。需要严格跨进程防重时，只保留一个发布进程，或使用支持 `Idempotency-Key` 的 REST 目标。
- 账本损坏时插件会拒绝在无法确认状态的情况下继续创建；按错误提示移动或删除文件即可重建。

## 错误分类

所有适配器错误统一为 `PublisherError`（WordPress 旧错误类继承它），包含 `category`、`retryable`、`httpStatus`、`code`、`siteId`、`adapter`。工具错误消息末尾会附加类似 `[auth, site=guanshangji, adapter=wordpress]` 的分类信息。

| category | 典型原因 | retryable |
| --- | --- | --- |
| `config` | 配置/站点文件缺失、凭据引用未设置、URL 不合法 | 否 |
| `auth` | 401 / 403 | 否 |
| `validation` | 参数错误、400 / 422 | 否 |
| `not_found` | 404、文章不存在 | 否 |
| `conflict` | 409、幂等键冲突 | 否 |
| `rate_limit` | 429 | 是 |
| `timeout` | 请求超时 | 是 |
| `network` | DNS、连接失败 | 是 |
| `server` | 5xx | 是 |
| `unsupported` | 适配器能力不支持、静态 Git 骨架 | 否 |
| `cancelled` | 调用方取消 | 否 |
| `invalid_response` | REST 响应不符合约定 | 否 |
| `internal` | 本地幂等账本损坏/写入失败 | 视情况 |

## 浏览器兜底

本阶段**不**提供浏览器自动化实现，也不依赖 Playwright、Puppeteer 或 Chromium；这台内存有限的服务器不会常驻浏览器进程。只保留接口：`src/adapters/browser-fallback.ts` 的 `BrowserFallbackDriver`，默认不加载、不注册为站点适配器。未来如果要实现，应作为独立、显式安装和启用的适配器，不能改变默认工具或 Article 模型。

## 验证

```bash
npm test
npm pack --dry-run
```

在 DSH 中重新加载插件后，先用只读连接检查：

```text
wordpress_test_connection()
wordpress_test_connection(siteId="guanshangji")
```

`availableSites` 应包含你的站点，默认站点正确，`writable` 正确；然后再用现有定时任务或手动 `dry_run` 核对默认目标。不要为了测试而改动生产定时任务本身。
