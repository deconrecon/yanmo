/* 研墨：手写笔迹、贴纸的 reader 操作在页面这边怎么合并（和 Python easyread/yanmo/annotations.py 同一套规则，移植自 PaperRead）。
   store.js 在三处调用：合并操作（apply）、提交前去重（queue）、导出离线修改（export）。要在 store.js 之前加载。 */
(function (PR) {
  "use strict";
  // 操作 -> [reader 里的表, 操作里放对象的字段；删除操作没有对象，只有 id]
  const KINDS = { ink: ["ink", "stroke"], ink_del: ["ink", null], sticker: ["stickers", "sticker"], sticker_del: ["stickers", null] };
  const idOf = (op, field) => String((field ? op[field] && op[field].id : op.id) || "");

  PR.annotationOps = {
    /* 合并一条操作；不是手写或贴纸的操作返回 false。较新的为准，删除留墓碑。 */
    apply(reader, op, at) {
      const kind = KINDS[op.op];
      if (!kind) return false;
      const [table, field] = kind, box = reader[table] = reader[table] || {};
      const id = idOf(op, field), cur = id && box[id];
      if (id && (!cur || at >= (cur.updated || ""))) box[id] = field ? { ...op[field], updated: at } : { ...(cur || { id }), deleted: true, updated: at };
      return true;
    },
    /* 提交前：比已有的旧就丢掉（返回 null）；同一笔、同一张还没发出去的旧操作合并掉，返回新的待发队列。 */
    queue(op, outbox, reader) {
      const kind = KINDS[op.op];
      if (!kind) return outbox;
      const [table, field] = kind, id = idOf(op, field), current = reader[table] && reader[table][id];
      if (current && (current.updated || "") > op.at) return null;
      return outbox.filter(o => !(o.op === op.op && idOf(o, field) === id));
    },
    /* 离线版导出修改时带上笔迹和贴纸。 */
    export(reader) {
      const ops = [];
      for (const stroke of Object.values(reader.ink || {})) ops.push(stroke.deleted ? { op: "ink_del", id: stroke.id, at: stroke.updated } : { op: "ink", stroke, at: stroke.updated });
      for (const sticker of Object.values(reader.stickers || {})) ops.push(sticker.deleted ? { op: "sticker_del", id: sticker.id, at: sticker.updated } : { op: "sticker", sticker, at: sticker.updated });
      return ops;
    },
  };
})(window.PR);
