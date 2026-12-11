# 研墨 YanMo

研墨是在 Mac 上读论文的应用。它基于 [EasyRead](https://github.com/Edwardxlai/easyread)，融合了 [PaperRead](https://github.com/YuriyLin/PaperRead) 的功能。导入 PDF、arXiv 编号或网页文章，第一段译好就能开始读。遇到难句，可以展开原文或对照 PDF 原页，在段落旁划线、记笔记、手写批注、问 AI。也可以直接读英文原文。

界面有简体中文、繁體中文和 English。[English](README.en.md)

![译文与 PDF 原页对照](docs/images/pages.jpg)

## 比 EasyRead 多了什么

- **科研看板**：按未读、在读、待整理、已读、暂停管论文，列可以自己加。还能记下想读的候选论文、查找论文、排阅读路径、跨论文比较。
- **AI 剖析**：阅读页侧栏提供深度剖析、AI 导图和智能划线。
- **手写和贴纸**：在译文上手写批注、贴贴纸（移植自 PaperRead）。
- **仅用本地模型**：给分类或单篇论文打上标记后，这些论文的 AI 功能只交给本机模型。
- **MinerU 解析 PDF**：可选功能，用来识别段落、公式、表格和图，扫描件也能整理出原文。在设置里可以一键装到本机。
- **更多导入方式**：网页文章自动识别正文；X 帖子可选导入；能把 EasyRead、PaperRead 的文献库搬进来。
- **其他**：译文简繁直接转换、导出到 Obsidian、在一处查看所有后台任务、按任务选模型、额度用完自动换备用模型。

## 安装

**下载安装包**：在 [Releases](https://github.com/deconrecon/yanmo/releases/latest) 下载 `YanMo-x.x.x-arm64.dmg`（Apple 芯片 Mac），打开后把 YanMo 拖进“应用程序”。

安装包没有 Apple 开发者签名，也没有经过公证，第一次打开会被系统拦下：

1. 看到“Apple 无法验证……”时，先点“完成”（不要点“移到废纸篓”）。
2. 打开“系统设置 → 隐私与安全性”，在页面下方找到 YanMo，点“仍要打开”，按提示确认。

如果提示“已损坏，无法打开”，先确认安装包是从上面的 Releases 下载的，再在终端运行：

```bash
xattr -dr com.apple.quarantine /Applications/YanMo.app
```

文献库和设置存在 `~/YanMo`。这一版还不能应用内更新，出新版本时回 Releases 下载，覆盖安装即可。

**或者从源码运行**，需要 Python 3.10 以上：

```bash
git clone https://github.com/deconrecon/yanmo.git
cd yanmo
./start.sh
```

第一次运行会在项目里建 `.venv` 并安装依赖，以后直接启动，浏览器会打开文献库。装了 [uv](https://docs.astral.sh/uv/) 会快一些。想自己打包桌面版，见[桌面版说明](docs/guide.md#桌面版electron)。

EasyRead 原有的 Windows、Linux 代码都还在，但研墨只在 Mac 上测过。

## 读第一篇论文

1. 把 PDF 拖进文献库，输入 arXiv 编号，或者粘贴网页链接。选好目标语言，也可以直接读原文。
2. 翻译和提问前，先在设置里选一个已登录的命令行工具（如 Claude Code、Codex、Antigravity），或者配置模型 API。文献库存在本机，翻译和提问时会把相关内容交给所选的模型。
3. 在侧栏可以并排看 PDF、写笔记。打开科研看板，可以安排接下来读什么。

[使用指南](docs/guide.md)（研墨加的功能见[研墨新增的功能](docs/guide.md#研墨新增的功能)） · [贡献指南](CONTRIBUTING.md) · [EasyRead 版本记录](CHANGELOG.md) · [许可](#许可)

## 贡献者

研墨的代码主要由 Claude Opus 5.5 开发完成。

## 研墨用到的开源项目

研墨在 [EasyRead](https://github.com/Edwardxlai/easyread)（MIT）的基础上，融合了 [PaperRead](https://github.com/YuriyLin/PaperRead)（MIT）的功能。另外用到这些开源项目：

| 项目 | 许可 | 用在哪 |
| --- | --- | --- |
| [OpenCC](https://github.com/BYVoid/OpenCC) 的 Python 实现 [opencc-python-reimplemented](https://github.com/yichen0831/opencc-python) | Apache-2.0 | 译文在简体、繁体之间直接转换 |
| [trafilatura](https://github.com/adbar/trafilatura) | Apache-2.0 | 导入网页时认出正文（导航、侧栏、评论不算），取作者、日期和站点名。它里面有改编自 [jusText](https://github.com/miso-belica/jusText)（BSD-2-Clause）和 [readability-lxml](https://github.com/buriy/python-readability)（Apache-2.0）的代码 |
| trafilatura 依赖的 [htmldate](https://github.com/adbar/htmldate)、[courlan](https://github.com/adbar/courlan)（Apache-2.0），[lxml](https://lxml.de)、[dateparser](https://github.com/scrapinghub/dateparser)、[python-dateutil](https://github.com/dateutil/dateutil)（BSD-3-Clause），[charset-normalizer](https://github.com/jawah/charset_normalizer)、[urllib3](https://github.com/urllib3/urllib3)、[pytz](https://pythonhosted.org/pytz/)、[tzlocal](https://github.com/regebro/tzlocal)（MIT），[regex](https://github.com/mrabarnett/mrab-regex)（Apache-2.0 及 CNRI-Python） | 见各项目 | 解析网页、认日期 |
| [FxEmbed](https://github.com/FxEmbed/FxEmbed)（FxTwitter） | MIT | 可选，默认关。在“设置 → 网页文章”打开后，用它提供的公开接口 api.fxtwitter.com 导入 X 帖子和 X 长文，另一个开关“连同评论一起导入”（也默认关）用它取帖子的第一页评论（要导入的帖子链接会发给这个第三方服务）；X 长文的格式参照了它的实现 |
| [MinerU](https://github.com/opendatalab/MinerU) | MinerU 开源许可（Apache-2.0 加附加条款） | 可选，默认关。在“设置 → PDF 解析”打开后，用它识别 PDF 里的段落、公式、表格和图，模型只翻译文字。研墨不自带 MinerU，要自己安装（设置里可以一键安装）或填服务地址；对接代码移植自 PaperRead |

## 许可

MIT，见 [LICENSE](LICENSE)。研墨保留了 EasyRead 和 PaperRead 的版权声明。演示论文的署名见[使用指南](docs/guide.md#许可)。
