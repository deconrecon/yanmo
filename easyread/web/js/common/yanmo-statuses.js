/* 研墨：阅读状态（科研看板的列）。默认五个：未读、在读、待整理、已读、暂停；
   /api/library 带回 statuses（自己加的列、改过的名字和颜色，见 easyread/yanmo/research.py）就换成它。
   文献库的状态标签、详情、右键和批量菜单，以及科研看板都从这里取。不认识的状态（列被删了）当未读。 */
(function (PR) {
  "use strict";
  const DEFAULT = () => [
    ["unread", PR.t("未读"), "#8b8b8b"], ["reading", PR.t("在读"), "#6b9eb1"], ["organizing", PR.t("待整理"), "#b68a54"],
    ["done", PR.t("已读"), "#719879"], ["paused", PR.t("暂停"), "#9a819e"],
  ].map(([id, label, color]) => ({ id, label, color, builtin: true }));
  let list = DEFAULT();

  PR.yanmoStatus = {
    list: () => list,
    set(v) { if (Array.isArray(v) && v.length) list = v; },
    of(id) { return list.find((s) => s.id === id) || list.find((s) => s.id === "unread") || list[0]; },
    label(id) { return PR.yanmoStatus.of(id).label; },
    pairs: () => list.map((s) => [s.id, s.label]),
    /* 文献库列表上的状态标签：内置的三种沿用原来的样式，其余按列的颜色 */
    pill(id) {
      const s = PR.yanmoStatus.of(id);
      const style = ["unread", "reading", "done"].includes(s.id) ? "" : ' style="color:' + s.color + ";background:color-mix(in srgb," + s.color + ' 14%,transparent)"';
      return '<span class="pill ' + PR.esc(s.id) + '"' + style + ">" + PR.esc(s.label) + "</span>";
    },
  };
})(window.PR);
