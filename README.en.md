# EasyRead

Read papers at your own pace. Drop in a PDF and start reading as soon as the first translated passage appears. Compare a passage with the original page, highlight it, leave a note or ask a question in the margin. You can also read the English original.

[Download](https://github.com/Edwardxlai/easyread/releases/latest) · [Try the demo](https://edwardxlai.github.io/easyread/demo/) · [Project site](https://edwardxlai.github.io/easyread/en/) · [简体中文](README.md)

![Translated text alongside the original PDF](docs/images/en/hero.png)

## Install

Choose the Windows installer (`.exe`), Apple silicon Mac disk image (`.dmg`) or Linux AppImage from the download page. See the [installation guide](docs/guide.en.md#install) for first-launch instructions.

<a id="run-from-source"></a>

To run from source with Python 3.10+, double-click `start.cmd` on Windows or run `./start.sh` on macOS or Linux.

## Read your first paper

1. Drop in a PDF, enter an arXiv ID, or paste a blog URL. Pick a translation language or read the original.
2. For translation or questions, select a supported CLI you are signed in to, or configure a model API in Settings. Your library lives on your computer. The selected model receives the material needed for your request.
3. Open the PDF and your notes side by side. To find something you read earlier, choose **Ask the library** and follow a citation back to its passage.

[User guide](docs/guide.en.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Contributors](docs/guide.en.md#contributors) · [License and demo paper credit](docs/guide.en.md#license)

## Open-source projects used by YanMo

YanMo builds on [EasyRead](https://github.com/Edwardxlai/easyread) (MIT) and brings in features from [PaperRead](https://github.com/YuriyLin/PaperRead) (MIT). It also uses these open-source projects:

| Project | License | Used for |
| --- | --- | --- |
| [opencc-python-reimplemented](https://github.com/yichen0831/opencc-python), a Python implementation of [OpenCC](https://github.com/BYVoid/OpenCC) | Apache-2.0 | Converting translations directly between Simplified and Traditional Chinese |
| [trafilatura](https://github.com/adbar/trafilatura) | Apache-2.0 | Finding the article text when importing a web page (navigation, sidebars and comments are left out), and reading its author, date and site name. It includes code adapted from [jusText](https://github.com/miso-belica/jusText) (BSD-2-Clause) and [readability-lxml](https://github.com/buriy/python-readability) (Apache-2.0) |
| trafilatura's dependencies: [htmldate](https://github.com/adbar/htmldate), [courlan](https://github.com/adbar/courlan) (Apache-2.0); [lxml](https://lxml.de), [dateparser](https://github.com/scrapinghub/dateparser), [python-dateutil](https://github.com/dateutil/dateutil) (BSD-3-Clause); [charset-normalizer](https://github.com/jawah/charset_normalizer), [urllib3](https://github.com/urllib3/urllib3), [pytz](https://pythonhosted.org/pytz/), [tzlocal](https://github.com/regebro/tzlocal) (MIT); [regex](https://github.com/mrabarnett/mrab-regex) (Apache-2.0 and CNRI-Python) | See each project | Parsing pages and dates |
| [FxEmbed](https://github.com/FxEmbed/FxEmbed) (FxTwitter) | MIT | Optional and off by default. When turned on in Settings → Web articles, YanMo imports X posts and X Articles through its public API at api.fxtwitter.com; a second switch, Include replies (also off by default), uses it to fetch the first page of a post's replies (the link of the post you import is sent to this third-party service). Reading the X Article format follows its implementation |
| [MinerU](https://github.com/opendatalab/MinerU) | MinerU Open Source License (Apache-2.0 with additional terms) | Optional and off by default. When turned on in Settings → PDF parsing, YanMo uses it to detect paragraphs, equations, tables and figures in PDFs, so the model only translates text. MinerU is not bundled: install it yourself or enter a service URL. The integration code is ported from PaperRead |
