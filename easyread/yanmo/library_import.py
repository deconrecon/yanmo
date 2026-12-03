"""把 EasyRead、PaperRead 的文献库搬进研墨。

- 两边的论文目录格式相同（目录名是论文 ID，里面有 item.json、reader.json……），整目录复制，原库只读、不改。
- 同一篇论文在几个库里都有时，取 reader.json / item.json 最近改过的那份；其余几份的 reader.json
  放进新目录的 history/，文件名写明来自哪个库，以后要找回划线、笔记还在。
- 研墨库里已经有的论文不覆盖。
- PaperRead 的手写（ink）、贴纸（stickers）、AI 划线（ai_annotations）在 reader.json 里，原样带过来；
  看板数据（.paperread-planning.sqlite3）复制到新库根目录，移植看板时再读。
- 研墨还没有设置（config.json）时，沿用 EasyRead 的模型和翻译设置，文献库位置改成研墨的。
"""
from __future__ import annotations

import json
import shutil
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

SKIP = shutil.ignore_patterns(".write.lock", ".easyread-lock.json", "*.importing")
PLANNING_DB = ".paperread-planning.sqlite3"


def default_sources(home: Path | None = None) -> list[Path]:
    home = home or Path.home()
    return [p for p in (home / "EasyRead", home / "PaperRead") if (p / "library").is_dir() or (p / "config.json").is_file()]


def library_of(source: Path) -> Path:
    """数据目录（~/EasyRead）或文献库目录（~/EasyRead/library）都认；设置里改过文献库位置的按设置找。"""
    source = Path(source).expanduser()
    if any((c / "item.json").is_file() for c in _dirs(source)):
        return source
    cfg = _read_json(source / "config.json")
    lib = Path(cfg["library_dir"]).expanduser() if isinstance(cfg.get("library_dir"), str) else source / "library"
    return lib


def _dirs(p: Path):
    try:
        return [c for c in p.iterdir() if c.is_dir() and not c.name.startswith(".")]
    except OSError:
        return []


def _read_json(p: Path) -> dict:
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _touched(paper: Path) -> float:
    times = [(paper / n).stat().st_mtime for n in ("reader.json", "item.json") if (paper / n).exists()]
    return max(times or [paper.stat().st_mtime])


def _app_name(paper: Path) -> str:
    for part in reversed(paper.parts):
        if part in ("EasyRead", "PaperRead"):
            return part
    return paper.parent.parent.name or "other"


@dataclass
class Plan:
    copy: list[tuple[Path, list[Path]]] = field(default_factory=list)  # (选用的那份, 其他重复的几份)
    existing: list[str] = field(default_factory=list)  # 研墨库里已有，不动
    planning_dbs: list[Path] = field(default_factory=list)
    config_from: Path | None = None


def plan(sources: list[Path], dest_lib: Path, dest_home: Path | None = None) -> Plan:
    found: dict[str, list[Path]] = {}
    out = Plan()
    for src in sources:
        lib = library_of(src)
        for paper in sorted(_dirs(lib)):
            if (paper / "item.json").is_file():
                found.setdefault(paper.name, []).append(paper)
        if (lib / PLANNING_DB).is_file():
            out.planning_dbs.append(lib / PLANNING_DB)
    for pid, copies in sorted(found.items()):
        if (dest_lib / pid).exists():
            out.existing.append(pid)
            continue
        copies.sort(key=_touched, reverse=True)
        out.copy.append((copies[0], copies[1:]))
    if dest_home is not None and not (dest_home / "config.json").exists():
        out.config_from = next((Path(s).expanduser() / "config.json" for s in sources
                                if Path(s).expanduser().name == "EasyRead" and (Path(s).expanduser() / "config.json").is_file()), None)
    return out


def run(p: Plan, dest_lib: Path, dest_home: Path | None = None) -> list[str]:
    """按 plan 复制，返回给人看的记录。先复制到 <id>.importing 再改名，中途出错不会留下半篇。"""
    log: list[str] = []
    dest_lib.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    for chosen, others in p.copy:
        target = dest_lib / chosen.name
        staging = dest_lib / f"{chosen.name}.importing"
        shutil.rmtree(staging, ignore_errors=True)
        shutil.copytree(chosen, staging, ignore=SKIP)
        for other in others:
            if (other / "reader.json").is_file():
                hist = staging / "history"
                hist.mkdir(exist_ok=True)
                shutil.copy2(other / "reader.json", hist / f"reader-from-{_app_name(other)}-{stamp}.json")
        staging.rename(target)
        extra = f"（另有 {len(others)} 份重复，划线和笔记备份在 history/）" if others else ""
        log.append(f"导入 {chosen.name}：来自 {_app_name(chosen)}{extra}")
    for pid in p.existing:
        log.append(f"跳过 {pid}：研墨库里已有")
    for db in p.planning_dbs:
        target = dest_lib / PLANNING_DB
        if target.exists():
            log.append(f"跳过看板数据 {db}：研墨库里已有")
        else:
            shutil.copy2(db, target)
            log.append(f"复制看板数据：{db}")
    if p.config_from and dest_home is not None:
        cfg = _read_json(p.config_from)
        cfg["library_dir"] = str(dest_lib)
        dest_home.mkdir(parents=True, exist_ok=True)
        (dest_home / "config.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=1), encoding="utf-8")
        log.append(f"沿用设置：{p.config_from}")
    return log
