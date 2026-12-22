# @liehong/dsh-wordpress-publisher

把 Markdown 文章发布到 WordPress，并自动完成**站内文章检索、内链添加、观赏鸡配图选择**的 DeepSeek Harness（DSH）插件。2.2.0 起支持多站点：通过配置把文章发送到多个 WordPress 站点、通用 REST 接口，或只读的静态站 Git 适配器骨架；四个工具统一用可选 `siteId` 选择站点，默认仍只发草稿。

当前版本：**2.2.0**。许可证：MIT。

> 自动配图优先使用配置的 WordPress 站点媒体库；启用外部配图时，会在需要时向 Wikimedia Commons 查询有明确许可的观赏鸡图片并上传到站点媒体库。插件不生成图片，也不抓取通用图片搜索结果。写稿前联网查资料由内置的 `wordpress-auto-publish` 技能通过宿主搜索工具完成。

## 功能

- **`wordpress_auto_publish_post`**：全自动发布或更新（自动内链和配图只对 WordPress 适配器实现，其他适配器发布文章并给出 warning）。
  - 搜索站点内已发布文章，按主题、品种、分类和标题内容给相关文章打分。
  - 在正文的安全位置插入自然锚文本；无法安全插入的文章进入文末「相关阅读」区块。
  - 从站点媒体库选择与文章品种/主题相关的观赏鸡图片；找不到同品种图片时，可从 Wikimedia Commons 获取许可图片并上传，默认设为特色图片，并保留来源和署名。
  - 支持 `dry_run` 预览：不创建/修改文章、不上传媒体；外部图片只给出候选，不会下载。
  - 新建文章默认保存为草稿，只有显式传 `status: publish` 才会公开。
- **`wordpress_search_content`**：只读搜索站内文章和媒体，同时返回分类 ID，方便选择分类或检查自动内链候选。
- **`wordpress_test_connection`**：只读检查站点地址、用户名和应用密码。
- **`wordpress_publish_post`**：保留的手动发布工具，不做自动搜索、不自动加内链、不自动配图。
- **`wordpress-auto-publish` 技能**：指导 AI 先联网检索，再写稿并调用自动发布工具，适合“写一篇关于……的文章并发布”的完整流程。
- **多站点**：`wordpress_test_connection` 返回可用站点；`sites.json` 或内联 `sites` 配置多个 WordPress/REST/静态站条目。凭据只写引用名，站点密码和令牌不进入配置文件。
- **幂等与错误分类**：创建操作默认使用 DSH 私有幂等账本；重复调用返回 `deduplicated: true`。错误统一为 `PublisherError`，带 `category`、`retryable`、`siteId` 和适配器信息。

## 自动处理流程

`wordpress_auto_publish_post` 的自动处理分四步：

1. **读取站点资料**
   - 读取最多 300 篇已发布文章（`searchMaxPosts` 可调），字段包括标题、链接、分类、特色图片 ID。
   - 读取最多 300 个图片媒体（`searchMaxMedia` 可调），并读取站点图标 ID，避免把站点 logo 当文章配图。
   - 只把**已发布**文章作为内链目标，不会链接草稿、私密文章或外部 URL。

2. **识别主题与品种**
   - 内置观赏鸡主题词组（雏鸡育雏、种蛋孵化、饲料喂养、疾病防治、品种图鉴、挑选鉴别、鸡舍环境、繁殖配对、行情成本、常见问答、日常管理）和常见品种别名（越南小竹鸡、元宝鸡、波兰鸡、丝羽乌骨鸡、矮脚鸡、长尾鸡、卷羽鸡、塞拉玛、科钦鸡、黄金五彩鸡、鱼鳞鸡、七彩山鸡等）。
   - 文章标题、小标题和正文分别参与判断；标题里的品种优先作为主品种。
   - 这些词表可通过 `topicGroups` 和 `breeds` 覆盖，适合其他观赏禽站点。

3. **内链**
   - 相关文章按共享主题、品种、分类和标题短语打分，并排除已经存在于正文中的链接。
   - 锚文本优先取文章里出现过的主题词或品种词。插入时跳过标题、已有链接、代码块、表格、图片说明和其他受保护标记。
   - 正文没有安全锚文本时，剩余文章进入文末 `相关阅读`；该区块带有 HTML 注释标记，重复运行时会先替换旧区块。
   - 默认最多新增 4 条内链（正文内链 + 相关阅读合计）。`maxInternalLinks` 和单次调用的 `max_internal_links` 都可调，范围 0–10。
   - 正文锚文本默认至少 2 个汉字/有效词元，较短更容易多插链；提高 `minAnchorLength` 可以让锚文本更长、更克制。

4. **配图**
   - 先在站点媒体库中匹配品种或相关文章图片：图片的 alt、标题、说明和来源文章标题都会参与判断。明确写有其他品种的图片会被排除；站点图标、视频和没有任何上下文来源的图片也不会被选中。
   - 站内没有合适图片，或者文章明确了品种、但站点只找到通用观赏鸡图片时，如果启用 `externalImages`，会到 Wikimedia Commons 搜索许可信息清楚的 CC BY、CC BY-SA、CC0 或公有领域图片。站点媒体库已有同品种图片时，不会发起外部请求。
   - 外部图片会先核对许可、作者、尺寸、文件类型和来源域名，再下载到临时内存；随后作为新媒体上传到 WordPress，写入来源、许可和作者说明，并在文章中添加带 HTML 注释标记的图片来源区块。许可为 NC、ND、GFDL 或无法识别的图片不会被采用，也不会修改或删除站点原有媒体。
   - 默认只设置特色图片（`setFeaturedImage: true`、`insertInlineImage: false`）。很多 WordPress 主题会在正文上方自动显示特色图；如果你的主题不显示，可开启 `insertInlineImage`。
   - 选中的站点图片 alt 为空且 `updateMediaAlt: true` 时，会用安全描述补齐；选中的图片不会替换原文件。`dry_run` 会给出外部图片候选和来源信息，但不会下载或上传。
   - 外部搜索或上传失败只记录 warning，不阻断文章保存；如果站点已有通用图，会保留该图。**不生成图片，也不抓取通用图片搜索结果。**

## 安装

要求：

- DSH 0.2.x（开发与验证环境为 `0.2.2-rc.5`）。
- DSH 自带的 Node 运行时（当前 DSH 0.2.2-rc.5 要求 Node.js 24.9 或更高；本版本在 Node 26 上验证）。
- WordPress 站点开启 REST API 且固定链接可用；WordPress 5.6 或更高版本支持应用密码。
- WordPress 账号至少有创建/编辑文章、上传/编辑媒体（自动配图需要）的权限。

从 npm 安装：

```bash
dsh plugin --profile web add @liehong/dsh-wordpress-publisher@2.2.0
```

也可以打开 **Plugins（插件）→ Add plugin（添加插件）**，输入 `@liehong/dsh-wordpress-publisher`。新发布的版本可能被 pnpm 的“新版本保护期”暂时跳过，立即安装时请带明确版本号。

本地开发目录安装：

```bash
dsh plugin --profile web add /绝对路径/dsh-wordpress-publisher
```

或在 **Plugins → Add plugin** 中选择包含 `package.json` 的本地目录。安装后确认插件行 `wordpress-publisher` 已启用，再新建或刷新一个会话。

> 本包本身不保存站点密码。安装后如果没有配置站点地址和用户名，插件仍会加载，但工具调用会提示先补全配置，而不是让整个 DSH 启动失败。

## 配置站点和凭据

站点地址、用户名和密码有三种来源，优先级从高到低：

1. 插件行 `config` 中的 `baseUrl`、`username`。
2. DSH 凭据存储中的引用 `WP_BASE_URL`、`WP_USERNAME`。
3. 启动 DSH 进程时的环境变量 `WP_BASE_URL`、`WP_USERNAME`。

应用密码按 `applicationPasswordEnv` 指定的名称读取，默认 `WP_APP_PASSWORD`。它可以从 DSH 凭据存储读取，也可以来自环境变量；不会写入插件配置。插件不会在输出、错误或日志里回显密码。

推荐的凭据文件示例（`$DSH_HOME/.credentials.yaml`，Linux 默认 `~/.dsh/.credentials.yaml`）：

```yaml
version: 1
refs:
  WP_BASE_URL: 'https://www.example.com'
  WP_USERNAME: 'wordpress-user'
  WP_APP_PASSWORD: 'xxxx xxxx xxxx xxxx xxxx xxxx'
```

如果已有 `refs:` 区块，把这三行加到同一区块中，不要重复写 `refs:`。不要把这个文件提交到版本库，也不要把密码粘贴到聊天里。

也可以直接设置环境变量（适合从终端启动 DSH 的场景）：

```bash
export WP_BASE_URL='https://www.example.com'
export WP_USERNAME='wordpress-user'
export WP_APP_PASSWORD='xxxx xxxx xxxx xxxx xxxx xxxx'
dsh web
```

也可以在插件配置中固定站点地址和用户名，把密码继续留在凭据存储里：

```yaml
- id: wordpress-publisher
  name: '@liehong/dsh-wordpress-publisher'
  config:
    baseUrl: 'https://www.example.com'
    username: 'wordpress-user'
    applicationPasswordEnv: 'WP_APP_PASSWORD'
    defaultStatus: 'draft'
    autoInternalLinks: true
    maxInternalLinks: 4
    autoImage: true
    insertInlineImage: false
    setFeaturedImage: true
    externalImages: true
```

在 WordPress 后台 **用户 → 个人资料 → 应用程序密码** 创建一个专用的应用密码。不要使用 WordPress 登录密码。应用密码可以单独撤销；更改 WordPress 账号或密码后，只需更新凭据存储中的 `WP_APP_PASSWORD`，不必重启 DSH。

## 多站点配置

所有工具都接受同一个可选的 `siteId`。省略时使用 `defaultSiteId`；`wordpress_test_connection` 会在 `availableSites` 中列出站点。旧安装不创建站点文件、不配置 `sites` 时仍走单站点模式，使用 `WP_BASE_URL` / `WP_USERNAME` / `WP_APP_PASSWORD` 引用，默认站点 ID 为 `default`，现有定时任务无需修改。

默认站点文件是 `$DSH_HOME/wordpress-publisher/sites.json`（Linux 通常是 `~/.dsh/wordpress-publisher/sites.json`），也可用 `config.sitesFile` 指定。文件只放站点地址、账号和凭据**引用名**；出现明文 `password`、`token`、`secret` 等键会直接被拒绝。示例：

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
      "paths": { "create": "/api/articles", "update": "/api/articles/{id}", "get": "/api/articles/{id}", "search": "/api/articles", "health": "/api/health" }
    }
  ]
}
```

- **WordPress**：完整支持多站点和自动内链/配图；每个站点可用不同的 `applicationPasswordEnv`。
- **通用 REST**：发送 JSON 文章；支持可配置路径、`Idempotency-Key` 请求头，以及 bearer/basic/header 凭据引用。自动内链/配图不适用于它。
- **静态站 Git**：当前只是只读骨架，验证仓库并生成计划路径，不写文件、不执行 git；`publish` 返回 `unsupported`。
- **浏览器兜底**：只保留接口（`src/adapters/browser-fallback.ts`），默认不启用，也不依赖 Playwright/Puppeteer/Chromium。

完整字段、REST 调用约定、幂等账本和错误分类见 [docs/MULTISITE.md](docs/MULTISITE.md) 与 [docs/sites.example.json](docs/sites.example.json)。

## 使用

在会话里直接描述任务即可。内置技能会自动引导完整流程。例如：

- “写一篇关于元宝鸡新手饲养的长尾词文章，保存为草稿并自动加内链和配图。”
- “把这篇 Markdown 文章发布为草稿，分类用「养殖问答」，自动选一张观赏鸡图片。”
- “先预览文章 366 自动加内链和配图的结果，不要保存。”
- “给文章 366 自动补充内链和特色图片。”
- “搜索站内关于越南小竹鸡的文章，并告诉我有哪些分类 ID 可用。”

### 工具参数速查

`wordpress_auto_publish_post`：

| 参数 | 说明 |
| --- | --- |
| `siteId` | 可选站点 ID；省略使用默认站点 |
| `title` | 新文章必填；更新时省略表示保留原标题 |
| `content` | 新文章必填；更新时省略表示继续使用现有正文 |
| `content_format` | `markdown`（默认）或 `html` |
| `post_id` | 要更新的已有文章 ID；省略则新建。WordPress 用数字 ID，REST 可用字符串 ID |
| `status` | 新文章默认 `draft`；更新时不传则保留原状态 |
| `slug` / `excerpt` | 可选别名和摘要 |
| `categories` / `tags` | 分类/标签 ID 或名称数组；WordPress 接受数字 ID，分类同时参与相关文章打分 |
| `featured_media` | 强制使用指定媒体 ID；`0` 表示移除特色图 |
| `auto_internal_links` | 本次是否自动加内链，默认跟随插件配置 |
| `max_internal_links` | 本次最多新增内链数，0–10 |
| `auto_image` | 本次是否自动配图（站点媒体库优先，必要时使用外部许可图片） |
| `external_image` | 本次是否允许在站点媒体库没有合适图片时获取外部许可观赏鸡图片；默认跟随插件配置 |
| `insert_inline_image` | 是否把选中的图插入正文，正文已有图片时跳过 |
| `set_featured_image` | 是否把选中的图设为特色图片 |
| `dry_run` | 只预览搜索结果、内链和图片选择，不创建/修改文章、不上传媒体；外部图片只预览，不下载 |

`dry_run` 返回的 `internalLinks` 会标明每条链接是 `inline`（有正文锚文本）还是进入相关阅读；`image.featuredSet`、`image.inlineInserted`、`image.altUpdated` 表示计划执行的动作。使用外部图片时，`image.external` 和渲染结果会给出作者、许可和来源页；真正执行后，文章 ID、状态、链接和后台编辑地址会出现在结果里。

`wordpress_search_content` 支持 `siteId`、`query`（留空则列出近期文章和媒体）和 `max_results`（1–20，默认 8）。返回的 `categories` 最多 30 个，包含 ID 和数量，方便给自动发布工具传 `categories`。

## 配置项

`cordis.patch.yml` 的 `config` 或 profile 配置项支持：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `baseUrl` | 无（回退到 `WP_BASE_URL`） | WordPress 站点根地址，支持子目录，不要带末尾 `/`；禁止内嵌用户名/密码、查询串或片段 |
| `username` | 无（回退到 `WP_USERNAME`） | WordPress 用户名 |
| `applicationPasswordEnv` | `WP_APP_PASSWORD` | 应用密码的凭据引用名 / 环境变量名 |
| `defaultStatus` | `draft` | 新文章默认状态：`draft`、`publish`、`pending`、`private` |
| `timeoutMs` | `15000` | 单次 REST 请求超时（毫秒） |
| `sites` | 无 | 内联多站点数组；存在时旧的顶层 `baseUrl`/`username` 不再生成站点 |
| `sitesFile` | `$DSH_HOME/wordpress-publisher/sites.json`（存在时读取） | 多站点 JSON 文件路径 |
| `defaultSiteId` | 单站点自动；多站点需配置 | 工具省略 `siteId` 时使用的站点 |
| `idempotency` | `true` | 创建幂等；`false` 可关闭；或 `{ enabled, file, maxRecords }`；默认账本 `$DSH_HOME/wordpress-publisher/idempotency.json` |
| `autoInternalLinks` | `true` | 自动内链默认开关 |
| `maxInternalLinks` | `4` | 自动工具默认最多新增的内链数（0–10） |
| `relatedLinks` | `true` | 没有安全锚文本时是否使用「相关阅读」区块 |
| `relatedSectionTitle` | `相关阅读` | 相关阅读标题 |
| `autoImage` | `true` | 自动配图默认开关 |
| `insertInlineImage` | `false` | 是否把配图插入正文（主题已显示特色图时通常不需要） |
| `setFeaturedImage` | `true` | 是否把选中图片设为特色图片 |
| `imageFallback` | `true` | 找不到同品种图片时是否允许使用通用观赏鸡图片（站点媒体库或外部来源） |
| `defaultImageAlt` | `观赏鸡图片` | 选中图片 alt 为空时使用的兜底描述 |
| `externalImages` | `true` | 站点媒体库没有合适图片时，是否从 Wikimedia Commons 获取并上传许可图片 |
| `externalImageMinWidth` | `800` | 外部图片最小宽度（像素，范围 400–4000） |
| `externalImageUserAgent` | 包标识 | 外部 API 请求的 User-Agent，单行、最多 256 字符；可附加联系方式 |
| `minAnchorLength` | `2` | 普通正文锚文本的最短字符数（2–30）；提高后内链更少、更长 |
| `searchMaxPosts` | `300` | 最多扫描的已发布文章数（1–2000） |
| `searchMaxMedia` | `300` | 最多扫描的图片媒体数（1–2000） |
| `updateMediaAlt` | `true` | 选中媒体的 alt 为空时，用安全描述补齐 |
| `topicGroups` | 内置观赏鸡主题词组 | 数组，每项 `{ id, label?, keywords, weight? }`；提供后替换默认词表 |
| `breeds` | 内置品种词表 | 数组，每项 `{ name, aliases, searchTerms? }`；`searchTerms` 用于外部图片搜索，提供后替换默认品种词表 |
| `excludePostIds` | `[]` | 永不作为内链目标的文章 ID |
| `excludeImageIds` | `[]` | 永不自动选中的媒体 ID |
| `registerSkill` | `true` | 是否注册内置的 `wordpress-auto-publish` 技能 |

## 外部图片来源与许可

- 外部配图来源固定为 **Wikimedia Commons**；不会抓取通用图片搜索结果，也不会生成图片。
- 搜索先按文章的主品种（或无主品种时唯一识别到的品种）的 `searchTerms` 查找；默认品种词表已附带常见英文检索词。自定义 `breeds` 时可以增加 `searchTerms`，例如 `["Serama chicken"]`。
- 只接受标注清楚的 **CC BY、CC BY-SA、CC0 或公有领域**许可。含 NC、ND 的许可、GFDL、许可缺失或无法识别的图片会被跳过。
- 只下载 Wikimedia 域名下的 HTTPS 图片，限制文件大小，并核对 Content-Type 与文件头（JPEG/PNG/WebP）。
- 下载后上传到媒体库，写入标题、alt、说明和来源；文章末尾会生成带注释标记的「图片来源」区块。重复运行会替换旧区块。
- 文本筛选会排除明显不符的图片，例如说明中写「not a …」、菜品/肉食图、斗鸡/血腥描述，以及与当前文章不符的蛋/雏鸡图等。匹配依据是 API 元数据，不是视觉识别，发布前仍建议人工复核。
- 搜索和许可筛选属于工程防护，不构成法律意见；是否需要额外署名、是否可用于商业场景，请按你的站点和所在地区最终确认。
- 可用 `externalImages: false`（插件配置）或 `external_image: false`（单次调用）关闭外部配图。`dry_run` 不会下载或上传外部图片。

## 内置技能

插件注册名为 `wordpress-auto-publish` 的技能。它的工作流是：

1. 根据用户给的主题，用宿主可用的 `web_search` 搜索 1–3 组关键词，必要时用 `web_fetch` 核对来源。
2. 写 Markdown 正文，不手动塞内链、不猜媒体 ID。
3. 调用 `wordpress_auto_publish_post`；未明确要求公开时使用草稿。
4. 汇报文章 ID、状态、链接、实际添加的内链、选中的图片和 warnings。

这一步让“自动搜索”覆盖写作前的主题资料检索；自动发布工具本身负责站内搜索、内链和配图。自动发布工具在需要时联网查询 Wikimedia Commons 的许可图片，但不做通用图片搜索，也不生成图片。

## 安全与边界

- 每个站点的地址、用户名/令牌和文章内容只发送到该站点配置的目标适配器。外部配图启用时，只向 Wikimedia Commons 发送由文章品种/主题派生的检索词；WordPress 应用密码和其他站点凭据不会发送给 Wikimedia 或其他站点。站点文件/内联配置拒绝明文密码和令牌，只接受 DSH credential store 的引用名。
- 应用密码只从凭据存储或环境变量读取；不会进入插件配置、工具结果或错误文本。
- WordPress 侧只通过 REST API 读写：读取用户、已发布文章、分类、媒体；创建/更新文章；上传外部图片；更新媒体 alt、标题、说明和来源。
- 不删除文章或媒体，也不替换现有媒体文件；外部配图会新增媒体附件。如果外部图片上传成功而随后文章保存失败，媒体库中可能留下该附件，插件不会自动删除它。
- 外部图片下载有域名白名单、协议、类型、文件头、大小限制；只接受明确的 CC BY、CC BY-SA、CC0 或公有领域许可，拒绝 NC、ND、GFDL 和未知许可。
- 外部图片来源信息写入媒体说明和文章末尾的来源区块。平台元数据可能不准确，匹配也只是文本启发式；站点管理员仍需最终核对署名和许可。
- 不读取或发布本地文件；文章正文由调用工具时传入。
- 自动选图依赖站点图片标题、alt、caption、描述、来源文章标题，以及 Wikimedia API 的标题、描述和许可元数据；不是图像识别，也不生成图片。
- 内链和配图都是由规则和站点词表决定的启发式结果，发布前建议用 `dry_run` 检查，尤其是新主题或新站点词表。
- 主题若已在正文顶部显示特色图，开启 `insertInlineImage` 会产生视觉上的重复；默认关闭该选项。
- 通用 REST 和静态 Git 站点不会自动搜索/配图；REST 站点会按配置拿到文章 JSON 和凭据引用。静态 Git 目前只读，不会生成或写入文件。
- 不随包提供 Playwright、Puppeteer 或 Chromium，浏览器兜底只有接口，避免在低内存服务器上常驻浏览器。

## 开发

```bash
npm install
npm run build
npm test
```

`npm test` 会先运行构建，再执行 `node --test`。测试覆盖：Markdown 转换、自动搜索排序、内链插入安全边界、相关阅读区块、站点图片选择与排除、外部图片检索/许可过滤/下载检查/上传与署名、配置解析、DSH 凭据读取、模拟 WordPress 的创建/更新/预览，以及多 WordPress 站点路由、站点文件、通用 REST、静态 Git 骨架、幂等重放、错误分类和无浏览器依赖检查。

主要文件：

- `src/plugin.ts`：DSH Host 插件入口与四个统一工具（`siteId`）。
- `src/config.ts`：配置校验与多站点解析。
- `src/sites.ts`：站点文件、适配器配置、凭据引用校验。
- `src/runtime.ts`：站点路由、适配器构造、幂等和统一错误上下文。
- `src/article.ts`：统一 Article 模型与 Markdown → HTML 规范化。
- `src/errors.ts`：错误分类。
- `src/idempotency.ts`：DSH 私有幂等账本。
- `src/adapters/wordpress.ts`：原 WordPress REST 客户端 + WordPress SiteAdapter。
- `src/adapters/rest.ts`：通用 REST 适配器。
- `src/adapters/static-git.ts`：静态站 Git 只读骨架。
- `src/adapters/browser-fallback.ts`：仅接口，不默认启用。
- `src/adapters/types.ts`：SiteAdapter 契约。
- `src/automation.ts`：主题/品种识别、相关文章排序、锚文本和内链注入、媒体选择等纯逻辑。
- `src/auto-publish.ts`：WordPress 自动发布编排。
- `src/external-images.ts`：Wikimedia Commons 图片检索、许可过滤、下载校验。
- `src/index.ts`：兼容导出（WordPress 客户端 + 新核心类型）。
- `src/skill.ts`：内置技能正文。
- `lib/markdown.js`：零依赖 Markdown → HTML 转换。
- `test/`：Node 测试。
- `docs/`：插件详情页和示意图。
- `marketplace/`：DSH 社区插件市场的收录条目草稿。

## 开源与发布

发布、部署和市场提交的详细步骤见 [docs/RELEASING.md](docs/RELEASING.md)。


本项目使用 MIT 许可证，源码和发布配置以仓库 [liecun/dsh-wordpress-publisher](https://github.com/liecun/dsh-wordpress-publisher) 为准。npm 包名：`@liehong/dsh-wordpress-publisher`。

DSH 社区插件市场（awesome-dsh-plugin / dshmarket）的收录条目见 `marketplace/liecun__dsh-wordpress-publisher.yml`。提交收录前需要公开 GitHub 仓库创建满 1 天、添加 `dsh-plugin` topic，并确保发布版本在 npm 上可安装。两件事都完成后再提交 PR；审核通过后市场页面会自动更新。

## English

See [README.en.md](README.en.md) for the English overview.
