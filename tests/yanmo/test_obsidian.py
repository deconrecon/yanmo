"""研墨：导出到 Obsidian（4e）。  python -m unittest tests.yanmo.test_obsidian"""
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from easyread.app import config
from easyread.library.library import Library
from easyread.library.store import write_json_atomic
from easyread.yanmo import analysis, compare, obsidian

BLOCKS = [
    {"id": "t1", "type": "title", "zh": "视觉变换器", "page": 1},
    {"id": "h1", "type": "heading", "num": "1", "zh": "引言", "en": "Introduction", "page": 1},
    {"id": "p1", "type": "paragraph", "zh": "注意力就够了。", "page": 1},
    {"id": "h2", "type": "heading", "num": "4", "zh": "实验", "en": "Experiments", "page": 6},
    {"id": "p2", "type": "paragraph", "zh": "在 ImageNet 上 84.1%。", "page": 6},
    {"id": "fig2", "type": "figure", "caption_zh": "图 2：结果", "page": 6},
]
READER = {"paper_note": {"body": "整体感觉：**方法简单**。"},
          "notes": {
              "n1": {"id": "n1", "anchor": "p2", "key": "p2", "quote": "84.1%", "kind": "highlight", "created": "2026-12-01T10:00"},
              "n2": {"id": "n2", "anchor": "p1", "key": "p1", "quote": "注意力", "kind": "note", "body": "第一行\n第二行", "created": "2026-12-01T11:00",
                     "media_refs": [{"id": "fig2", "title": "结果图"}]},
              "n3": {"id": "n3", "anchor": "p1", "key": "p1", "quote": "就够了", "kind": "question", "body": "真的够吗？", "created": "2026-12-01T12:00"},
              "n4": {"id": "n4", "anchor": "p1", "quote": "删掉的", "kind": "note", "deleted": True}}}
DISC = {"entries": [{"id": "d1", "reply_to": "n3", "kind": "reply", "title": "不完全", "body": "还要大数据。\n见表 3。", "at": "2026-12-01T12:30"}]}


class ObsidianTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.lib = Library(self.tmp / "library")
        self.vault = self.tmp / "Vault"
        (self.vault / ".obsidian").mkdir(parents=True)
        for p in (mock.patch.object(config, "CONFIG_PATH", self.tmp / "home" / "config.json"),
                  mock.patch("easyread.app.i18n.lang", lambda: "zh")):
            p.start()
            self.addCleanup(p.stop)
        self.paper("vit00001", "An Image is Worth 16x16 Words", "视觉变换器：一图胜千言", authors="Alexey Dosovitskiy, Lucas Beyer", year="2021")
        self.paper("swin0001", "Swin Transformer", "Swin 变换器", year="2021")
        ws = self.lib.ws("vit00001")
        write_json_atomic(ws.root / "reader.json", READER)
        write_json_atomic(ws.root / "discussion.json", DISC)
        write_json_atomic(ws.root / analysis.FILE, {"deep": {"markdown": "## 1. 核心主张\n公式 $x^2$。", "model": "M", "created": "2026-12-02T09:00"},
                                                    "map": {"markdown": "## 问题\n- 分类", "model": "M", "created": "2026-12-02T09:10"}})
        compare._file(self.lib.root).parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(compare._file(self.lib.root), {"comparisons": [
            {"id": "c1", "title": "ViT vs Swin", "focus": "小样本", "dims": ["数据集", "局限"], "model": "M", "state": "done", "created": "2026-12-03T08:00",
             "papers": [{"id": "vit00001", "title": "视觉变换器：一图胜千言", "year": "2021"}, {"id": "swin0001", "title": "Swin 变换器", "year": "2021"}],
             "markdown": "## 1. 比较范围\n两篇。"},
            {"id": "c2", "title": "没做完", "state": "error", "papers": [], "markdown": ""}]})
        self.save()

    def paper(self, pid, title_en, title_zh, **meta):
        folder = self.lib.root / pid
        folder.mkdir(parents=True)
        write_json_atomic(folder / "paper.json", {"meta": {"title_en": title_en, "title_zh": title_zh, "arxiv": "2010.11929",
                                                           "url": "https://arxiv.org/abs/2010.11929", **meta}, "blocks": BLOCKS})
        write_json_atomic(folder / "item.json", {})

    def save(self, **kw):
        body = {"vault": str(self.vault), "folders": {}, "filename": "{title}", "properties": "reviewed: false\ntags: [paper]", **kw}
        return obsidian.save(self.lib, body)

    def export(self, **body):
        return obsidian.export(self.lib, {"papers": ["vit00001"], "comparisons": ["c1"], **body})

    def read(self, rel):
        return (self.vault / rel).read_text(encoding="utf-8")

    def paths(self, out):
        return {i["kind"] + ":" + i["id"].split("/")[1]: i["path"] for i in out["items"]}

    # ---------- 设置 ----------
    def test_settings_validation(self):
        out = self.save()
        self.assertTrue(out["ready"])
        self.assertTrue(out["obsidian_dir"])
        self.assertEqual(out["folders"]["notes"], "研墨/论文笔记")
        bad = [({"vault": "relative/path"}, "完整路径"), ({"vault": str(self.tmp / "missing")}, "找不到"),
               ({"folders": {"notes": "../outside"}}, "相对位置"),
               ({"folders": {"deep": ".hidden/x"}}, "相对位置"), ({"properties": "no colon here"}, "第 1 行"),
               ({"properties": "ok: 1\nyanmo_id: x"}, "第 2 行"), ({"properties": "a: 1\na: 2"}, "重复"),
               ({"filename": "{title} {nope}"}, "nope")]
        for body, msg in bad:
            with self.subTest(body=body), self.assertRaisesRegex(ValueError, msg):
                self.save(**body)
        (self.lib.root / "sub").mkdir()
        for body, msg in [({"vault": str(self.lib.root / "sub")}, "文献库里面"), ({"vault": str(self.lib.root)}, "文献库里面")]:
            with self.subTest(body=body), self.assertRaisesRegex(ValueError, msg):
                self.save(**body)

    def test_save_trims_leading_and_trailing_blank_lines_in_properties(self):
        out = self.save(properties="\n  \nreviewed: false\n\ntags: [paper]\n\t\n")
        self.assertEqual(out["properties"], "reviewed: false\n\ntags: [paper]")
        self.assertEqual(obsidian._raw()["properties"], "reviewed: false\n\ntags: [paper]")
        self.assertEqual(obsidian.settings()["properties"], "reviewed: false\n\ntags: [paper]")
        self.assertEqual(self.save(properties="\r\n\r\nreviewed: false\r\n")["properties"], "reviewed: false")
        self.assertEqual(self.save(properties="\n  \n\t\n")["properties"], "")
        with self.assertRaisesRegex(ValueError, "第 2 行"):
            self.save(properties="\nno colon here")

    def test_check_vault_and_open_link(self):
        self.assertEqual(obsidian.check(str(self.vault), self.lib), {"ready": True, "problem": "", "obsidian_dir": True})
        plain = self.tmp / "plain"
        plain.mkdir()
        self.assertEqual(obsidian.check(str(plain), self.lib), {"ready": True, "problem": "", "obsidian_dir": False})
        self.assertEqual(obsidian.check("", self.lib), {"ready": False, "problem": "", "obsidian_dir": False})
        self.assertIn("文献库里面", obsidian.check(str(self.lib.root), self.lib)["problem"])
        self.assertEqual(obsidian.open_uri("/V/My Vault", "研墨/a b.md"), "obsidian://open?path=/V/My%20Vault/%E7%A0%94%E5%A2%A8/a%20b.md")
        for rel in ("../outside.md", "missing.md", "研墨"):
            with self.subTest(rel=rel), self.assertRaisesRegex(ValueError, "找不到"):
                obsidian.open_note(self.lib, {"path": rel})

    def test_map_already_in_paper_note_is_not_exported_twice(self):
        # 阅读页“放进论文笔记”后（大纲接在笔记末尾的“AI 导图”标题下），导出时不再单独生成一份 AI 导图
        ws = self.lib.ws("vit00001")
        write_json_atomic(ws.root / "reader.json", dict(READER, paper_note={"body": "整体感觉：**方法简单**。\n\n# AI 导图\n\n## 问题\n- 分类\n"}))
        out = self.export(comparisons=[])
        self.assertEqual(sorted(i["kind"] for i in out["items"]), ["deep", "notes"])
        self.assertEqual(out["skipped"], [{"title": "视觉变换器：一图胜千言 · AI 导图", "reason": "已经放进论文笔记，跟着论文笔记导出"}])
        self.assertIn("- 分类", self.read(self.paths(out)["notes:vit00001"]))
        # 笔记里的大纲改过了，就当两份内容，照常导出
        write_json_atomic(ws.root / "reader.json", dict(READER, paper_note={"body": "# AI 导图\n\n## 问题\n- 分类（我加的）"}))
        out = self.export(comparisons=[])
        self.assertIn("map", [i["kind"] for i in out["items"]])
        self.assertEqual(out["skipped"], [])

    def test_no_vault_refuses_export(self):
        obsidian.save(self.lib, {"vault": ""})
        with self.assertRaisesRegex(ValueError, "Vault"):
            self.export()

    # ---------- 第一次导出 ----------
    def test_first_export_creates_linked_notes(self):
        out = self.export()
        p = self.paths(out)
        self.assertEqual(p, {"notes:vit00001": "研墨/论文笔记/视觉变换器：一图胜千言.md",
                             "deep:vit00001": "研墨/深度剖析/视觉变换器：一图胜千言.md", "map:vit00001": "研墨/AI 导图/视觉变换器：一图胜千言.md",
                             "compare:c1": "研墨/跨论文比较/ViT vs Swin.md"})
        self.assertEqual({i["action"] for i in out["items"]}, {"create"})
        notes = self.read(p["notes:vit00001"])
        self.assertTrue(notes.startswith('---\nyanmo_id: "paper/vit00001/notes"\nyanmo_type: "paper"\ntitle: "视觉变换器：一图胜千言"'))
        self.assertIn('authors: "Alexey Dosovitskiy, Lucas Beyer"\nyear: 2021\n', notes)
        self.assertIn("reviewed: false\ntags: [paper]\n---", notes, "user properties written as typed")
        self.assertIn('yanmo: "yanmo://open?id=vit00001"', notes)
        self.assertIn(obsidian.START, notes)
        self.assertIn("[[研墨/深度剖析/视觉变换器：一图胜千言|深度剖析]]", notes)
        self.assertIn("[[研墨/AI 导图/视觉变换器：一图胜千言|AI 导图]]", notes)
        self.assertIn("[[研墨/跨论文比较/ViT vs Swin|ViT vs Swin]]", notes)
        self.assertIn("[arXiv](https://arxiv.org/abs/2010.11929)", notes)
        self.assertNotIn("原文链接", notes, "the arXiv page is not listed twice")
        deep = self.read(p["deep:vit00001"])
        self.assertIn('paper: "[[研墨/论文笔记/视觉变换器：一图胜千言|视觉变换器：一图胜千言]]"', deep)
        self.assertIn("# 深度剖析：视觉变换器：一图胜千言", deep)
        self.assertIn("公式 $x^2$。", deep)
        comp = self.read(p["compare:c1"])
        self.assertIn('papers:\n  - "[[研墨/论文笔记/视觉变换器：一图胜千言|视觉变换器：一图胜千言]]"\n', comp)
        self.assertIn("- **P2** Swin 变换器 (2021)", comp, "a paper not exported (yet) is plain text, not a dangling link")
        self.assertIn('dimensions:\n  - "数据集"\n  - "局限"', comp)
        self.assertIn("焦点：小样本", comp)

    def test_annotations_in_reading_order(self):
        notes = self.read(self.paths(self.export())["notes:vit00001"])
        body = notes.split(obsidian.START, 1)[1]
        self.assertLess(body.index("## 论文笔记"), body.index("## 批注"))
        self.assertIn("整体感觉：**方法简单**。", body)
        self.assertLess(body.index("### 1 引言"), body.index("### 4 实验"))
        self.assertIn("- **我的笔记**「注意力」：第一行\n  第二行 [↗](yanmo://open?id=vit00001&block=p1)", body)
        self.assertIn("  - 相关图表：[结果图 · 第 6 页](yanmo://open?id=vit00001&block=fig2)", body)
        self.assertIn("- **我的问题**「就够了」：真的够吗？", body)
        self.assertIn("- **AI 回答：不完全**", body)
        self.assertIn("  还要大数据。\n  见表 3。", body)
        self.assertLess(body.index("我的问题"), body.index("AI 回答"), "the reply follows the question it answers")
        self.assertIn("- ==84.1%== [↗](yanmo://open?id=vit00001&block=p2)", body)
        self.assertNotIn("删掉的", body)

    # ---------- 再导出 ----------
    def test_reexport_only_replaces_the_yanmo_block(self):
        rel = self.paths(self.export())["notes:vit00001"]
        path = self.vault / rel
        head, rest = path.read_text(encoding="utf-8").replace("reviewed: false", "reviewed: true").split(obsidian.START, 1)
        path.write_text(head + "我在前面写的。\n" + obsidian.START + rest + "\n我在后面写的。\n", encoding="utf-8")
        reader = dict(READER, paper_note={"body": "新的论文笔记"})
        write_json_atomic(self.lib.ws("vit00001").root / "reader.json", reader)
        out = self.export(comparisons=[])
        self.assertEqual({i["action"] for i in out["items"]}, {"update", "same"})
        after = path.read_text(encoding="utf-8")
        self.assertIn("我在前面写的。", after)
        self.assertTrue(after.endswith("我在后面写的。\n"))
        self.assertIn("reviewed: true", after)
        self.assertIn("新的论文笔记", after)
        self.assertNotIn("整体感觉", after)

    def test_unchanged_note_is_not_rewritten(self):
        rel = self.paths(self.export())["deep:vit00001"]
        before = os.stat(self.vault / rel).st_mtime_ns
        out = self.export()
        self.assertEqual({i["action"] for i in out["items"]}, {"same"})
        self.assertEqual(os.stat(self.vault / rel).st_mtime_ns, before)

    def test_moved_and_renamed_note_is_updated_where_it_is(self):
        rel = self.paths(self.export())["deep:vit00001"]
        moved = self.vault / "我的论文" / "ViT 剖析.md"
        moved.parent.mkdir()
        os.replace(self.vault / rel, moved)
        out = self.export()
        self.assertEqual(self.paths(out)["deep:vit00001"], "我的论文/ViT 剖析.md")
        self.assertFalse((self.vault / rel).exists(), "not recreated at the old place")
        notes = self.read(self.paths(out)["notes:vit00001"])
        self.assertIn("[[我的论文/ViT 剖析|深度剖析]]", notes, "links follow the move")

    def test_removed_id_property_still_updates_in_place(self):
        rel = self.paths(self.export())["notes:vit00001"]
        path = self.vault / rel
        path.write_text(path.read_text(encoding="utf-8").replace('yanmo_id: "paper/vit00001/notes"\n', ""), encoding="utf-8")
        out = self.export()
        self.assertEqual(self.paths(out)["notes:vit00001"], rel)
        self.assertEqual(len(list((self.vault / "研墨" / "论文笔记").iterdir())), 1, "no duplicate")

    def test_note_without_markers_is_left_alone(self):
        rel = self.paths(self.export())["map:vit00001"]
        path = self.vault / rel
        text = path.read_text(encoding="utf-8")
        cut = text.split(obsidian.START)[0] + "我把研墨的标记删了，自己改写了。\n"
        path.write_text(cut, encoding="utf-8")
        out = self.export()
        item = next(i for i in out["items"] if i["kind"] == "map")
        self.assertEqual(item["action"], "conflict")
        self.assertEqual(path.read_text(encoding="utf-8"), cut)

    def test_never_overwrites_an_unrelated_file(self):
        target = self.vault / "研墨" / "跨论文比较" / "ViT vs Swin.md"
        target.parent.mkdir(parents=True)
        target.write_text("别人的笔记", encoding="utf-8")
        out = self.export()
        self.assertEqual(self.paths(out)["compare:c1"], "研墨/跨论文比较/ViT vs Swin (2).md")
        self.assertEqual(target.read_text(encoding="utf-8"), "别人的笔记")

    def test_dry_run_writes_nothing(self):
        out = self.export(dry=True)
        self.assertEqual(len(out["items"]), 4)
        self.assertEqual([p for p in self.vault.rglob("*.md")], [])
        self.assertNotIn("index", obsidian._raw())

    # ---------- 选什么、叫什么 ----------
    def test_kinds_filename_rule_and_shared_folder(self):
        self.save(filename="{year} {author} {short}", folders={"notes": "论文", "deep": "论文", "map": "导图", "compare": "比较"})
        out = self.export(kinds=["deep"], comparisons=[])
        self.assertEqual(self.paths(out), {"notes:vit00001": "论文/2021 Dosovitskiy 视觉变换器：一图胜千言.md",
                                           "deep:vit00001": "论文/2021 Dosovitskiy 视觉变换器：一图胜千言 · 深度剖析.md"})

    def test_skips_missing_papers_and_unfinished_comparisons(self):
        out = obsidian.export(self.lib, {"papers": ["gone0001"], "comparisons": ["c2", "c9"]})
        self.assertEqual(out["items"], [])
        self.assertEqual([s["title"] for s in out["skipped"]], ["gone0001", "没做完", "c9"])

    def test_bad_requests(self):
        for body in ({}, {"papers": "x"}, {"papers": ["vit00001"], "kinds": ["notes", "bogus"]}):
            with self.subTest(body=body), self.assertRaises(ValueError):
                obsidian.export(self.lib, body)

    def test_frontmatter_only_on_create(self):
        rel = self.paths(self.export())["notes:vit00001"]
        self.save(properties="status: new")
        self.export()
        text = self.read(rel)
        self.assertIn("reviewed: false", text)
        self.assertNotIn("status: new", text)

    def test_demote_headings_preserves_code_fences_tags_and_caps_at_h6(self):
        src = (
            "# 一级\n"
            "正文 #重要标签\n\n"
            "## 二级\n"
            "##### 五级\n"
            "###### 六级\n\n"
            "```python\n"
            "# 代码注释不动\n"
            "## 也不动\n"
            "```\n\n"
            "````markdown\n"
            "```\n"
            "# 嵌套代码块内不动\n"
            "```\n"
            "````\n\n"
            "~~~bash\n"
            "# 波浪号代码块不动\n"
            "~~~\n\n"
            "    # 缩进代码块不动\n"
            "### 三级\n"
        )
        want = (
            "### 一级\n"
            "正文 #重要标签\n\n"
            "#### 二级\n"
            "###### 五级\n"
            "###### 六级\n\n"
            "```python\n"
            "# 代码注释不动\n"
            "## 也不动\n"
            "```\n\n"
            "````markdown\n"
            "```\n"
            "# 嵌套代码块内不动\n"
            "```\n"
            "````\n\n"
            "~~~bash\n"
            "# 波浪号代码块不动\n"
            "~~~\n\n"
            "    # 缩进代码块不动\n"
            "##### 三级\n"
        )
        self.assertEqual(obsidian.demote_headings(src, 3), want)
        self.assertEqual(obsidian.demote_headings("## 方法\n### 细节\n- 要点", 3), "### 方法\n#### 细节\n- 要点")
        self.assertEqual(obsidian.demote_headings("### 已是三级\n#### 四级", 3), "### 已是三级\n#### 四级")
        self.assertEqual(obsidian.demote_headings("#### 已是四级", 3), "#### 已是四级")

    def test_exported_paper_note_and_annotations_demote_embedded_headings(self):
        ws = self.lib.ws("vit00001")
        reader = {
            "paper_note": {"body": "# 核心想法\n## 细节\n```py\n# keep\n```"},
            "notes": {
                "n1": {"id": "n1", "anchor": "p1", "key": "p1", "quote": "注意力", "kind": "note",
                       "body": "概览\n# 笔记里的一级\n## 笔记里的二级", "created": "2026-12-01T11:00"},
            },
        }
        disc = {"entries": [{"id": "d1", "anchor": "p1", "kind": "reply", "title": "补充",
                             "body": "## AI 观点\n### 证据\n```\n# code\n```", "at": "2026-12-01T12:30"}]}
        write_json_atomic(ws.root / "reader.json", reader)
        write_json_atomic(ws.root / "discussion.json", disc)
        notes = self.read(self.paths(self.export(comparisons=[], kinds=[]))["notes:vit00001"])
        body = notes.split(obsidian.START, 1)[1]
        self.assertIn("## 论文笔记\n\n### 核心想法\n#### 细节\n```py\n# keep\n```", body)
        self.assertIn("  #### 笔记里的一级\n  ##### 笔记里的二级", body)
        self.assertIn("  #### AI 观点\n  ##### 证据\n  ```\n  # code\n  ```", body)


if __name__ == "__main__":
    unittest.main()
