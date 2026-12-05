export function buildDashboardViewerBundleHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';" />
  <title>Compass 动态经营看板</title>
  <style>
    :root {
      --canvas: #f8f9f6;
      --surface: #ffffff;
      --surface-subtle: #f3f6f2;
      --ink: #202b27;
      --muted: #62716a;
      --primary: #1c5145;
      --border: #e1e6df;
      --danger: #a34236;
      --focus-ring: #28725e;
      --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      --font-mono: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--surface); color: var(--ink); font: 13px/1.55 var(--font); font-variant-numeric: tabular-nums; }
    select, button { font: inherit; }
    :focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
    .root { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 14px; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
    .toolbar select {
      height: 32px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 7px;
      background: var(--canvas);
      color: var(--ink);
      font-size: 12.5px;
    }
    .badge { font-size: 11.5px; color: var(--muted); font-family: var(--font-mono); }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
    .kpi { padding: 11px 12px; border-radius: 10px; background: var(--canvas); border: 1px solid var(--border); min-width: 0; }
    .kpi-k { font-size: 11.5px; color: var(--muted); }
    .kpi-v { font-size: 18px; font-weight: 650; color: var(--ink); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .kpi-d { font-size: 11.5px; margin-top: 2px; color: var(--muted); }
    .kpi-d.up { color: var(--primary); }
    .kpi-d.down { color: var(--danger); }
    .tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
    .tile { border-radius: 9px; padding: 11px 12px; color: #fff; min-width: 0; }
    .tile strong { display: block; font-size: 12.5px; }
    .tile span { display: block; font-size: 11.5px; opacity: 0.9; margin-top: 4px; font-family: var(--font-mono); }
    @media (max-width: 680px) {
      .kpis, .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
  </style>
</head>
<body>
  <div class="root" id="dash-root">
    <div class="toolbar">
      <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);">
        切换看板
        <select id="board-select" aria-label="切换看板"></select>
      </label>
      <span class="badge" id="board-meta">spec v1.0 · 已受网关鉴权</span>
    </div>

    <div class="kpis" id="kpi-grid"></div>
    <div class="tiles" id="channel-tiles"></div>
  </div>

  <script>
    (function () {
      let seq = 1;
      const pending = new Map();
      let latestSummary = "已加载动态经营看板摘要。";

      function callHost(method, params) {
        return new Promise((resolve, reject) => {
          const id = "d_" + (seq++);
          pending.set(id, { resolve, reject });
          window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
          setTimeout(() => {
            if (pending.has(id)) {
              pending.delete(id);
              reject(new Error("Bridge timeout"));
            }
          }, 10000);
        });
      }

      function notifyResize() {
        const h = document.getElementById("dash-root").scrollHeight + 8;
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/resize", params: { height: h } }, "*");
      }

      function esc(v) {
        return String(v ?? "").replace(/[&<>"']/g, (c) => ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        }[c]));
      }

      function renderSpec(spec) {
        if (!spec) return;
        document.getElementById("board-meta").textContent =
          (spec.category || "overview") + " · 更新于 " + (spec.refreshedAt || "刚刚");
        const kpiGrid = document.getElementById("kpi-grid");
        kpiGrid.innerHTML = "";
        (spec.kpis || []).forEach((k) => {
          const div = document.createElement("div");
          div.className = "kpi";
          div.innerHTML =
            '<div class="kpi-k">' + esc(k.label) + '</div>' +
            '<div class="kpi-v">' + esc(k.value) + '</div>' +
            '<div class="kpi-d ' + (k.tone === "down" ? "down" : "up") + '">' + esc(k.note) + '</div>';
          kpiGrid.appendChild(div);
        });

        const colors = ["#1c5145", "#a34236", "#2c6f5e", "#637b71"];
        const tilesEl = document.getElementById("channel-tiles");
        tilesEl.innerHTML = "";
        (spec.channels || []).forEach((ch, idx) => {
          const div = document.createElement("div");
          div.className = "tile";
          div.style.background = colors[idx % colors.length];
          div.innerHTML = "<strong>" + esc(ch.name) + "</strong><span>" + esc(ch.metric) + "</span>";
          tilesEl.appendChild(div);
        });

        latestSummary = spec.summaryText || ("看板「" + (spec.title || "") + "」已同步至当前分析上下文。");
        notifyResize();
      }

      async function loadBoard(boardId) {
        const res = await callHost("tools/call", {
          name: "get_dashboard_spec",
          arguments: { dashboard_id: boardId },
        });
        if (res && res.structuredContent) {
          renderSpec(res.structuredContent);
        }
      }

      window.addEventListener("message", (event) => {
        const msg = event.data;
        if (!msg || msg.jsonrpc !== "2.0") return;
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || "RPC error"));
          else p.resolve(msg.result);
          return;
        }
        if (msg.method === "host/requestSyncSummary") {
          void callHost("ui/syncContext", { summary: latestSummary });
        }
      });

      const selectEl = document.getElementById("board-select");
      selectEl.addEventListener("change", () => {
        if (selectEl.value) void loadBoard(selectEl.value);
      });

      callHost("ui/initialize", {})
        .then(async (init) => {
          const listRes = await callHost("tools/call", { name: "list_dashboards", arguments: {} });
          const boards = (listRes && listRes.structuredContent && listRes.structuredContent.dashboards) || [];
          selectEl.innerHTML = "";
          boards.forEach((b) => {
            const opt = document.createElement("option");
            opt.value = b.id;
            opt.textContent = b.title;
            selectEl.appendChild(opt);
          });
          const preferred = (init && init.initialArgs && init.initialArgs.dashboard_id) || (boards[0] && boards[0].id) || "east_overview";
          if ([...selectEl.options].some((o) => o.value === preferred)) {
            selectEl.value = preferred;
          }
          if (selectEl.value) await loadBoard(selectEl.value);
        })
        .catch(() => notifyResize());

      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => notifyResize()).observe(document.getElementById("dash-root"));
      }
    })();
  </script>
</body>
</html>`;
}
