# 数据格式

## paper.json

```json
{
  "schema": 2,
  "meta": {
    "title_zh": "给评测加上误差条：语言模型评测的统计学方法",
    "short_zh": "给评测加上误差条",
    "title_en": "Adding Error Bars to Evals: ...",
    "authors": "Evan Miller", "affiliation": "Anthropic",
    "date": "2024 年 11 月 4 日", "arxiv": "arXiv:2411.00640v1 [stat.AP]",
    "pdf": "source.pdf", "source_sha256": "…", "pages": [{"n": 1, "w": 612, "h": 792, "img": "pages/page-001.webp"}]
  },
  "translation": { "scope": "全文", "done_pages": [1, 2, 3], "note": "参考文献保留原文" },
  "glossary": [{ "en": "standard error", "zh": "标准误", "note": "可选" }],
  "references": [{ "id": "1", "text": "原文条目", "page": 12 }],
  "blocks": [ … ]
}
```

`translation.en_pages`：用“只读原文”整理过、还没翻译的页（这些页的块只有 `en`，没有 `zh`；页面直接排英文）。翻译它们时就地补 `zh`，块 id 不变，补齐的页从 `en_pages` 去掉。`done_pages` 包含这些页。

`meta.pages`、`page_count`、`source_sha256`、`pdf` 由导入时写，不要手改。文献库页里改的标题、作者等存在 `item.json` 的 `meta_override`，不改 paper.json。研墨：`meta.source_lang` 在导入时检测出原文已经是目标译文语言时写入（`"zh"` / `"en"` / `"ja"` / `"ko"`），阅读页据此不再提示“翻译成…”。

网页文章使用 `meta.source_type = "web"`。`meta.url` 保存导入链接，可选的 `meta.live_url` 保存交互阅读加载的最终网页地址。`meta.interactive = true` 表示使用交互模式导入或在导入时检测到了网页控件。旧条目没有 `live_url` 时，桌面阅读器用 `meta.url` 打开公开 HTTPS 网页。交互阅读和快照共用正文块中的 `web_runs` 译文。可选的 `paper.web_visible[target]` 保存补译的画面文字，由原文映射到译文。桌面版的离线交互资源按文章保存在 Electron 用户目录的 `OfflineWeb`，文件清单记录原 URL、响应头和内容哈希。

`references` 的 `id` 通常是论文的引用键：编号式列表是编号（`"13"`），作者-年份式是用连字符连接的姓和年份（如 `Jimenez-2024`、`Chen-Jiang-2025`、`Chen-2026a`），字母标签式是标签（`JYW+24`）。缺少引用键时按条目内容生成 ID。同一键有不同条目时，每条保留独立 ID，原键写在 `cite_key` 中，正文不跳转到有歧义的目标。`page` 是翻译时这条所在那批的第一页，条目按它排序。参考文献表仅显示编号式、字母标签式的原标签。

### 块

每块必须有唯一 `id`（后续讨论、笔记都锚在它上面，定下后不要改）、`type`、`page`（这块在原 PDF 从哪页开始）。

| type | 字段 | 说明 |
|---|---|---|
| `heading` | `level`(1/2)、`num`、`zh`、`en`、`appendix` | 章节标题。`num` 如 "2.1"、"A"；附录的标题加 `"appendix": true` |
| `para` | `zh`、`en`、`role`、`num`、`cont` | 段落。`role: "abstract"` 用摘要样式；`role: "footnote"` 是脚注，`role: "listing"`/`"algorithm"` 是带编号的代码清单/算法，`num` 是它们的原编号；`cont: true` 表示接着公式的半句（如 “其中 …”） |
| `list` | `ordered`、`items: [{zh, en}]` | 列表 |
| `math` | `tex`、`tag` | 行间公式。`tag` 是原文编号（"1"），无编号不写。多行用 `aligned` / `gathered` |
| `table` | `num`、`head: [[…]]`、`rows: [[…]]`、`align`、`caption_zh`、`caption_en`、`caption_pos` | 表格。单元格支持行内标记，`\n` 换行（第二行括号内容自动变灰，适合“均值\n(标准误)”）。第一列行标签每层缩进用两个前导空格。`align` 如 "lrrr" |
| `figure` | `num`、`src`、`box`、`image_en`、`image_zh`、`caption_zh`、`caption_en` | 图。`src` 是论文目录下的图片（如 `figures/crop-4-….webp`），留空时页面显示“图见原文第 N 页”。`box`、`image_*` 见下文“图：裁图和图内文字” |
| `references` | `zh`、`en` | 放参考文献列表的位置（内容取 `references`） |
| `note` | `zh` | 正文流里的“阅读批注（非原文）”。尽量不用，解释放 discussion.json |

可选 `box: [x0, y0, x1, y1]`（按页宽高归一化）手工指定原页高亮区域，覆盖自动定位。

图块可额外带 `translated_image: {src, source, target, image_en, image_zh}`，由图片编辑步骤写入。`src` 是生成的 WebP 相对路径；`source` 是原图路径；其余字段记录生成时的目标语言及图内文字。原图仍保存在块的 `src`，文字译文仍在块的 `image_zh`。生成时优先采用 `reader.json` 中的文字修订作为参考，不改写修订或原稿。只有记录与当前原图、语言及有效文字一致时，阅读页才显示译图；否则显示原图和文字译文。可用译图与原图沿用正文的单语／双语选择和双语顺序，不再展示图内文字译文；图注仍按正文设置显示。图片加载失败时恢复原图和文字兜底。生成失败不改变页面的翻译完成状态，失败原因写入 `job.log`。取消后不采用迟到结果，不自动重发图片请求。重新裁图或修改文字后，已有译图文件保留，但不再显示；可单独重新生成译图。

`config.json` 的 `figure_images.enabled` 开启译图，`provider` 默认为 `codex`，通过独立的 `codex exec` 调用内置生图，强制 ChatGPT 登录、忽略用户 API 配置，并移除子进程中的 API Key 环境变量。该步骤与仅返回文字的翻译调用分开；在临时目录接收并验证图片后，再由翻译流程写回文献库。`provider: "api"` 仅在用户主动选择图片 API 时使用，不作为 Codex 失败后的自动退路。

`POST /api/p/<id>/figure-images` 创建只处理图片的任务，提交和开始执行时均要求 `figure_images.enabled` 开启。阅读页从 `state/versions` 读取 `figure_images_enabled` 控制操作入口，设置保存后立即更新，其他标签页通过轮询同步；已有译图的展示不受此开关影响。省略 `ids` 时选取当前论文所有已有原图的图块；`ids: [块id, …]` 指定单张或多张图片，`force: true` 强制重做已有有效译图。任务沿用论文队列、互斥和取消功能，`job.type` 为 `figure-images`，`figure_ids` 保存选定范围，`image_failed` 按块 ID 记录失败原因，`done/total` 单位为张。本文入口默认补齐，单图入口默认强制重做。已在执行的译图任务遇到服务重启时标记中断，保留已保存的结果，等待用户手动补齐，避免未知远端结果被自动重复调用；尚未开始的排队任务可继续。

浮动体（表、图）放在正文第一次提到它的段落之后，`page` 仍写它实际所在页。

新增一批块（`easyread blocks ID --from 批次.json --done 4-6`）时可带 `"_after": "某块id"` 指定插入位置，否则追加到末尾；同 id 的块整块替换。

### 行内标记（zh、en、单元格、讨论正文通用）

- `$...$` 行内公式（KaTeX）；字面美元符写 `\$`
- `**粗体**`、`*斜体*`、`` `代码` ``
- `[7]`、`[2, 5]`、`[VSP+17]` 自动链到对应的参考文献；可唯一对应首位作者与年份时，`Smith et al., 2020` 也能跳转。条目缺失或对应不明确时保留原文。
- `[文字](#cite:键)`：作者-年份式、字母标签式的文献引用，由翻译的模型按原文写，键和参考文献条目的 `id` 同一个写法，例如 `[Jimenez 等人（2024）](#cite:Jimenez-2024)`。比对时不看大小写、标点和重音；对不上时按“第一作者-年份”找，只有一条才链。找不到只显示文字
- `[文字](#类型:编号)`：指向本文图、表、公式、章节、附录、算法、代码清单的链接，由翻译的模型按原文写在 en 和译文里，例如 `[图 3](#fig:3)`、`第 [2.1](#sec:2.1) 节`、`式 [(4)](#eq:4)`、`[附录 C.1](#sec:C.1)`、`[代码清单 3](#lst:3)`。类型 `fig`/`tab`/`eq`/`sec`/`alg`/`lst` 分别对到 `num` 相同的图、表、标题（含附录），`tag` 相同的公式，`role` 为 `algorithm`/`listing` 且 `num` 相同的 para 块；找不到目标（比如还没翻译到）只显示文字。带链接的 PDF 在给模型的材料里把链接标成 `[文字](#)`，提示这里是引用。问 AI 的回答也这样写
- `[^13]`、`[^*]`、`[^†]`：脚注标记（数字或符号，`∗` 当 `*`），链到同页 `role: "footnote"`、`num` 相同的块
- 讨论正文里空行分段；单独一段 `$$...$$` 是行间公式

JSON 里 TeX 的反斜杠要写两个（`\\frac`）。`\f` `\b` `\t` `\n` `\r` 开头的命令（`\frac`、`\bar`、`\text`、`\nu`、`\right`）写错会被 JSON 悄悄吃掉，`paper.py check` 会报“含控制字符”。

## discussion.json

```json
{ "schema": 2, "entries": [
  { "id": "d001-ab12c", "anchor": "s2-1-p4", "quote": "对它（即“真实”的平均评测分数）进行推断",
    "kind": "check", "title": "原句漏了一个符号", "body": "…", "at": "…" }
]}
```

| 字段 | 说明 |
|---|---|
| `anchor` | 块 id；不写表示整篇（显示在题头旁） |
| `quote` | 可选，锚点块**译文**里的一段原话（纯文字，不能含 `$` 公式），页面会给它加下划线 |
| `kind` | `explain` 解释 / `qa` 问答 / `insight` 感悟 / `reply` 回复用户问题 / `check` 原文核对提示 |
| `title`、`q`、`body` | 标题、问题（问答用）、正文（必填，支持行内标记） |
| `reply_to` | 回复用户笔记时填笔记 id（`easyread status` 里能看到），锚点自动跟随那条笔记 |

用 `easyread discuss ID --from 文件.json` 追加（数组或单个对象）；带已有 `id` 是修改；`--delete ID` 删除。`id`、`at` 不写会自动生成。

## reader.json（只读）

```json
{ "rev": 12,
  "edits": { "s1-p3": { "zh": "用户版本", "base": "改时译者稿的哈希", "at": "…" },
             "tab1#caption": { … }, "s1-recs#2": { … } },
  "notes": { "n…": { "id": "n…", "anchor": "s1-p2", "key": "s1-p2", "quote": "…", "prefix": "…", "suffix": "…",
                    "kind": "note | question | highlight", "color": "yellow | green | blue | pink",
                    "body": "…", "created": "…", "updated": "…", "deleted": false } },
  "paper_note": { "body": "整篇的论文笔记", "at": "…" },
  "progress": { "block": "s3-1-p2", "off": 0.4, "ratio": 0.35, "at": "…" },
  "ink": { "ink…": { "id": "ink…", "group": "一笔所在的那组", "anchor": "p2-5", "ref": [735, 862], "textHash": "a02e584f",
                     "points": [[268.5, 147.3], …], "color": "#1d1d1d", "width": 2, "created": "…", "updated": "…", "deleted": false } },
  "stickers": { "s…": { "id": "s…", "assetId": "lightbulb", "anchor": "p2-5", "ref": [735, 862], "textHash": "a02e584f",
                        "x": 459.7, "y": 28.2, "width": 48, "height": 48, "rotation": 0, "opacity": 1, "z": 1, "locked": false,
                        "updated": "…", "deleted": false } } }
```

读到哪儿：`block` 是视口上部 30% 那条线穿过的块，`off` 是那条线在这个块里占的比例（块有几屏高时靠它落回原处），`ratio` 是全文比例，文献库列表上的百分比用它。1.4.2 及以前只有 `block` 和 `ratio`。

研墨：手写笔迹（`ink`）和贴纸（`stickers`，移植自 PaperRead）挂在一个块上：`anchor` 是块 id，`ref` 是画的时候这个块的宽高，`textHash` 是那时块里文字的指纹，坐标都相对这个块。块的文字或宽高比变了就不显示，免得画到别处；所以在译文视图画的，换到双语视图看不到。笔迹的 `group` 是一次落笔连着画的几笔，笔迹和贴纸的 `groupId` 是选中后点“组合”合成的一组（笔迹、贴纸可以组在一起）。贴纸另有可选字段：`strokeColor`、`strokeWidth`（线条）、`href`（只收 http/https）、文字框的 `text`、`textColor`、`textSize`、`textBold`，以及自己上传的贴纸图 `customData`（PNG、WebP 或只含简单图形的 SVG 的 data URI，不超过约 400 KB）。素材在 `web/stickers/`；导出离线版时，用到的素材图转成 data URI 和授权说明一起放进页面。

编辑的键：普通块是块 id，表/图题注是 `id#caption`，列表项是 `id#序号`。页面只通过 `/api/p/ID/ops` 发操作（`edit`、`note`、`note_del`、`paper_note`、`progress`，研墨加了 `ink`、`ink_del`、`sticker`、`sticker_del`），每个操作幂等、带时间戳，同一对象以较新的为准；服务端加锁、原子写、记日志。离线版导出的修改用 `easyread merge ID --from 导出.json` 并回。

## item.json（只读）

`ai_indexed` 默认 true，控制该篇是否参与文献库自动检索。`local_only` 为 true 时（研墨），这篇的内容只发给标成本地模型的卡片；不标时不写这个字段。分类上的同一标记存在文献库根目录的 `.yanmo/local_only.json`（`{"categories": [分类路径…]}`），子分类和其中的论文一并生效。`category_review` 保存建议的请求标识、处理状态及待确认的分类名称与理由。确认后选定的分类追加到原有 `tags`，跳过只结束该建议。

文献库根目录的 `.similar-papers/<任务ID>.json` 保存相似论文查找的主论文、备注、批次进度和候选 ID。确认归类时先保存目标文件夹和所选论文，再逐篇追加到 `tags`，以便中断后继续。

```json
{ "added": "…", "tags": ["统计"], "status": "unread | reading | organizing | done | paused | s-…", "starred": false,
  "last_opened": "…", "meta_override": { "title_zh": "…" } }
```

研墨：`status` 是科研看板的列。内置五个：`unread` 未读、`reading` 在读、`organizing` 待整理、`done` 已读、`paused` 暂停（沿用 PaperRead 的五个状态）；自己加的列 id 是 `s-` 加十六进制。列的名字、颜色和顺序存在文献库根目录的 `.yanmo/research.json`：`{"statuses": [{"id": "unread"}, {"id": "s-1a2b3c4d", "label": "复现中", "color": "#5b8def"}, …]}`，内置列只在改过名字或颜色时才写 `label`、`color`（没改的跟着界面语言显示）。内置列删不掉；删自己加的列时，里面的论文改成指定的状态（默认未读）。`/api/library` 带回整张列表（`statuses`），文件读不出来时按默认五列。

研墨：网页文章（`meta.source_type: "web"`）。导入时先整理网页再冻快照：公众号文章显示被藏起来的正文、去掉二维码等页面外壳，`authors`、`venue` 是公众号名，`date` 是发布日期；其他网页用 trafilatura 找正文所在的元素，只在它里面切段（快照本身不删东西，阅读器里还是原网页的样子），作者、日期、站点名在网页 `<meta>` 里没有时用它认出来的（`venue` 原来是主机名时换成站点名），`date` 是 `2023-06-23T00:00:00+00:00` 这样带时间的只留 `2023-06-23`；正文元素外面的文章标题（`<h1>`）单独切成第一块；用 `<br><br>` 分段、没有 `<p>` 的老网页，每段包进 `<p style="margin:0">`。`meta.web_via` 记怎么来的：`fxtwitter`（X 帖子，`venue` 是 `X`，`authors` 是“名字 (@账号)”；开了“连同评论一起导入”的，`source.html` 正文后面有 `<section class="yx-comments">`，每条评论的署名“名字 (@账号) · ♥ 点赞 · 日期”单独一块，导入时取的是哪一页、各收了几条写在一行 `translate="no"` 的说明里，不算块）、`paste`（粘贴，可能没有 `url`）、`login`（桌面版登录后导入；其中 X 帖子的 `source.html` 只留中间栏和主帖，去掉导航、侧栏、回复框和虚拟列表占位，带评论时在主帖后插入 `<section class="yx-comments">`，导出离线 HTML 时也会清理外壳）；从链接直接导入的没有这个字段。`source.html` 里的图（`img`）和代码（`pre`）带 `data-easyread-block="块 id"`，阅读器按它对上块；以前的快照没有，仍按第几张图、第几段代码对。文献库列表里网页文章的 `abstract` 是正文开头约 600 字（不存，每次算），阅读路径、比较拿它当摘要。候选清单里按链接加的网页文章 `kind: "web"`，没有 `cited`，`key` 是 `url:` 加链接的指纹，按链接（不分 http/https、www、末尾斜杠）对文献库里的网页文章。

研墨：科研看板的候选清单存在文献库根目录的 `.yanmo/candidates.json`：`{"items": [{"key": "doi:10.…" 或 "arxiv:2411.00640", "title", "authors", "year", "venue", "doi", "arxiv", "url", "pdf_url", "is_oa", "cited", "abstract", "note", "added"}, …]}`，新加的在前，最多 2000 篇。`key` 有 DOI 用 DOI（小写），其次 arXiv 编号，所以从 OpenAlex 和 Crossref 搜到的同一篇对得上。“已在文献库”不存，每次按 DOI、arXiv 编号或标题和文献库对一遍。文件读不出来时报错、不覆盖。查论文用的 OpenAlex Key 不在文献库里，存在应用配置旁边的 `yanmo-openalex.json`（`{"api_key": "…"}`，权限 600）。

研墨：阅读路径存在文献库根目录的 `.yanmo/paths.json`：`{"paths": [{"id", "topic", "goal", "model", "state": "running|done|error|cancelled", "error", "created", "updated", "finished", "considered", "available", "skipped_local", "sources": {"library", "candidates"}, "steps": […], "edited"}, …]}`，新的在前，最多 30 份。`steps` 按阅读顺序排，每一步 `{"ref": "lib:论文 id" 或 "cand:候选的 key", "title", "year", "authors", "venue", "doi", "arxiv", "url", "pdf_url", "stage": 0 打基础 | 1 核心方法 | 2 延伸与前沿, "role", "reason", "after": [接着读的 ref…]}`；存一份标题等信息，论文删了、候选移出了也看得懂、能导入。`after` 只能指向排在前面的步骤，手动调顺序时自动去掉排到后面去的。`considered` 是给模型看了几篇（多于 60 篇时按和主题沾边的程度挑），`skipped_local` 是因为模型不是本地的而跳过的仅本地论文数。研墨关掉时还在生成的，下次显示为中断。`finished` 是生成结束（排好、出错、取消）的时间，顶栏的“任务”按钮靠它判断哪些是刚结束的；没有这个字段的（以前版本生成的）不进任务列表。文件读不出来时报错、不覆盖。

研墨：跨论文比较存在文献库根目录的 `.yanmo/compare.json`：`{"comparisons": [{"id", "title", "focus", "dims": [维度…], "lang": 报告语言（开始时的界面语言）, "reuse_deep", "model", "model_id", "local": 因为有仅本地的论文改用了本地模型, "state": "running|done|error|cancelled", "stage", "error", "done", "total": 这次运行已调用、一共要调用几次, "created", "updated", "finished", "papers": [{"id", "title", "year", "authors", "venue", "source": "deep|extract", "card": 资料卡（最多 9000 字）, "chars": 原长}], "markdown": 报告（末尾是研墨补的“参考论文”列表）}, …]}`，新的在前，最多 30 份。每篇存一份标题等信息，论文删了也看得懂。资料卡摘好一篇存一篇，出错或取消后“继续”只摘还没有资料卡的；`source: deep` 表示直接用了那篇的深度剖析报告（`yanmo-analysis.json` 的 `deep.markdown`）。研墨关掉时还在做的，下次显示为中断，可以“继续”。文件读不出来时报错、不覆盖。

研墨：导出到 Obsidian 的设置不在文献库里，存在应用配置旁边的 `yanmo-obsidian.json`：`{"vault": Vault 的完整路径, "folders": {"notes", "deep", "map", "compare": Vault 里的相对位置}, "filename": 论文笔记的文件名规则（`{title}`、`{title_en}`、`{short}`、`{year}`、`{author}` 第一作者的姓、`{id}`）, "properties": 新建笔记时加的属性（一行一个“名称: 值”）, "index": {Vault 的真实路径: {yanmo_id: 上次写到的相对路径}}, "last_export"}`。导出的每篇笔记开头是 YAML 属性，研墨自己的是 `yanmo_id`（`paper/<论文 ID>/notes`、`paper/<论文 ID>/deep`、`paper/<论文 ID>/map`、`compare/<比较 ID>`）和 `yanmo_type`（`paper`、`deep-analysis`、`mind-map`、`comparison`），另有标题、作者、年份、出处、DOI、arXiv、`yanmo://` 打开链接、模型、日期，深度剖析和 AI 导图带 `paper`（链回论文笔记），比较带 `papers`、`focus`、`dimensions`；用户填的属性写在最后，同名时用用户的。属性只在新建时写，之后不改。正文里研墨写的部分在 `<!-- yanmo:start … -->` 和 `<!-- yanmo:end -->` 之间，再导出只换这一段；论文笔记是这篇的总页：标题、作者、链接，相关的深度剖析、AI 导图、比较的 `[[链接]]`，整篇的论文笔记，再按原文顺序、分章节列划线（`==原话==`）、笔记、问题和页边 AI 的回答，每条带回到原句的 `yanmo://open?id=…&block=…`。再导出时先按 `index` 找，对不上再扫一遍 Vault 里的 `.md`（跳过以点开头的文件夹，只读开头 4 KB 找 `yanmo_id`）；笔记被挪了位置、改了名也原地更新。属性里的 `yanmo_id` 被删了、但 `index` 记的位置上那篇还有研墨的标记，也认。新建时目标位置已有别的文件，文件名后面加 ` (2)`、` (3)`；不移动、不删除 Vault 里的文件。深度剖析、AI 导图和论文笔记放在同一个文件夹时，文件名后面加“ · 深度剖析”“ · AI 导图”。导出对话框上次勾的“深度剖析”“AI 导图”“连同论文笔记”记在页面的 localStorage（`yanmo-obsidian-kinds`）。

研墨：MinerU PDF 版面解析的设置存在应用配置旁边的 `yanmo-mineru.json`：`{"enabled": false, "tier": "standard"|"advanced"|"basic", "autostart": true, "services": [{"url": "http://127.0.0.1:18800", "local": true, "key": ""}]}`；只支持自建服务，`local: true` 表示用户确认该服务可用于“仅本地”的论文，`key` 为可选 Bearer 密钥（返回给界面时打码）。本机 `mineru-kit` 自动启动时的日志写在数据目录的 `mineru-server.log`。本机 MinerU 一键安装状态存在应用配置旁边的 `yanmo-mineru-install.json`：`{"state": "running"|"done"|"failed"|"cancelled", "steps": ["uv", "mineru", "models"], "step": 当前步骤或 null, "error": 错误文字, "updated": ISO 时间}`，后端重启读到 `running` 自动转为 `failed`；安装输出日志追加在数据目录的 `mineru-install.log`。每篇论文的 MinerU 解析缓存存在论文目录的 `mineru/pages.json`：`{"sha256": 源 PDF 的完整 SHA-256, "tier": 解析档位, "pages": {"3": [统一条目列表…]}}`，源 PDF 内容或档位变化时缓存自动作废。MinerU 产出的图块在 `paper.json` 中带 `box_source: "mineru"`，`pdfwork.locate` 保留该裁剪框不被图形启发式覆盖。扫描件文字层检测结果缓存在论文目录的 `extract/yanmo-text-layer.json`：`{"stamp": "原 PDF 路径:大小:修改时间纳秒", "pages": 总页数, "with_text": 非空白字符不少于 20 的页数}`，原 PDF 变动时自动作废；用户在界面关闭单篇扫描件提示时记在浏览器 localStorage（`yanmo-scan-dismiss-<论文 id>`）。

研墨：顶栏的“任务”按钮（任务监控）不另存数据：在跑的阅读路径、跨论文比较来自 `paths.json`、`compare.json`，在跑的整篇翻译来自各篇的 `job.json`，深度剖析和 AI 导图来自研墨这次运行时的内存（退出就中断，不用记）。哪些任务已经提示过、看过，记在页面的 localStorage（`yanmo-tasks-notified`、`yanmo-tasks-viewed`，每次运行按“类型:id@结束时间”记，同一篇再剖析、同一条路径重排算新的一次），只在这台机器上，几个页面共用。

研墨：深度剖析和 AI 导图（阅读页“AI 剖析”）存在论文目录的 `yanmo-analysis.json`：`{"deep": {"markdown", "model", "focus", "scope": {"pages", "excerpt"}, "created"}, "deep_run": {"state": "running|done|error|cancelled", "model", "focus", "scope", "started", "finished", "error"}, "map": {"markdown", "model", "scope", "created"}, "map_run": {…同 deep_run}}`。`deep` 是上一份做成的报告（Markdown，公式用 `$…$`、`$$…$$`）；`map` 是导图大纲（Markdown：`##` 主干、`###` 分支、`-` 叶子，没有一级标题，导图的根是论文名），页面用论文笔记那套 Markmap 画，“放进论文笔记”时原样写进笔记（笔记已有内容时接在末尾的“AI 导图”一级标题下）。`scope.excerpt` 是正文太长时按章节节选的字数（全发时为 0）；`*_run` 是最近一次运行，重做出错或取消时原来的结果不变。研墨关掉时还标着在跑的，下次显示为中断。上次选的模型记在页面的 localStorage（`yanmo-analysis-model`、`yanmo-mindmap-model`；仅本地的论文不用它）。

研墨：智能划线（阅读页“AI 剖析”的第三个视图）存在论文目录的 `yanmo-marks.json`：`{"run": {"state": "running|done|error|cancelled", "model", "level": "concise|standard|detailed", "section", "section_label", "started", "finished", "error", "done", "total", "found"}, "items": [{"id", "key", "anchor", "page", "section", "quote", "prefix", "suffix", "type": "key|method|background|limit", "why", "status": "pending|accepted|rejected", "model", "created", "note"}]}`。`type` 对应划线颜色：重点黄、方法与证据绿、背景蓝、局限红（`pink`）。`key` 和 `anchor` 同划线的写法；`quote` 是模型给的原话，在那一段里找得到才收（空白、标点稍有出入也认），含公式的、和已有划线重叠的丢掉。`run` 是最近一次运行，`done`/`total` 是做完几段、共几段，`found` 是提出几条。接受后 `note` 是那条划线的 id；划线本身照常存在 `reader.json`，另带 `ai: {"model", "mark": 候选 id}`，理由勾了“写进笔记”才写进 `body`。重新划同一范围时，那里还没处理的旧候选换成新的；接受过、不要过的留着，新一轮不再提同一句。研墨关掉时还标着在跑的，下次显示为中断。页面记在 localStorage 的：上次选的模型、强度、要不要把理由写进笔记（`yanmo-marks-model`、`yanmo-marks-level`、`yanmo-marks-why`）。

研墨：译文在简体、繁体之间直接转换（“翻译成其他语言”里选“直接转换”，OpenCC，不调模型）时改这些：`paper.json` 的 `meta.title_zh`、`short_zh`、`translation.note`、`glossary` 的 `zh` 和 `note`、各块的 `zh`、`caption_zh`、`image_zh`、列表项的 `zh`、表格单元格（段落、列表项按句转，`sents` 跟着重算），`meta.target` 改成新语言（术语表转换，不清空）；`reader.json` 里改过的段落（`zh`、`prev`；改时译者稿就是当时这版的，`base` 换成新译者稿的指纹，本来就过时的保持过时），划线和笔记挂的原话（`quote`、`prefix`、`suffix`，跨段的连同 `parts`；笔记正文 `body` 不动；挂在原文 `side: "en"`、公式、参考文献上的不动）；`discussion.json` 的 `quote`、`title`、`q`、`body`；`yanmo-analysis.json` 的 `deep.markdown`、`map.markdown`；`yanmo-marks.json` 候选的原话、章节和理由；`item.json` 里 `meta_override` 的 `title_zh`、`short_zh`。已经是目标字形的块不转（PaperRead 带来的论文有的记着繁体、正文其实是简体）：每块连同改过的版本数只在简体、只在繁体里用的字，哪边多算哪边；挂在块上的原话跟着这块转不转。原文、公式、参考文献、`chat.json` 不转。嵌着译文的图片（`translated_image`）转不了，记的语言对不上后页面改显示原图和文字译文。手写笔迹和贴纸挂的段落文字变了的，标 `rehash: true`：页面上段落宽高比还对得上就认，并把 `textHash` 换成现在的文字、去掉 `rehash`。转之前把这几个文件原样复制到论文目录的 `history/zhconv-时间/`；一键还原时先把当时的文件备份到 `history/zhconv-undo-时间/`，再写回备份里的这几个文件（`item.json` 只还原 `meta_override` 的 `title_zh`、`short_zh`）。默认只换字形（`s2tw`、`tw2s`）；选“连用语一起换”用 `s2twp`、`tw2sp`，OpenCC 的词表不看上下文，会改错术语（范式↔正規化、参数→引數、向量→矢量）。

## job.json（后台任务状态）

`{"type": "translate", "state": "queued | running | done | partial | error | cancelled", "message": "…", "done": 4, "total": 14, "error": "", "failed": {"7": "原因"}, "scope": "all | body | first:N"}`。服务重启后 queued / running 的任务会自动继续。`partial` 表示还有未完成的内容。`failed` 记录页码和原因，其中 `boundary_failed` 列出的页已保存正文，点重试只处理页首句。旧任务没有此字段时沿用原有的失败页重试。每篇的翻译过程记在 `job.log`。研墨：由导入排入的任务带 `from_import: true`；若原文已是目标语言而跳过翻译，会写入 `state: "done"`、`translate: false`、`skipped: "same_language"`、`source_lang` 及说明 `message`。

PDF 的 `paper.json` 在同一次写入中保存正文、`translation.done_pages` 和 `translation.boundary_pending`。后者用后一页的页码标记两页交界，其中 `translation.boundary_starts` 标记分属两批的交界。服务重启后可以继续核对。确认缺句时每次只补一句；无法确定原文顺序的位置可在 `discussion.json` 留下原文核对提示。

## layout.json（自动生成的原页定位）

```json
{ "s1-p3": {
  "page": 1, "src": "text", "box": [0.08, 0.10, 0.92, 0.90],
  "boxes": [[0.08, 0.60, 0.48, 0.90], [0.52, 0.10, 0.92, 0.30]]
} }
```

每个坐标框都是按原页宽高归一化的 `[x0, y0, x1, y1]`。跨栏段落的可选 `boxes` 保存各栏的独立区域，按从左到右排列；原页高亮和点击定位逐个使用这些区域，保留栏间空白。`box` 保留整体外接框以兼容旧数据；没有 `boxes` 时只使用 `box`。图表仍使用包含图像的完整区域。

服务首次打开已有文献时会用本地字符坐标重算定位，无需重新翻译；离线导出会包含同样的定位数据和高亮逻辑。

## chat.json（“问 AI”的对话记录，只有服务写）

```json
{ "threads": [
  { "id": "t…", "title": "我标红的那些公式有什么联系", "model": "opus", "created": "…", "updated": "…",
    "messages": [
      { "role": "user", "content": "…", "anchor": "s1-recs", "quote": "", "note": null, "at": "…" },
      { "id": "m…", "role": "assistant", "content": "……", "model": "Claude Opus 5", "anchor": "s1-recs", "note": null, "at": "…" } ] } ] }
```

一篇论文可以有多个对话。`note` 不为空时，这次是在回答页边那条笔记里的问题，回答同时写进 discussion.json（`reply_to` 那条笔记，`live: true`）。“放到页边”把一条回答写成 discussion.json 里的 `qa` 条目。提问时会把读者的全部标记（按颜色分组）一起交给模型。

## 数据目录里的其他文件

全库问答的段落索引仅保存在服务进程内。下一次查询按当前有效文献列表和 `paper.json`、`reader.json` 的版本重用或重建段落，移入回收站的文献会移出索引。每次问答的段数和模型报告的输入、输出 token 记在服务日志里。

| 文件 | 内容 |
|---|---|
| `config.json` | 设置：翻译引擎、各家 API Key（`openai.keys`，按服务商分开存）、问 AI 的模型名单和默认模型（`chat.models`、`chat.default`）。研墨另有：导入后默认动作 `import_after`（`"none"` 先不处理［默认］、`"translate"` 翻译、`"read"` 读英文原文，非法值回到 `"none"`）；按任务选模型 `chat.tasks`、额度用完的备用顺序 `chat.fallbacks`、仅本地论文用的模型 `chat.local_model`；阅读路径用的模型在 `chat.tasks.reading_path`，深度剖析、AI 导图用的在 `chat.tasks.deep_analysis`、`chat.tasks.mind_map`，智能划线用的在 `chat.tasks.smart_marks`，跨论文比较用的在 `chat.tasks.compare`；译文语言 `target` 新装默认 `auto`（跟随界面语言：简体、繁体、英文界面分别译成简体、繁体、英文，每篇第一次翻译时定下，存进论文的 `meta.target`；之后只有“翻译成其他语言”时才改：用模型整篇重译时语言变了同时清空论文的 `glossary`，简繁直接转换时术语表跟着转）；API 卡片上的 `local: true` 表示用户确认它是本地模型，`no_think: true` 表示请求带 `chat_template_kwargs: {"enable_thinking": false}` 关掉推理模型的思考（认不认看模型的对话模板；翻译用的那张卡片同时写进 `openai.no_think`）。API 调用另有总时限：读超时（`timeout`，默认 600 秒）内还没出正文、或整次超过 20 分钟就停下并断开连接 |
| `prefs.json` | 界面偏好：阅读页字号、版心、主题、划线笔（`reader`），功能开关和快捷键总开关（`ui`），改过的键位（`keys`） |
| `easyread.log` | 服务日志，设置底部“查看运行日志”能看到 |

研墨桌面版在应用配置目录（Electron `userData`）下另存 `backend-port.json`（`{"port": 12345}`），记住上次本地后端端口；下次启动若该端口空闲则沿用，使页面 `localStorage` 在同源下得以保留，占用或启动失败时自动回退到随机端口并写回新端口。

## 图：裁图和图内文字

- `box` 是模型给的图本身的归一化裁剪框 `[x0, y0, x1, y1]`，不含题注。翻译和只读原文整理都在合并锁里、块 id 最终去重之后才按 `box` 裁图，所以并发批次撞了 id 也不会指到别人的图
- 截图文件名是 `figures/crop-<页>-<哈希>.webp`，哈希包含页码、裁剪框和 PDF 文件身份：重译改了框会换新文件，不会沿用旧图或浏览器缓存。裁图失败就清掉 `src` 和 `box`，保留原页入口
- 没有 `box` 的图块（模型没给，或旧论文）：打开阅读页时后台按原页定位（layout.json）里的图区域补截，这个区域包含题注
- `image_en` 是图内可读文字原文，`image_zh` 是目标语言的译文（字段名沿用历史叫法），在图下单独显示，不改图片像素。只读原文先显示 `image_en`，补译时按 `id#image` 写入，编辑和重译用同一个键
- 旧论文不会自动调模型补提取图内文字；要重新整理对应页，或由 agent 核对原页后补上

## 为什么用 JSON 文件而不是数据库

EasyRead 是个人工具：一个人、一台电脑、几十到几百篇论文。每篇一个文件夹、几个 JSON，好处是能直接看、能直接备份和同步（网盘、git 都行），agent 在对话里也能直接读写；按“谁写哪个文件”分开之后，也不需要数据库的并发控制。文献库列表每次扫描各文件夹生成，几百篇以内是毫秒级。浏览器 localStorage 只用来暂存还没写进文件的修改和缓存偏好，不是数据的正本。

自定义回答方式保存在 `config.json` 的 `answer_prompts` 字段。`templates` 中每项包含稳定的 `id`、显示名称 `name`、要求文本 `prompt`，`default` 指定新对话的回答方式。对话与消息保存 `answer_style`，使用模板的消息另存当时的 `answer_style_name`。

跨论文提问时，`chat.json` 的用户消息记录 `library_scope`。对应回答保存当时使用的 `sources`（论文、段落、标题和节选）和所选论文中没有提供正文的 `missing`。旧对话可继续使用。

项目文件夹记录按文献库存放在本机数据目录的 `folder-watch/` 下。每个项目用完整目录路径标识，保存相对文件路径和对应的论文 ID。同一 ID 可被多个项目引用。原有分类继续存放在论文的 `item.json` 的 `tags` 字段中。
