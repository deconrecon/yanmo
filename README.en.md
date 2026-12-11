# YanMo

YanMo is a paper reader for the Mac. It builds on [EasyRead](https://github.com/Edwardxlai/easyread) and adds features from [PaperRead](https://github.com/YuriyLin/PaperRead). Import a PDF, an arXiv ID or a web article and start reading as soon as the first passage is translated. When a sentence is hard, open the original text or the PDF page next to it, then highlight, take notes, write by hand or ask AI in the margin. You can also read the English original.

The interface comes in English, Simplified Chinese and Traditional Chinese. [简体中文](README.md)

![Translated text alongside the original PDF](docs/images/en/hero.png)

## What YanMo adds to EasyRead

- **Research board**: track papers as unread, reading, to organize, done or paused, and add your own columns. Keep a list of papers you want to read, search for papers, plan a reading path and compare papers.
- **AI analysis**: a reader side panel with an in-depth analysis, an AI mind map and smart highlights.
- **Handwriting and stickers**: write on the translation and place stickers (ported from PaperRead).
- **Local models only**: mark a category or a single paper so its AI features only use models on your Mac.
- **MinerU PDF parsing**: optional. Detects paragraphs, equations, tables and figures, and recovers text from scanned PDFs. Settings can install it on your Mac in one click.
- **More ways to import**: finds the main text of web articles, optionally imports X posts, and moves EasyRead and PaperRead libraries over.
- **And more**: convert translations between Simplified and Traditional Chinese directly, export to Obsidian, see every background task in one place, pick a model per task, and switch to a backup model when one runs out of quota.

## Install

**Download the installer**: get `YanMo-x.x.x-arm64.dmg` (Apple silicon Mac) from [Releases](https://github.com/deconrecon/yanmo/releases/latest), open it and drag YanMo into Applications.

The installer is not signed with an Apple developer certificate or notarized, so macOS blocks the first launch:

1. When macOS says Apple could not verify YanMo, click "Done" (not "Move to Trash").
2. Open System Settings → Privacy & Security, find YanMo near the bottom, click "Open Anyway" and confirm.

If macOS says the app "is damaged and can't be opened", make sure you downloaded it from the Releases page above, then run this in Terminal:

```bash
xattr -dr com.apple.quarantine /Applications/YanMo.app
```

Your library and settings live in `~/YanMo`. This version cannot update itself; when a new version is out, download it from Releases and install it over the old one.

**Or run from source**, with Python 3.10 or newer:

```bash
git clone https://github.com/deconrecon/yanmo.git
cd yanmo
./start.sh
```

The first run creates `.venv` in the project and installs dependencies. Later runs start right away and open the library in your browser. It is faster with [uv](https://docs.astral.sh/uv/) installed. To build the desktop app yourself, install Node.js 22 and PyInstaller, then run `npm install` and `npm run dist`; the installer is written to `dist/electron/`.

EasyRead's Windows and Linux code is still here, but YanMo has only been tested on the Mac.

## Read your first paper

1. Drop a PDF into the library, enter an arXiv ID or paste a web link. Choose a target language, or read the original.
2. Before translating or asking questions, pick a signed-in command-line tool in Settings (such as Claude Code, Codex or Antigravity), or set up a model API. The library stays on your Mac; translating and asking send the relevant text to the model you chose.
3. Read the PDF and write notes side by side in the side panel. Open the research board to plan what to read next.

[User guide](docs/guide.en.md) (YanMo's features are under [What YanMo adds](docs/guide.en.md#what-yanmo-adds)) · [Contributing](CONTRIBUTING.md) · [EasyRead changelog](CHANGELOG.md) (in Chinese) · [License](#license)

## Contributors

YanMo's code was mainly developed by Claude Opus 5.5.

## Open-source projects used by YanMo

YanMo builds on [EasyRead](https://github.com/Edwardxlai/easyread) (MIT) and brings in features from [PaperRead](https://github.com/YuriyLin/PaperRead) (MIT). It also uses these open-source projects:

| Project | License | Used for |
| --- | --- | --- |
| [opencc-python-reimplemented](https://github.com/yichen0831/opencc-python), a Python implementation of [OpenCC](https://github.com/BYVoid/OpenCC) | Apache-2.0 | Converting translations directly between Simplified and Traditional Chinese |
| [trafilatura](https://github.com/adbar/trafilatura) | Apache-2.0 | Finding the article text when importing a web page (navigation, sidebars and comments are left out), and reading its author, date and site name. It includes code adapted from [jusText](https://github.com/miso-belica/jusText) (BSD-2-Clause) and [readability-lxml](https://github.com/buriy/python-readability) (Apache-2.0) |
| trafilatura's dependencies: [htmldate](https://github.com/adbar/htmldate), [courlan](https://github.com/adbar/courlan) (Apache-2.0); [lxml](https://lxml.de), [dateparser](https://github.com/scrapinghub/dateparser), [python-dateutil](https://github.com/dateutil/dateutil) (BSD-3-Clause); [charset-normalizer](https://github.com/jawah/charset_normalizer), [urllib3](https://github.com/urllib3/urllib3), [pytz](https://pythonhosted.org/pytz/), [tzlocal](https://github.com/regebro/tzlocal) (MIT); [regex](https://github.com/mrabarnett/mrab-regex) (Apache-2.0 and CNRI-Python) | See each project | Parsing pages and dates |
| [FxEmbed](https://github.com/FxEmbed/FxEmbed) (FxTwitter) | MIT | Optional and off by default. When turned on in Settings → Web articles, YanMo imports X posts and X Articles through its public API at api.fxtwitter.com; a second switch, Include replies (also off by default), uses it to fetch the first page of a post's replies (the link of the post you import is sent to this third-party service). Reading the X Article format follows its implementation |
| [MinerU](https://github.com/opendatalab/MinerU) | MinerU Open Source License (Apache-2.0 with additional terms) | Optional and off by default. When turned on in Settings → PDF parsing, YanMo uses it to detect paragraphs, equations, tables and figures in PDFs, so the model only translates text. MinerU is not bundled: install it yourself (Settings has a one-click install) or enter a service URL. The integration code is ported from PaperRead |

## License

MIT, see [LICENSE](LICENSE). YanMo keeps the copyright notices of EasyRead and PaperRead. Credits for the demo paper are in the [user guide](docs/guide.en.md#license).
