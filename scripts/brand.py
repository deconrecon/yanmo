"""把界面和桌面外壳里的 EasyRead 改成研墨（英文 YanMo）。

合并上游 EasyRead 新版本后重跑一次：`python scripts/brand.py`，可重复执行。
规则：
- 紧挨中文的 EasyRead → 研墨（去掉中英文之间的空格）；
- 其余 EasyRead → YanMo；
- PROTECT 里的片段不动：后端启动行是 Electron 和冒烟测试用正则匹配的内部约定，致谢上游 PR 的注释保留原名。
Python 包名 easyread、环境变量 EASYREAD_*、IPC 通道 easyread:* 都是内部标识，不改，方便和上游合并。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ZH, EN = "研墨", "YanMo"
CJK = r"[㐀-鿿　-〿！-｠]"
PROTECT = [
    re.compile(r"EasyRead(?:\\s\+| %s| )已启动"),
    re.compile(r"EasyRead('s)? PR #\d+"),
    re.compile(r"Adapted from [^\n]*EasyRead"),
    re.compile(r"\[EasyRead\]\(https://github\.com/Edwardxlai/easyread\)"),
]
GLOBS = [
    "easyread/**/*.py", "easyread/web/**/*.js", "easyread/web/**/*.html", "easyread/web/**/*.tsx",
    "easyread/web/**/*.css", "easyread/web/i18n/*.json", "electron/*.cjs", "scripts/*.py", "scripts/*.cjs",
    "tests/**/*.py", "tests/**/*.cjs", "tests/**/*.js",
]
SKIP_PARTS = {"vendor", "node_modules", "__pycache__"}
# 单独出现的名字是界面上的中文原文（英文靠 en.json 的“研墨”词条），通用规则会把它们改成 YanMo，这里先按原样写好
_N = "(?:EasyRead|YanMo)"
SPECIAL = [
    (re.compile(rf"<title>{_N}</title>(?!<style>)"), "<title>研墨</title>"),
    (re.compile(rf"<title>{_N}</title><style>"), '<title>${zh ? "研墨" : "YanMo"}</title><style>'),
    (re.compile(rf'(textContent|PR\.t\("论文"\)\)) \+ " · {_N}"'), r'\1 + " · " + PR.t("研墨")'),
    (re.compile(rf'title \+ " · {_N}"'), 'title + " · " + PR.t("研墨")'),
    (re.compile(rf"\\s\*\[·\|–-\]\\s\*(?:{_N}|\(\?:研墨\|YanMo(?:\|YanMo)?\))\.\*\$"), r"\\s*[·|–-]\\s*(?:研墨|YanMo).*$"),
    (re.compile(rf"'<div><h2>{_N}</h2>"), "'<div><h2>' + PR.t(\"研墨\") + '</h2>"),
    (re.compile(rf'dialog\.showErrorBox\("{_N}",'), 'dialog.showErrorBox(isZh() ? "研墨" : "YanMo",'),
    (re.compile(r"<span>Easy<b>Read</b></span>"), "<span>研墨</span>"),
]


def rename(text: str) -> str:
    for pat, repl in SPECIAL:
        text = pat.sub(repl, text)
    kept: list[str] = []

    def hold(m: re.Match) -> str:
        kept.append(m.group(0))
        return f"\x00{len(kept) - 1}\x00"

    for pat in PROTECT:
        text = pat.sub(hold, text)
    text = re.sub(rf"(?<={CJK})[ \t]*EasyRead[ \t]*(?={CJK})", ZH, text)
    text = re.sub(rf"(?<={CJK})[ \t]*EasyRead(?![A-Za-z])", ZH, text)
    text = re.sub(rf"(?<![A-Za-z])EasyRead[ \t]*(?={CJK})", ZH, text)
    text = text.replace("EasyRead", EN)
    return re.sub(r"\x00(\d+)\x00", lambda m: kept[int(m.group(1))], text)


def files():
    me = Path(__file__).resolve()
    for g in GLOBS:
        for p in sorted(ROOT.glob(g)):
            if p.is_file() and p.resolve() != me and not SKIP_PARTS & set(p.relative_to(ROOT).parts):
                yield p


def main(check: bool = False) -> int:
    changed = []
    for p in files():
        old = p.read_text(encoding="utf-8")
        new = rename(old)
        if new != old:
            changed.append(p.relative_to(ROOT))
            if not check:
                p.write_text(new, encoding="utf-8")
    for p in changed:
        print(p)
    print(f"{'需要改' if check else '已改'} {len(changed)} 个文件")
    return 1 if check and changed else 0


if __name__ == "__main__":
    sys.exit(main(check="--check" in sys.argv))
