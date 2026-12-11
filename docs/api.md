# 本机接口约定（给外部工具）

Zotero 插件、脚本等外部工具接入 EasyRead 时，只依赖本页列出的接口。这些接口保持兼容；不兼容的改动会把 API 版本加 1，并提前写进 CHANGELOG。本页没列的 `/api/*` 都是界面内部用的，随时可能改。

阅读器内部的引用导入沿用原有 PDF 导入与关联操作。有链接时使用 `ref`；只有引文时可用 `citation_text` 查找标题相符的论文。两种方式都用 `ref_id` 和 `fingerprint` 绑定原条目。引用导入默认仅入库；JSON 请求传 `translate: true` 或 PDF 上传传查询参数 `translate=1` 时，按当前翻译设置调度任务。

当前 API 版本：**1**（EasyRead 1.3.1 起）。

## 找到服务

EasyRead 运行时把地址写在数据目录的 `.server.json`（默认 `~/EasyRead/.server.json`，设置了 `EASYREAD_HOME` 时在那个目录下）：

```json
{ "url": "http://127.0.0.1:52341", "pid": 12345, "started": "2026-10-03T12:00:00Z" }
```

端口每次启动可能不同，不要写死。服务只监听 `127.0.0.1`。读到地址后先请求 `/api/version` 确认服务还活着、版本是否支持。

## 论文怎么标识

- **论文 id** = 原 PDF 完整 SHA-256 的前 12 位（小写十六进制）。同一个 PDF 重复导入得到同一个 id，不会建第二篇。
- **段落 id** 是 `paper.json` 里块的 `id`（如 `p3-2`、`eq4`、`fig2`），定下后不变，见 [data-format.md](data-format.md)。

## 接口

文献库的内部重试入口是 `POST /api/p/{id}/translate`。`{"failed":true}` 重试上次失败的部分，其中 `job.boundary_failed` 对应的页只补跨页句。`{"boundaries":true}` 继续处理已保存正文的待核对页界，也可用于任务取消后的续跑。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/version` | `{"api": 1, "version": "1.3.1"}`；`api` 是本页约定的版本，`version` 是应用版本 |
| GET | `/api/library` | 文献库列表 `items`（每篇的 `id`、标题、作者、DOI、进度、笔记数、`source_lang`、任务状态等）、导入后默认动作 `import_after`（`none` / `translate` / `read`）和写操作要用的 `token` |
| GET | `/api/p/<id>/answer-templates` | 返回三种内置回答方式的实际提示词，标准回答中的语言按当前论文解析 |
| POST | `/api/chat/templates` | 传 `action`（默认 `create`，也可 `update`、`delete`）与自建模板 `id`；新建、编辑另传 `name` 和 `prompt`。编辑、删除可附上操作前的模板 `previous` 来检查并发更改。返回更新后的 `answer_prompts` |
| POST | `/api/p/<id>/chat` | 阅读器流式问答。`answer_style` 可指定内置模式或自定义模板 ID。省略时继承当前对话，新对话取 `config.answer_prompts.default`。可选 `library_scope` 为 `{}`（全库）、`{"category":"…"}` 或 `{"papers":[…]}`。检索后返回 `sources`、`missing`（云端模型跳过仅本地论文时另带 `local_skipped`；范围内有还没翻译或整理原文、查不到内容的论文时另带 `no_text`：`{"n": 篇数, "names": 前 20 个标题}`）事件，并保存到该条回答。省略或传 null 使用当前论文 |
| POST | `/api/library/ask` | 传 `query`；自动检索可附 `category`，手动选文献则传 `papers` ID 数组。返回回答、来源、用量和未提供正文的所选论文 |
| POST | `/api/p/{id}/suggest-categories` | 用默认问答模型生成分类候选；若已有待审建议，返回该建议 |
| POST | `/api/p/{id}/review-categories` | 传建议 `id` 和确认的 `categories` 数组，空数组表示跳过 |
| POST | `/api/import?name=<文件名>&translate=0\|1` | 请求体是 PDF 原始字节，请求头带 `X-Token`。返回 `{"id", "new", "queued"}`；已有同一 PDF 时 `new` 为 false。PDF 导入选翻译时在后台抽取文字层后检查语言，若原文已是目标语言则跳过翻译并写入 `job.skipped: "same_language"` 与 `meta.source_lang` |
| GET | `/api/p/{id}/part/paper` | `{"data": paper.json, "version": …}`：标题、段落原文和译文 |
| GET | `/api/p/{id}/part/reader` | `{"data": reader.json, "version": …}`：划线、批注、整篇心得 |
| GET | `/api/p/{id}/part/discussion` | `{"data": discussion.json, "version": …}`：保存到页边的 AI 回答 |
| GET | `/read/{id}` | 阅读页，可加 `#段落id` 定位 |
| GET | `/open?sha256=<完整 SHA-256>&block=<段落 id>` | 按指纹打开论文；也可用 `id=<论文 id>`。找到就跳到阅读页，找不到回文献库 |

`/api/p/{id}/state` 是阅读页自己用的：会把论文标记成"打开过"、触发补图，外部工具读数据请用上面的 `part/*`。

写操作（POST）都要带 `X-Token` 请求头，值从 `/api/library` 取；token 每次启动都会变。

按相似论文归类使用内部接口 `POST /api/library/similar`。传主论文 ID `focus` 和选填备注 `note`，立即返回后台任务 `id`。默认问答模型分批比较 AI 目录中其他论文的标题和摘要。有备注时按备注筛选。通过 `GET /api/library/similar` 取回任务状态与推荐的论文 ID。失败时可向启动接口追加 `retry`（原任务 ID）从进度断点继续。搜索结果可带 `suggested_folder`。旧结果可用 `POST /api/library/similar/recommend` 传任务 `id` 和已有分类 `folders` 请求推荐名称。确认时向 `POST /api/library/similar/file` 传任务 `id`、文件夹名称 `folder` 及勾选的推荐论文 ID 列表 `papers`，主论文自动计入，同一请求可以安全重试。向 `POST /api/library/similar/delete` 传 `id` 可删除该查找记录，并取消尚未完成的查找。

研墨的“仅本地模型”用 `GET /api/yanmo/local-only` 读取标记：`categories`（标了的分类）、`papers`（单篇标了的论文 ID）、`model` 和 `model_id`（仅本地论文改用的本地模型，没有时为空）。改标记用 `POST /api/yanmo/local-only`，传 `{"paper": ID, "on": true|false}`、`{"category": 分类名, "on": true|false}` 或分类改名后的 `{"rename": [旧名, 新名]}`，返回同样的内容。标了的论文发给模型时只走本地模型；`/api/library/ask` 用云端模型时跳过这些论文，返回里的 `local_skipped` 是跳过的篇数。

研墨科研看板的“跨论文比较”用 `GET /api/yanmo/compare/papers` 取能选的论文：`{"papers": [{id, title, title_alt, year, authors, venue, tags, deep: 有深度剖析, local: 仅本地, ok, why: 不能选的原因}…]}`；`GET /api/yanmo/compare` 取列表 `{"comparisons": [...]}`（不带资料卡和报告，带论文篇数 `count`），`?id=` 取一份（每篇另带 `in_library`，论文已删时为空）。开始用 `POST /api/yanmo/compare`，传 `{"papers": [2–5 个论文 ID], "dims": [1–12 个维度], "focus"?, "model"?: 卡片 ID, "reuse_deep"?: 默认 true}`，马上返回 `running` 的那份，后台每篇摘一张资料卡（已有深度剖析且 `reuse_deep` 时直接用剖析报告），再写报告；出错、取消的那份用 `{"resume": ID, "model"?}` 接着做，已有资料卡的不重摘。同一时间只能有一份在做。选的论文里有仅本地的，整个比较换成本地模型（没有本地模型就报错）；关掉“AI 可读”的论文不能选。取消用 `POST /api/yanmo/compare/cancel`，传 `{"id"}`；改名、删除用 `POST /api/yanmo/compare/edit`，传 `{"id", "action": "rename", "title"}` 或 `{"id", "action": "delete"}`。

研墨的“问文献库”（文献库层级的跨论文对话，存在文献库 `.yanmo/ask/chat.json`）：`GET /api/yanmo/ask` 取对话列表 `{"threads": [{id, title, updated, scope, n}]}`（最近的在前，`scope` 取最后一条用户消息的 `library_scope`，`n` 是问答轮数）；`GET /api/yanmo/ask?id=<tid>` 取该对话完整内容（含 `messages`、`scope`），不存在返回 404。流式问答用 `POST /api/yanmo/ask/chat`，请求体与阅读页 `/api/p/<id>/chat` 一致（`text`、`thread`、`model`、`answer_style`、`chat_options`），但 `library_scope` 必填（`{}`、`{"category": "…"}` 或非空 `{"papers": […]}`，缺失或论文列表为空报 400）；忽略单篇字段 `anchor`、`quote`、`note`、`refs`、`images`、`documents`。流式按 NDJSON 返回 `{"model", "thread", …}` → `{"sources", "missing", "local_skipped"?, "no_text"?}` → `{"t": 片段}`… → `{"done": true, "id", "usage"}`（出错 `{"error"}`），`local_skipped`、`no_text` 一并存进回答消息。改名、删除用 `POST /api/yanmo/ask/edit`，传 `{"thread", "action": "rename", "title"}`（返回更新后的完整对话）或 `{"thread", "action": "delete"}`（返回 `{"deleted": tid}`）。

研墨的“导出到 Obsidian”：`GET /api/yanmo/obsidian` 取设置和 Vault 状态 `{vault, folders: {notes, deep, map, compare}, filename, properties, ready, problem, obsidian_dir: Vault 里有没有 .obsidian 文件夹, defaults: 各文件夹的默认值, placeholders: 文件名规则能用的占位}`；`POST /api/yanmo/obsidian` 保存 `{vault, folders, filename, properties}`（Vault 要是完整路径、已存在、不在文献库里；文件夹是 Vault 里的相对位置，不能有 `..` 或以点开头的名字；属性一行一个“名称: 值”，不能用 `yanmo_id`、`yanmo_type`），返回同 GET；`POST /api/yanmo/obsidian/check` 传 `{vault}` 只查这个位置能不能用，返回 `{ready, problem, obsidian_dir}`。导出用 `POST /api/yanmo/obsidian/export`，传 `{papers: [论文 ID，最多 200 篇], kinds?: ["deep", "map"]（默认都要；论文笔记总会导出）, comparisons: [比较 ID], dry?: true 只看会怎样、不写}`，返回 `{vault, items: [{id: "paper/<ID>/notes|deep|map" 或 "compare/<ID>", kind, title, path: Vault 里的相对路径, action: create|update|same|conflict}], skipped: [{title, reason}]}`；没做过的深度剖析、AI 导图不导出，没做完的比较放进 `skipped`；AI 导图的大纲已经原样放进论文笔记（阅读页“放进论文笔记”）时，不再单独导出一份，也放进 `skipped`。`conflict` 是笔记里研墨的标记被删了，不改。`POST /api/yanmo/obsidian/open` 传 `{path: 导出结果里的 path}`，后端用 `obsidian://open?path=…` 让系统交给 Obsidian 打开（桌面版窗口只放行 http 链接）。

研墨的 MinerU PDF 解析：`GET /api/yanmo/mineru` 取设置、本机服务状态与安装状态 `{"settings": {"enabled", "tier": "standard"|"advanced"|"basic", "autostart", "services": [{"url", "local", "key": 打码值, "has_key"}]}, "local": {"installed": mineru-kit 路径或 null, "running", "ours": 是否由研墨启动, "port", "url"}, "install": {"supported", "state": "idle"|"running"|"done"|"failed"|"cancelled", "steps": ["uv", "mineru", "models"], "step": 当前步骤或 null, "index", "line", "error", "has_uv", "incomplete", "log"}}`；`POST /api/yanmo/mineru` 局部更新设置（`services[].key` 回传 `••••` 打码值时保留原值），返回同 GET。轮询本机一键安装进度用 `GET /api/yanmo/mineru/install`，返回 `{"install", "local"}`；开始与取消本机一键安装用 `POST /api/yanmo/mineru/local/install` 和 `POST /api/yanmo/mineru/local/install/cancel`，返回同上（平台不支持、已装好或磁盘空间不足 8 GB 时返回 400 和原因）。测试单个服务用 `POST /api/yanmo/mineru/test`，传 `{"service": {"url", "local", "key"}}`（打码值自动取已存密钥），返回 `{"ok", "flavor": "v1"|"legacy"|null, "version": 版本或 null, "tiers": 支持的档位列表或 null, "error": 失败原因或 null}`。启停本机 `mineru-kit api-server` 用 `POST /api/yanmo/mineru/local/start` 和 `POST /api/yanmo/mineru/local/stop`，返回 `local` 状态对象；启动失败返回 400 和原因，停止只作用于研墨自己启动的服务。扫描件轻提示用 `GET /api/yanmo/mineru/scan?id=<论文 id>`，返回 `{"hint": bool, "ready": bool}`（论文不存在返回 404；`hint` 仅在 PDF 有原文件、文字层不足且未翻译、无用户内容、无排队/运行/等确认任务时为真，`ready` 要求 MinerU 已开启且至少有一个适用于该论文的服务，仅本地论文只计勾选 `local` 的服务）；文献库列表 `/api/library` 的条目另附 `scan_hint` 布尔字段。用 MinerU 整理扫描件原文调 `POST /api/yanmo/mineru/scan`，传 `{"id": 论文 id}`，服务端复查 `hint` 和 `ready`（任一为假报 400 并写明原因），通过后对全部页排一个 `read: true` 的整理原文任务，返回 `{"ok": true}`。

研墨的网页文章：`GET /api/yanmo/web/settings` 取 `{fxtwitter: false, x_replies: false}`，`POST /api/yanmo/web/settings` 存（可以只传其中一项；只有 `true` 算打开，默认都关；存在应用配置旁边的 `yanmo-web.json`）。打开后 `POST /api/import-url` 导入 `x.com`、`twitter.com` 的帖子链接（`/<用户>/status/<编号>`）时向 `https://api.fxtwitter.com/2/thread/<编号>` 要帖子和作者接着发的整串，拼成一篇（帖子有社区注释的一起收）；`x_replies` 也开着时，再向 `https://api.fxtwitter.com/2/conversation/<编号>?ranking_mode=likes` 要一次评论（只取第一页，不翻页），作者在评论区的回复连同被回复的那条、别人直接评论帖子的按点赞取前 20 条，拼在正文后面；评论没取到不影响帖子本身导入，文章里写一句原因。`fxtwitter` 关着时报错，提示另外两条路（遇到验证页或登录墙时，400 响应另带 `code: "web_verify"` 或 `"web_login"`）。粘贴导入用 `POST /api/yanmo/web/paste`，传 `{html?: 剪贴板里的网页格式, text: 纯文字（没有 html 时按 Markdown 读）, url?: 原文链接, title?}`，桌面版登录后导入用 `POST /api/yanmo/web/page`，传 `{url, html: 渲染好的整页, x_replies?: 评论数组或失败说明}`；X 单条帖子（`/status/<数字>`）导入时自动去掉账号外壳、回复框和虚拟列表占位，`x_replies` 为数组时按顺序在主帖后插评论区（逐条校验，最多收 40 条，每条含 `id`、`text`、`author: {name, screen_name}`、`likes`、`created_timestamp` 及可选 `media.photos`），为字符串时写入未取到评论的原因（最多 300 字），省略时不加评论区；两个都还可以带导入后做什么 `{translate, read, model, target, translation_extra}`，返回和 `/api/import-url` 一样 `{id, new, queued}`。网页导入且选了翻译时，若检测出原文已经是目标语言（如中文文章译成中文，简繁算同语言），会直接跳过翻译：不排翻译队列（`queued: false`），在 `paper.json` 的 `meta.source_lang` 记下原文语言，返回另带 `"skipped": "same_language"` 和 `"source_lang"`（`"zh"` / `"en"` / `"ja"` / `"ko"`）；用户之后手动点翻译不受影响。填了原文链接的和从这个链接导入算同一篇；没填的按内容算。内容最多 8 MB。科研看板的候选清单 `POST /api/yanmo/candidates` 多了 `{action: "add-url", url}`：后端只读这一页的标题、站点、作者、日期和简介（X 链接不读），加成 `kind: "web"` 的一条，返回新清单。

研墨的顶栏“任务”按钮用 `GET /api/yanmo/tasks` 取后台任务：`{"tasks": [{kind, id, title, paper, state, stage, error, started, finished, model, done, total, url, cancel}…], "running": 在跑的个数}`，`kind` 是 `translate`、`read`、`figures`（整篇翻译、整理原文、译图）、`path`（阅读路径）、`compare`（跨论文比较，另带 `done`、`total` 调用次数和论文篇数 `count`）、`analysis`（深度剖析）、`mindmap`（AI 导图）或 `marks`（智能划线，另带 `done`、`total` 段数和提出的条数 `count`），在跑的在前，后面是 24 小时内结束的。停一个任务用 `POST /api/yanmo/tasks/cancel`，传 `{"kind", "id"}`。

阅读页“AI 剖析”面板用 `GET /api/p/{id}/yanmo-analysis` 取上一份深度剖析（`deep`）和 AI 导图（`map`）、各自最近一次运行（`deep_run`、`map_run`）、能选的模型（`models`，仅本地的论文只列本地模型）和各自默认选哪张（`defaults: {deep, map}`，`default` 同 `defaults.deep`）。`POST /api/p/{id}/yanmo-analysis/start` 传 `{"kind": "deep"|"map", "focus": 关注点（只有深度剖析用）, "model": 卡片 id}`（都可不填，`kind` 默认 `deep`，模型不填用设置里给“深度剖析”或“AI 导图”选的），马上返回，后台去做；`/cancel`、`/delete` 传 `{"kind"}`，分别取消、删掉那一种（在跑时不能删）。

阅读页“AI 剖析”的智能划线用 `GET /api/p/{id}/yanmo-marks` 取运行情况（`run`）、待确认的候选（`items`，按文中顺序）、各状态条数（`counts: {pending, accepted, rejected}`）、按强度估的调用次数（`plan: {all: {chars, concise, standard, detailed}, sections: [{id, label, level, chars, …}]}`）、能选的模型（`models`、`default`、`local_only`，规则同 AI 剖析）和是不是网页文章（`web`）。`POST /api/p/{id}/yanmo-marks/start` 传 `{"level": "concise"|"standard"|"detailed", "section": 章节 id（空是全文）, "model": 卡片 id}`，马上返回，后台分段去做；`/cancel` 停下（已提出的留着）；`/mark` 传 `{"ids": [...], "status": "accepted"|"rejected"|"pending", "notes": {条目 id: 划线 id}}`，记下接受、不要或撤销。接受时页面先像手动划线一样提交划线（`note` 操作，`kind: "highlight"`，另带 `ai: {model, mark}`），再调 `/mark`。

研墨的“翻译成其他语言”在简体、繁体之间可以直接转换：`POST /api/p/{id}/yanmo-convert` 传 `{"target": "zh"|"zh-Hant", "phrases": false}`，用 OpenCC 当场转好，返回 `{"target", "from", "count": {blocks, edits, notes, ink, discussion, analysis, marks}, "backup": "history/zhconv-时间"}`。`phrases: true` 连用语一起换（软件↔軟體），默认只换字形。论文现在不是简体或繁体、已经是目标语言、或有翻译、剖析、智能划线在跑时报错，不改任何文件。转什么、不转什么见[数据格式](data-format.md)。查最近一次可还原的转换备份用 `GET /api/p/{id}/yanmo-convert`，返回 `{"backup": {"name", "at": "YYYY-MM-DD HH:MM", "from", "to", "later_edits"} | null}`（当前是简体或繁体且与最新备份语言不同时返回，否则为 `null`；`later_edits` 表示转换之后又加过、删过或改过划线、笔记、手写、贴纸、改译段落、论文笔记或页边讨论，翻页、存阅读进度不算）。一键还原用 `POST /api/p/{id}/yanmo-convert/restore`，传 `{"backup": 目录名}`（须与 GET 给出的 `name` 一致，否则报 400）；还原前先将当前文件备份到 `history/zhconv-undo-时间/`，写回备份里有的 `paper`、`reader`（`rev` 递增）、`discussion`、`yanmo-analysis`、`yanmo-marks`，`item.json` 仅还原 `meta_override` 的 `title_zh`、`short_zh`（保留分类、状态、星标等），返回 `{"restored", "target", "undo": "history/zhconv-undo-时间"}`；有翻译、剖析、智能划线在跑时同样报错。

研墨的“翻译成其他语言”用模型重译时沿用整篇翻译接口 `POST /api/p/{id}/translate`：传 `{"pages": "1-总页数", "target": "zh"|"zh-Hant"|"en"|…}`（只在写明 `pages` 时认 `target`，也认 `zh-TW`、`zh-CN` 等写法）。服务端先把论文记的译文语言改成 `target`，语言变了就清空旧语言的术语表，再排队重译这些页；这篇已有任务在排队或运行时报错，语言不改。

单篇核对原文的内部接口 `POST /api/p/{id}/match-category` 接受 `rule`。返回状态为 `match` 时附可核对的 `quote`、`page` 和可用的 `anchor`，其余状态为 `no_match`、`no_source` 或 `excluded`。

## 桌面版打开链接

桌面版（1.3.1 起）注册了 `easyread://` 协议：

```
easyread://open?sha256=<完整 SHA-256>&block=<段落 id>
easyread://open?id=<论文 id>
```

点击后打开（或唤起）EasyRead 窗口并定位到该段落，参数含义同 `/open`。参数只接受字母、数字、`-`、`_`，其余内容会被忽略。没装桌面版时，用浏览器打开 `<url>/open?...` 效果相同。

研墨的桌面版用 `yanmo://` 协议，`open` 同上；另有 `yanmo://import?url=<网页链接>`（“发到研墨”书签用）：打开文献库的导入框并填好这个链接，用户点“导入”才导入。`url` 只认 http、https，最长 2000 字，其余忽略。

## 数据格式

`part/*` 返回的 JSON 结构见 [data-format.md](data-format.md)。其中字段只会增加，不会改名或改含义；改了算不兼容，按上面的规则升 API 版本。

### 阅读字体与自动导入

`GET /api/fonts` 返回本机字体族名数组 `fonts`。文件夹的 `POST /api/migrate/scan` 返回 `watch`（未启用为 null）。`POST /api/migrate/watch` 接收绝对路径 `path`、布尔值 `enabled`，以及可选的 `link` 和 `keep_filename`。启用后会收取该目录已有和新增的完整 PDF，沿用普通分类；取消只停止监听。

`GET /api/library` 的每个项目文件夹在 `papers` 中列出已收录的论文 ID。`scan.state` 为 `scanning`（等待读取或确认文件已写完）、`ready`（本轮扫描完成）或 `error`（读取失败，`scan.message` 给出原因）。后续扫描成功会清除错误。

文献库通过 `POST /api/library/project-folder` 提交绝对路径 `path`、布尔值 `enabled`、可选的项目标识 `workspace` 和布尔值 `auto_translate`。同一项目可以更换或解除目录关联。开启自动翻译时，已存在的 PDF 只收录，之后新增且写入完整的 PDF 进入常规翻译队列。`GET /api/library` 的 `projects` 返回项目标识和开关状态。

传入可选的 `category`（文件夹名称）即可为该文件夹保存本地关联路径或独立开启 `auto_translate`（无本地路径时 `enabled: false, path: ""` 仅保存自动翻译规则）。当论文通过条目更新、智能归类或当前文件夹内导入新加入开启了 `auto_translate` 的文件夹时，未翻译的论文也会自动进入常规翻译队列。文件夹改名或删除时，`POST /api/library/project-category` 接收 `source` 和 `target` 更新规则，删除时传 `target: null`。
