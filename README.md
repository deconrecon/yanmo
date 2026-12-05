# EasyRead

让你更舒服地读论文。导入 PDF，第一段译好就能开始读。遇到难句，展开原文或对照 PDF，在段落旁划线、记笔记、问 AI。也可以直接读英文原文。

[下载桌面版](https://github.com/Edwardxlai/easyread/releases/latest) · [在线试读](https://edwardxlai.github.io/easyread/demo/) · [项目主页](https://edwardxlai.github.io/easyread/) · [English](README.en.md)

![译文与 PDF 原页对照](docs/images/pages.jpg)

## 安装

从上方下载 Windows 安装程序（`.exe`）、Apple 芯片 Mac 安装包（`.dmg`）或 Linux 应用（`.AppImage`）。首次打开遇到系统提示时，见[分平台安装说明](docs/guide.md#安装)。

<a id="run-from-source"></a>

也可以用 Python 3.10+ 从源码启动。Windows 双击 `start.cmd`，macOS 或 Linux 运行 `./start.sh`。

## 读第一篇论文

1. 把 PDF 拖进文献库，输入 arXiv 编号，或粘贴博客链接。选择目标语言，也可以直接读原文。
2. 要翻译或提问时，在设置中选择已登录的受支持 CLI，或配置模型 API。文献库存放在本机，翻译和提问会把相关内容交给所选模型处理。
3. 在侧栏并排看 PDF、写笔记。想找以前读过的内容，在文献库点「全库问 AI」，从回答中的引文回到原段落。

[完整使用指南](docs/guide.md) · [贡献指南](CONTRIBUTING.md) · [版本记录](CHANGELOG.md) · [贡献者](docs/guide.md#贡献者) · [MIT 许可及演示论文署名](docs/guide.md#许可)

## 研墨用到的开源项目

研墨在 [EasyRead](https://github.com/Edwardxlai/easyread)（MIT）的基础上，融合了 [PaperRead](https://github.com/YuriyLin/PaperRead)（MIT）的功能。另外用到这些开源项目：

| 项目 | 许可 | 用在哪 |
| --- | --- | --- |
| [OpenCC](https://github.com/BYVoid/OpenCC) 的 Python 实现 [opencc-python-reimplemented](https://github.com/yichen0831/opencc-python) | Apache-2.0 | 译文在简体、繁体之间直接转换 |
| [trafilatura](https://github.com/adbar/trafilatura) | Apache-2.0 | 导入网页时认出正文（导航、侧栏、评论不算），取作者、日期和站点名。它里面有改编自 [jusText](https://github.com/miso-belica/jusText)（BSD-2-Clause）和 [readability-lxml](https://github.com/buriy/python-readability)（Apache-2.0）的代码 |
| trafilatura 依赖的 [htmldate](https://github.com/adbar/htmldate)、[courlan](https://github.com/adbar/courlan)（Apache-2.0），[lxml](https://lxml.de)、[dateparser](https://github.com/scrapinghub/dateparser)、[python-dateutil](https://github.com/dateutil/dateutil)（BSD-3-Clause），[charset-normalizer](https://github.com/jawah/charset_normalizer)、[urllib3](https://github.com/urllib3/urllib3)、[pytz](https://pythonhosted.org/pytz/)、[tzlocal](https://github.com/regebro/tzlocal)（MIT），[regex](https://github.com/mrabarnett/mrab-regex)（Apache-2.0 及 CNRI-Python） | 见各项目 | 解析网页、认日期 |
| [FxEmbed](https://github.com/FxEmbed/FxEmbed)（FxTwitter） | MIT | 可选，默认关。在“设置 → 网页文章”打开后，用它提供的公开接口 api.fxtwitter.com 导入 X 帖子和 X 长文，另一个开关“连同评论一起导入”（也默认关）用它取帖子的第一页评论（要导入的帖子链接会发给这个第三方服务）；X 长文的格式参照了它的实现 |
| [MinerU](https://github.com/opendatalab/MinerU) | MinerU 开源许可（Apache-2.0 加附加条款） | 可选，默认关。在“设置 → PDF 解析”打开后，用它识别 PDF 里的段落、公式、表格和图，模型只翻译文字。研墨不自带 MinerU，要自己安装或填服务地址；对接代码移植自 PaperRead |
