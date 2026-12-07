/* 研墨：MinerU PDF 版面解析设置（阶段 6）。
   - 设置 → PDF 解析：总开关、本机 MinerU 状态与一键安装/启停、按需自动启动、解析档位、服务地址列表与连通性测试。
   - 独立存盘，保存接在 PR.yanmoSettingsSave 链上（Obsidian、网页文章之后），有错误地址时不提交并停在这一页。
   - 离线单文件或演示模式没有后端，不注册设置页。 */
(function (PR) {
  "use strict";
  const esc = PR.esc;
  const available = () => location.protocol !== "file:" && !(PR.store && PR.store.mode && PR.store.mode !== "server") && !(PR.state && PR.state.demo);
  const opt = (list, val) => PR.opt
    ? PR.opt(list, val)
    : list.map(([v, l]) => '<option value="' + esc(v) + '"' + (String(v) === String(val) ? " selected" : "") + ">" + esc(l) + "</option>").join("");

  const TIERS = () => [
    ["standard", PR.t("标准（推荐）")],
    ["advanced", PR.t("高精度（更慢）")],
    ["basic", PR.t("基础（不用视觉模型，最快）")],
  ];
  const POLL_MS = 1500;

  function installCmds(hasUv) {
    return hasUv
      ? [
          'uv tool install --python 3.13 "mineru>=4.3,<5"',
          "~/.local/bin/mineru-kit models download --tier standard",
        ]
      : [
          "curl -LsSf https://astral.sh/uv/install.sh | sh",
          '~/.local/bin/uv tool install --python 3.13 "mineru>=4.3,<5"',
          "~/.local/bin/mineru-kit models download --tier standard",
        ];
  }

  function stepName(step) {
    if (step === "uv") return PR.t("下载安装工具 uv");
    if (step === "mineru") return PR.t("安装 MinerU 程序");
    return PR.t("下载模型（约 2 GB）");
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(1) + " GB";
    return Math.max(1, Math.round(n / 1024 ** 2)) + " MB";
  }

  function validUrl(u) {
    return /^https?:\/\/\S+$/i.test(String(u || "").trim());
  }

  function isLocalUrl(u) {
    try {
      const h = new URL(String(u || "").trim()).hostname.toLowerCase();
      return h === "127.0.0.1" || h === "localhost";
    } catch (_) {
      return false;
    }
  }

  function normalize(d) {
    const s = d || {};
    const list = Array.isArray(s.services) ? s.services : [];
    return {
      enabled: !!s.enabled,
      tier: s.tier || "standard",
      autostart: s.autostart !== false,
      services: list.map((x) => ({
        url: String((x && x.url) || ""),
        local: !!(x && x.local),
        key: String((x && x.key) || ""),
      })),
    };
  }

  function formatTestResult(r) {
    if (!r) return "";
    if (!r.ok) return r.error || PR.t("连接失败");
    const parts = [PR.t("已连接")];
    if (r.version) parts.push(PR.t("MinerU {version}", { version: r.version }));
    if (Array.isArray(r.tiers) && r.tiers.length) parts.push(PR.t("可用档位：{tiers}", { tiers: r.tiers.join(", ") }));
    let text = parts.join(" · ");
    if (r.flavor === "legacy") text += PR.t("（旧版接口）");
    return text;
  }

  function manualInstallHtml(ym) {
    const cmds = installCmds(!!(ym.install && ym.install.has_uv));
    const busy = ym.localBusy || "";
    return '<div class="ym-install"><p class="hint">' + esc(PR.t("在终端里依次运行下面的命令：")) + "</p>" +
      cmds.map((cmd, i) => '<div class="ym-cmd"><code>' + esc(cmd) + '</code><button class="btn sm line" type="button" data-ym-copy="' + i + '">' + esc(PR.t("复制")) + "</button></div>").join("") +
      '<div class="ym-install-foot"><span class="hint">' + esc(PR.t("装好后点“重新检查”。")) + "</span>" +
      '<button class="btn sm line" type="button" data-ym-act="recheck"' + (busy === "recheck" ? " disabled" : "") + ">" +
      (busy === "recheck" ? '<span class="spin"></span> ' + esc(PR.t("正在检查…")) : esc(PR.t("重新检查"))) + "</button></div></div>";
  }

  function localHtml(ym) {
    const L = ym.local || {};
    const I = ym.install || null;
    const supported = !!(I && I.supported);
    const state = (I && I.state) || "idle";
    const busy = ym.localBusy || "";
    let body = "";

    if (state === "running") {
      const steps = Array.isArray(I.steps) && I.steps.length ? I.steps : ["uv", "mineru", "models"];
      const n = steps.length;
      const idx = I.index || Math.max(1, steps.indexOf(I.step) + 1);
      body = '<div class="ym-local-row"><span class="ym-local-text"><span class="spin" aria-hidden="true"></span> ' +
        esc(PR.t("正在安装 MinerU：第 {i} 步，共 {n} 步，{step}", { i: idx, n, step: stepName(I.step) })) + "</span>" +
        (I.step === "models" && I.downloaded > 0
          ? '<span class="hint ym-local-note">' + esc(PR.t("已下载 {size}", { size: fmtSize(I.downloaded) })) + "</span>"
          : "") +
        '<button class="btn sm line" type="button" data-ym-act="install-cancel"' + (busy === "install-cancel" ? " disabled" : "") + ">" +
        esc(PR.t("取消")) + "</button></div>";
      if (I.line) {
        body += '<p class="hint ym-install-line" title="' + esc(I.line) + '">' + esc(I.line) + "</p>";
      }
      body += '<p class="hint ym-install-hint">' + esc(PR.t("可以关掉设置，装好后回来就能看到。")) + "</p>";
    } else if (!L.installed) {
      if (supported) {
        const failed = state === "failed";
        const cancelled = state === "cancelled";
        const resume = failed || cancelled;
        if (failed) {
          const msg = I.error || PR.t("安装没成功。");  // 后端的错误已经写明哪一步、为什么，不再套一层“安装没成功：”
          body += '<p class="ym-msg bad" role="alert">' + esc(msg) + "</p>";
        } else if (cancelled) {
          body += '<p class="ym-msg" role="status">' + esc(PR.t("安装已取消。")) + "</p>";
        }
        body += '<div class="ym-local-row"><span class="ym-local-text">' + esc(PR.t("这台电脑还没装 MinerU。")) + "</span>" +
          '<button class="btn sm accent" type="button" data-ym-act="install"' + (busy ? " disabled" : "") + ">" +
          (busy === "install" ? '<span class="spin"></span> ' : "") + esc(resume ? PR.t("继续安装") : PR.t("一键安装")) + "</button>" +
          '<button class="linkish" type="button" data-ym-act="toggle-install" aria-expanded="' + (ym.installOpen ? "true" : "false") + '">' + esc(PR.t("自己在终端装")) + "</button></div>" +
          '<p class="hint ym-install-hint">' +
          esc(PR.t("要下载约 2.5 GB（程序约 0.5 GB、模型约 2 GB），装好后占约 5 GB，看网速大约 5–20 分钟。装在你的用户目录里，不用管理员密码。")) +
          (resume ? " " + esc(PR.t("已经下好的不会重下。")) : "") + "</p>";
      } else {
        body = '<div class="ym-local-row"><span class="ym-local-text">' + esc(PR.t("这台电脑还没装 MinerU。")) + "</span>" +
          '<button class="linkish" type="button" data-ym-act="toggle-install" aria-expanded="' + (ym.installOpen ? "true" : "false") + '">' + esc(PR.t("怎么装")) + "</button></div>";
      }
      if (ym.installOpen) body += manualInstallHtml(ym);
    } else if (!L.running) {
      body = '<div class="ym-local-row"><span class="ym-local-text">' + esc(PR.t("已安装，没有运行。")) + "</span>" +
        '<button class="btn sm line" type="button" data-ym-act="start"' + (busy ? " disabled" : "") + ">" +
        (busy === "start" ? '<span class="spin"></span> ' + esc(PR.t("启动中…")) : esc(PR.t("启动"))) + "</button>" +
        (ym.form.autostart ? '<span class="hint ym-local-note">' + esc(PR.t("翻译需要时会自动启动，空闲 10 分钟自动停止")) + "</span>" : "") +
        "</div>";
    } else {
      const url = L.url || ("http://127.0.0.1:" + (L.port || 18800));
      body = '<div class="ym-local-row"><span class="ym-local-text"><i class="ok-dot" aria-hidden="true"></i> ' + esc(PR.t("运行中（{url}）", { url })) + "</span>" +
        (L.ours
          ? '<button class="btn sm line" type="button" data-ym-act="stop"' + (busy ? " disabled" : "") + ">" +
            (busy === "stop" ? '<span class="spin"></span> ' + esc(PR.t("停止中…")) : esc(PR.t("停止"))) + "</button>"
          : '<span class="hint ym-local-note">' + esc(PR.t("不是研墨启动的，研墨不会停止它")) + "</span>") +
        "</div>";
    }

    if (L.installed && state !== "running" && I && I.incomplete) {
      const incMsg = I.error || PR.t("上次安装没装完。");
      body += '<div class="ym-incomplete"><p class="ym-msg bad" role="alert">' + esc(incMsg) + "</p>" +
        (supported
          ? '<button class="btn sm accent" type="button" data-ym-act="install"' + (busy ? " disabled" : "") + ">" +
            (busy === "install" ? '<span class="spin"></span> ' : "") + esc(PR.t("继续安装")) + "</button>"
          : "") +
        "</div>";
    }
    if (ym.installDone && state !== "running") {
      const doneText = esc(PR.t("MinerU 装好了。")) +
        (!ym.form.enabled ? " " + esc(PR.t("打开最上面的开关，翻译和整理原文时就会用它。")) : "");
      body += '<p class="ym-msg ok" role="status">' + doneText + "</p>";
    }
    if (ym.localError) body += '<p class="ym-msg bad" role="alert">' + esc(ym.localError) + "</p>";
    return body;
  }

  function serviceRowHtml(row, i, ym) {
    const bad = !!(row.url.trim() && !validUrl(row.url));
    const res = ym.tests[i];
    const testing = !!ym.testing[i];
    const delIcon = PR.icon ? PR.icon("x", "sm") : "×";
    return '<div class="ym-svc" data-ym-idx="' + i + '"><div class="ym-svc-row">' +
      '<input class="input ym-svc-url' + (bad ? " invalid" : "") + '" type="text" data-ym-svc="url" data-ym-idx="' + i + '" value="' + esc(row.url) +
      '" placeholder="http://127.0.0.1:18800" spellcheck="false" autocomplete="off" aria-label="' + esc(PR.t("服务地址")) + '">' +
      '<label class="ym-svc-local"><input type="checkbox" data-ym-svc="local" data-ym-idx="' + i + '"' + (row.local ? " checked" : "") + "><span>" + esc(PR.t("本地")) + "</span></label>" +
      '<input class="input ym-svc-key" type="password" data-ym-svc="key" data-ym-idx="' + i + '" value="' + esc(row.key) +
      '" placeholder="' + esc(PR.t("Key（可空）")) + '" spellcheck="false" autocomplete="off" aria-label="' + esc(PR.t("Key（可空）")) + '">' +
      '<button class="btn sm line ym-svc-test" type="button" data-ym-act="test" data-ym-idx="' + i + '"' + (testing ? " disabled" : "") + ">" +
      (testing ? '<span class="spin"></span> ' + esc(PR.t("测试中…")) : esc(PR.t("测试"))) + "</button>" +
      '<button class="btn sm icon ym-svc-del" type="button" data-ym-act="del" data-ym-idx="' + i + '" aria-label="' + esc(PR.t("删除")) + '" title="' + esc(PR.t("删除")) + '">' + delIcon + "</button>" +
      "</div>" +
      '<p class="ym-msg bad ym-svc-err" data-ym-err="' + i + '" role="alert"' + (bad ? "" : " hidden") + ">" + (bad ? esc(PR.t("地址要以 http:// 或 https:// 开头")) : "") + "</p>" +
      '<p class="ym-msg ' + (res ? (res.ok ? "ok" : "bad") : "") + ' ym-svc-res" data-ym-res="' + i + '" role="' + (res && !res.ok ? "alert" : "status") + '"' + (res ? "" : " hidden") + ">" +
      (res ? esc(formatTestResult(res)) : "") + "</p></div>";
  }

  /* ---------- 设置 → PDF 解析 ---------- */
  const T = PR.settingsTabs;
  if (T && PR.$("#settingsDlg") && available()) {
    const S = () => PR.settingsState;
    const dlg = () => PR.$("#settingsDlg");
    const isVisible = () => S().tab === "mineru" && dlg() && dlg().classList && dlg().classList.contains("open");
    const redraw = () => { if (isVisible()) PR.settingsRender(); };
    const queryAll = (sel, root) => (PR.$$ ? PR.$$(sel, root) : root && root.querySelectorAll ? Array.from(root.querySelectorAll(sel)) : []);

    let pollTimer = null;
    function stopPoll() {
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    }

    function localSig(ym) {
      const L = ym.local || {};
      const I = ym.install || {};
      return JSON.stringify([
        L.installed || "", !!L.running, !!L.ours, L.port || 0,
        !!I.supported, I.state || "", I.step || "", I.index || 0, I.line || "", I.error || "", !!I.incomplete, !!I.has_uv, I.downloaded || 0,
        ym.localBusy || "", ym.localError || "", !!ym.installDone,
      ]);
    }

    function updateLocal(s) {
      if (!isVisible() || !s.ym) return;
      const box = dlg().querySelector && dlg().querySelector("[data-ym-local-box]");
      if (box) { box.innerHTML = localHtml(s.ym); return; }
      T.mineru.sync(s, dlg());
      redraw();
    }

    async function onInstallDone(s, cfg) {
      stopPoll();
      T.mineru.sync(s, dlg());
      const wasDirty = T.mineru.dirty(s);
      try {
        const d = await PR.api("/api/yanmo/mineru");
        if (!s.ym || s.ym.cfg !== cfg) return;
        const fresh = normalize(d && d.settings);
        if (d && d.local) s.ym.local = d.local;
        if (d && "install" in d) s.ym.install = d.install;
        if (!wasDirty) {
          s.ym.form = fresh;
          s.ym.orig = JSON.stringify(fresh);
          s.ym.tests = fresh.services.map(() => null);
          s.ym.testing = fresh.services.map(() => false);
        } else if (!s.ym.form.services.some((r) => isLocalUrl(r.url))) {
          const added = fresh.services.find((r) => isLocalUrl(r.url));
          if (added) {
            s.ym.form.services.push({ url: added.url, local: !!added.local, key: added.key || "" });
            s.ym.tests.push(null);
            s.ym.testing.push(false);
          }
        }
        s.ym.installDone = true;
        s.ym.installOpen = false;
      } catch (err) {
        if (s.ym && s.ym.cfg === cfg) s.ym.localError = err.message;
      }
      redraw();
    }

    async function pollOnce(s, cfg) {
      pollTimer = null;
      if (!isVisible() || !s.ym || s.ym.cfg !== cfg) return;
      const prevState = s.ym.install && s.ym.install.state;
      const prevSig = localSig(s.ym);
      try {
        const r = await PR.api("/api/yanmo/mineru/install");
        if (!isVisible() || !s.ym || s.ym.cfg !== cfg) return;
        if (r && "install" in r) s.ym.install = r.install;
        if (r && r.local) s.ym.local = r.local;
        if (prevState === "running" && s.ym.install && s.ym.install.state === "done") {
          await onInstallDone(s, cfg);
          return;
        }
        if (localSig(s.ym) !== prevSig) updateLocal(s);
      } catch (_) {
        // 轮询偶发失败不报错，下一次继续
      }
      if (isVisible() && s.ym && s.ym.cfg === cfg && s.ym.install && s.ym.install.state === "running") {
        schedulePoll(s);
      }
    }

    function schedulePoll(s) {
      stopPoll();
      if (!isVisible() || !s.ym || !s.ym.install || s.ym.install.state !== "running") return;
      const cfg = s.ym.cfg;
      pollTimer = setTimeout(() => pollOnce(s, cfg), POLL_MS);
    }

    async function load(s) {
      if (s.ymLoading) return;
      s.ymLoading = true;
      const cfg = s.cfg;
      try {
        const d = await PR.api("/api/yanmo/mineru");
        const form = normalize(d && d.settings);
        s.ym = {
          cfg, form, orig: JSON.stringify(form),
          local: (d && d.local) || {},
          install: d && "install" in d ? d.install : null,
          installOpen: false, installDone: false, localBusy: "", localError: "",
          tests: form.services.map(() => null),
          testing: form.services.map(() => false),
        };
      } catch (err) {
        s.ym = { cfg, error: err.message };
      } finally {
        s.ymLoading = false;
        redraw();
        if (s.ym && s.ym.install && s.ym.install.state === "running") schedulePoll(s);
      }
    }

    async function recheckLocal(s) {
      if (!s.ym || s.ym.localBusy) return;
      T.mineru.sync(s, dlg());
      const cfg = s.ym.cfg;
      s.ym.localBusy = "recheck";
      s.ym.localError = "";
      redraw();
      try {
        const d = await PR.api("/api/yanmo/mineru");
        if (s.ym && s.ym.cfg === cfg) {
          s.ym.local = (d && d.local) || {};
          if (d && "install" in d) s.ym.install = d.install;
          if (s.ym.local.installed) s.ym.installOpen = false;
        }
      } catch (err) {
        if (s.ym && s.ym.cfg === cfg) s.ym.localError = err.message;
      } finally {
        if (s.ym && s.ym.cfg === cfg) {
          s.ym.localBusy = "";
          redraw();
          if (s.ym.install && s.ym.install.state === "running") schedulePoll(s);
        }
      }
    }

    async function controlLocal(s, action) {
      if (!s.ym || s.ym.localBusy) return;
      T.mineru.sync(s, dlg());
      const cfg = s.ym.cfg;
      s.ym.localBusy = action;
      s.ym.localError = "";
      redraw();
      try {
        const r = await PR.api("/api/yanmo/mineru/local/" + action, { method: "POST" });
        if (s.ym && s.ym.cfg === cfg) s.ym.local = r && r.local ? r.local : (r || {});
      } catch (err) {
        if (s.ym && s.ym.cfg === cfg) s.ym.localError = err.message;
      } finally {
        if (s.ym && s.ym.cfg === cfg) { s.ym.localBusy = ""; redraw(); }
      }
    }

    async function startInstall(s, btn) {
      if (!s.ym || s.ym.localBusy) return;
      const ok = !PR.confirm || await PR.confirm({
        title: PR.t("开始安装 MinerU？"),
        body: PR.t("要下载约 2.5 GB。装的时候可以照常用研墨，也可以关掉设置。"),
        ok: PR.t("开始安装"),
        at: btn,
      });
      if (!ok) return;
      T.mineru.sync(s, dlg());
      const cfg = s.ym.cfg;
      s.ym.localBusy = "install";
      s.ym.localError = "";
      s.ym.installDone = false;
      updateLocal(s);
      try {
        const r = await PR.api("/api/yanmo/mineru/local/install", { method: "POST" });
        if (s.ym && s.ym.cfg === cfg) {
          if (r && "install" in r) s.ym.install = r.install;
          if (r && r.local) s.ym.local = r.local;
        }
      } catch (err) {
        if (s.ym && s.ym.cfg === cfg) s.ym.localError = err.message;
      } finally {
        if (s.ym && s.ym.cfg === cfg) {
          s.ym.localBusy = "";
          if (s.ym.install && s.ym.install.state === "done") {
            await onInstallDone(s, cfg);
          } else {
            updateLocal(s);
            if (s.ym.install && s.ym.install.state === "running") schedulePoll(s);
          }
        }
      }
    }

    async function cancelInstall(s, btn) {
      if (!s.ym || s.ym.localBusy) return;
      const ok = !PR.confirm || await PR.confirm({
        title: PR.t("取消安装？"),
        body: PR.t("已经下好的部分会留着，下次接着装。"),
        ok: PR.t("取消安装"),
        at: btn,
      });
      if (!ok) return;
      T.mineru.sync(s, dlg());
      const cfg = s.ym.cfg;
      s.ym.localBusy = "install-cancel";
      s.ym.localError = "";
      updateLocal(s);
      try {
        const r = await PR.api("/api/yanmo/mineru/local/install/cancel", { method: "POST" });
        if (s.ym && s.ym.cfg === cfg) {
          if (r && "install" in r) s.ym.install = r.install;
          if (r && r.local) s.ym.local = r.local;
        }
      } catch (err) {
        if (s.ym && s.ym.cfg === cfg) s.ym.localError = err.message;
      } finally {
        if (s.ym && s.ym.cfg === cfg) {
          s.ym.localBusy = "";
          stopPoll();
          updateLocal(s);
        }
      }
    }

    async function testService(s, idx) {
      if (!s.ym || !s.ym.form) return;
      T.mineru.sync(s, dlg());
      const row = s.ym.form.services[idx];
      if (!row || s.ym.testing[idx]) return;
      if (!validUrl(row.url)) {
        // 非空且格式不对时，输入框下方已有错误提示，不再重复显示一条测试结果
        s.ym.tests[idx] = row.url.trim() ? null : { ok: false, error: PR.t("地址要以 http:// 或 https:// 开头") };
        redraw();
        return;
      }
      const cfg = s.ym.cfg;
      const service = { url: row.url.trim(), local: !!row.local, key: row.key || "" };
      s.ym.testing[idx] = true;
      s.ym.tests[idx] = null;
      redraw();
      try {
        const r = await PR.api("/api/yanmo/mineru/test", { method: "POST", body: { service } });
        if (s.ym && s.ym.cfg === cfg) {
          const cur = s.ym.form.services.indexOf(row);
          if (cur >= 0) s.ym.tests[cur] = r || { ok: false, error: PR.t("连接失败") };
        }
      } catch (err) {
        if (s.ym && s.ym.cfg === cfg) {
          const cur = s.ym.form.services.indexOf(row);
          if (cur >= 0) s.ym.tests[cur] = { ok: false, error: err.message };
        }
      } finally {
        if (s.ym && s.ym.cfg === cfg) {
          const cur = s.ym.form.services.indexOf(row);
          if (cur >= 0) s.ym.testing[cur] = false;
          redraw();
        }
      }
    }

    T.mineru = {
      render(s) {
        if (!s.ym || s.ym.cfg !== s.cfg) { stopPoll(); load(s); return '<p class="hint">' + esc(PR.t("正在读取…")) + "</p>"; }
        if (s.ym.error) { stopPoll(); return '<p class="ym-msg bad">' + esc(s.ym.error) + "</p>"; }
        if (s.ym.install && s.ym.install.state === "running") schedulePoll(s);
        else stopPoll();
        const f = s.ym.form;
        return '<label class="switch-row big"><span><b>' + esc(PR.t("用 MinerU 解析 PDF 版面")) + "</b><small>" +
          esc(PR.t("开启后，翻译和整理原文前先用 MinerU 识别段落、公式、表格和图，模型只翻文字，公式表格更准、更省 token。MinerU 用不了时自动改用内置流程。")) +
          '</small></span><input type="checkbox" class="switch" data-ym="enabled"' + (f.enabled ? " checked" : "") + "></label>" +
          '<h4 class="set-h">' + esc(PR.t("本机 MinerU")) + '</h4><div class="settings-sec ym-local-sec">' +
          '<div class="ym-local-box" data-ym-local-box>' + localHtml(s.ym) + "</div>" +
          '<label class="check ym-autostart"><input type="checkbox" data-ym="autostart"' + (f.autostart ? " checked" : "") + "><span>" + esc(PR.t("需要时自动启动本机 MinerU")) + "</span></label></div>" +
          '<h4 class="set-h">' + esc(PR.t("解析档位")) + '</h4><div class="settings-sec"><label class="field">' +
          '<select class="input ym-tier" data-ym="tier" aria-label="' + esc(PR.t("解析档位")) + '">' + opt(TIERS(), f.tier) + "</select>" +
          '<span class="hint ym-tier-note">' + esc(PR.t("高精度需要 MinerU 服务启动时开启，没开会自动用标准。")) + "</span></label></div>" +
          '<h4 class="set-h">' + esc(PR.t("服务地址")) + '</h4><div class="settings-sec">' +
          '<p class="hint ym-svc-note">' + esc(PR.t("按顺序尝试，前一个连不上就用下一个。勾了“本地”的服务才会用来解析标成“仅本地”的论文——只有服务真的在你自己的电脑或自己的主机上时才勾。")) + "</p>" +
          '<div class="ym-svc-list">' + f.services.map((row, i) => serviceRowHtml(row, i, s.ym)).join("") + "</div>" +
          '<div class="ym-svc-foot"><button class="btn sm line" type="button" data-ym-act="add">' + esc(PR.t("添加地址")) + "</button></div></div>";
      },
      sync(s, d) {
        if (!s.ym || !s.ym.form || !d) return;
        const f = s.ym.form;
        const q = (sel) => (d.querySelector ? d.querySelector(sel) : null);
        const en = q('[data-ym="enabled"]');
        if (en) f.enabled = !!en.checked;
        const auto = q('[data-ym="autostart"]');
        if (auto) f.autostart = !!auto.checked;
        const tier = q('[data-ym="tier"]');
        if (tier) f.tier = tier.value;
        queryAll("[data-ym-svc]", d).forEach((el) => {
          const i = Number(el.dataset && el.dataset.ymIdx);
          const k = el.dataset && el.dataset.ymSvc;
          const row = f.services[i];
          if (!row || !k) return;
          if (k === "local") {
            row.local = !!el.checked;
          } else {
            const next = String(el.value || "");
            if (row[k] !== next) {
              row[k] = next;
              s.ym.tests[i] = null;
              const resEl = q('[data-ym-res="' + i + '"]');
              if (resEl) { resEl.hidden = true; resEl.textContent = ""; }
            }
            if (k === "url") {
              const bad = !!(next.trim() && !validUrl(next));
              if (el.classList && el.classList.toggle) el.classList.toggle("invalid", bad);
              const errEl = q('[data-ym-err="' + i + '"]');
              if (errEl) {
                errEl.hidden = !bad;
                errEl.textContent = bad ? PR.t("地址要以 http:// 或 https:// 开头") : "";
              }
            }
          }
        });
      },
      async click(e, s) {
        if (!s.ym || !s.ym.form) return false;
        const cp = e.target.closest("[data-ym-copy]");
        if (cp) {
          const cmds = installCmds(!!(s.ym.install && s.ym.install.has_uv));
          const cmd = cmds[Number(cp.dataset.ymCopy)];
          if (!cmd) return false;
          try { await navigator.clipboard.writeText(cmd); PR.toast && PR.toast(esc(PR.t("已复制"))); }
          catch (err) { PR.toast && PR.toast(esc(err.message)); }
          return false;
        }
        const act = e.target.closest("[data-ym-act]");
        if (!act) return false;
        const name = act.dataset.ymAct;
        if (name === "toggle-install") {
          T.mineru.sync(s, dlg());
          s.ym.installOpen = !s.ym.installOpen;
          return true;
        }
        if (name === "recheck") { await recheckLocal(s); return false; }
        if (name === "start" || name === "stop") { await controlLocal(s, name); return false; }
        if (name === "install") { await startInstall(s, act); return false; }
        if (name === "install-cancel") { await cancelInstall(s, act); return false; }
        if (name === "add") {
          T.mineru.sync(s, dlg());
          s.ym.form.services.push({ url: "", local: false, key: "" });
          s.ym.tests.push(null);
          s.ym.testing.push(false);
          return true;
        }
        if (name === "del") {
          T.mineru.sync(s, dlg());
          const idx = Number(act.dataset.ymIdx);
          if (idx >= 0 && idx < s.ym.form.services.length) {
            s.ym.form.services.splice(idx, 1);
            s.ym.tests.splice(idx, 1);
            s.ym.testing.splice(idx, 1);
          }
          return true;
        }
        if (name === "test") {
          await testService(s, Number(act.dataset.ymIdx));
          return false;
        }
        return false;
      },
      change(e, s) {
        if (!s.ym || !s.ym.form) return false;
        T.mineru.sync(s, dlg());
        const key = e.target && e.target.dataset && e.target.dataset.ym;
        return key === "autostart" || (key === "enabled" && !!s.ym.installDone);
      },
      dirty(s) {
        return !!(s.ym && s.ym.form && s.ym.cfg === s.cfg && JSON.stringify(s.ym.form) !== s.ym.orig);
      },
    };

    const before = PR.yanmoSettingsSave;
    PR.yanmoSettingsSave = async function (s) {
      if (before) await before(s);
      if (!s.ym || !s.ym.form || s.ym.cfg !== s.cfg || JSON.stringify(s.ym.form) === s.ym.orig) return;
      const bad = s.ym.form.services.find((r) => r.url.trim() && !validUrl(r.url));
      if (bad) {
        if (s.tab !== "mineru") s.tab = "mineru";
        PR.settingsRender();
        throw new Error(PR.t("服务地址要以 http:// 或 https:// 开头"));
      }
      const body = {
        enabled: !!s.ym.form.enabled,
        tier: s.ym.form.tier,
        autostart: !!s.ym.form.autostart,
        services: s.ym.form.services
          .filter((r) => r.url.trim())
          .map((r) => ({ url: r.url.trim(), local: !!r.local, key: r.key || "" })),
      };
      try {
        const d = await PR.api("/api/yanmo/mineru", { method: "POST", body });
        const next = normalize(d && d.settings ? d.settings : body);
        s.ym.form = next;
        s.ym.orig = JSON.stringify(next);
        if (d && d.local) s.ym.local = d.local;
        if (d && "install" in d) s.ym.install = d.install;
        s.ym.tests = next.services.map(() => null);
        s.ym.testing = next.services.map(() => false);
      } catch (err) {
        if (s.tab !== "mineru") { s.tab = "mineru"; PR.settingsRender(); }
        throw err;
      }
    };
  }

  PR.yanmoMineru = { available, validUrl, normalize, formatTestResult, installCmds, INSTALL_CMDS: installCmds(true) };
})(window.PR);
