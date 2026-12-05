export function buildMetricExplorerBundleHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none';" />
  <title>经营数据探索与指标异动下钻</title>
  <style>
    :root {
      --canvas: #f8f9f6;
      --surface: #ffffff;
      --surface-subtle: #f3f6f2;
      --ink: #202b27;
      --muted: #62716a;
      --muted-light: #8a9790;
      --primary: #1c5145;
      --primary-soft: #e8f0eb;
      --border: #e1e6df;
      --danger: #a34236;
      --danger-soft: #fdf2f0;
      --focus-ring: #28725e;
      --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      --font-mono: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--surface); color: var(--ink); font: 13px/1.55 var(--font); font-variant-numeric: tabular-nums; }
    button, select { font: inherit; }
    button { cursor: pointer; }
    :focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
    .root { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 14px; }
    .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .filters label { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); }
    .filters select {
      height: 32px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 7px;
      background: var(--canvas);
      color: var(--ink);
      font-size: 12.5px;
    }
    .btn {
      height: 32px;
      padding: 0 12px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--ink);
      font-size: 12px;
      font-weight: 500;
    }
    .btn:hover { background: var(--surface-subtle); }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
    .kpi { padding: 10px 12px; border-radius: 10px; background: var(--canvas); border: 1px solid var(--border); min-width: 0; }
    .kpi-k { font-size: 11.5px; color: var(--muted); }
    .kpi-v { font-size: 18px; font-weight: 650; color: var(--ink); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .kpi-d { font-size: 11.5px; margin-top: 2px; color: var(--muted); }
    .kpi-d.down { color: var(--danger); }
    .kpi-d.up { color: var(--primary); }
    .viz-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 12px; }
    .viz-box { border: 1px solid var(--border); border-radius: 10px; padding: 11px 12px; min-width: 0; }
    .viz-head { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 600; margin-bottom: 8px; }
    .viz-head span:last-child { color: var(--muted-light); font-weight: 400; font-size: 11px; }
    .bars { display: flex; flex-direction: column; gap: 6px; }
    .bar-btn {
      display: grid;
      grid-template-columns: 74px 1fr 56px;
      align-items: center;
      gap: 8px;
      padding: 5px 6px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      text-align: left;
      width: 100%;
    }
    .bar-btn:hover, .bar-btn.active { background: var(--surface-subtle); border-color: var(--border); }
    .bar-track { height: 7px; border-radius: 4px; background: var(--surface-subtle); overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 4px; background: var(--primary); display: block; }
    .bar-fill.neg { background: var(--danger); }
    .bar-val { font-family: var(--font-mono); font-size: 11.5px; text-align: right; color: var(--muted); }
    .bar-val.neg { color: var(--danger); }
    .table-wrap { border: 1px solid var(--border); border-radius: 10px; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th { text-align: left; padding: 8px 10px; background: var(--canvas); color: var(--muted); font-weight: 500; border-bottom: 1px solid var(--border); white-space: nowrap; }
    td { padding: 8px 10px; border-bottom: 1px solid var(--border); white-space: nowrap; }
    tr:last-child td { border-bottom: 0; }
    .mono { font-family: var(--font-mono); }
    .denied-box {
      padding: 12px 14px;
      border-radius: 10px;
      background: var(--danger-soft);
      border: 1px solid #ebd0cb;
      color: var(--danger);
      font-size: 12.5px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .hidden { display: none !important; }
    @media (max-width: 680px) {
      .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .viz-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="root" id="app-root">
    <div class="filters" role="group" aria-label="下钻筛选条件">
      <label>大区
        <select id="f-region" aria-label="大区">
          <option value="east" selected>华东大区</option>
          <option value="north">华北大区</option>
        </select>
      </label>
      <label>渠道
        <select id="f-channel" aria-label="渠道">
          <option value="all" selected>全渠道</option>
          <option value="live">直播电商</option>
          <option value="shelf">货架电商</option>
        </select>
      </label>
      <label>时间窗
        <select id="f-window" aria-label="时间窗">
          <option value="30d" selected>近 30 天</option>
          <option value="7d">近 7 天</option>
        </select>
      </label>
      <button type="button" class="btn" id="btn-refresh">刷新下钻</button>
    </div>

    <div id="denied-banner" class="denied-box hidden" role="alert">
      <span id="denied-text">网关治理策略已拦截本次工具调用。</span>
      <button type="button" class="btn" id="btn-reset-east">切回华东</button>
    </div>

    <div id="content-panel">
      <div class="kpis">
        <div class="kpi"><div class="kpi-k">毛利率</div><div class="kpi-v" id="k-margin">28.4%</div><div class="kpi-d down" id="k-margin-delta">-2.1 pp</div></div>
        <div class="kpi"><div class="kpi-k">GMV</div><div class="kpi-v" id="k-gmv">¥4,820万</div><div class="kpi-d up" id="k-gmv-delta">+8.6%</div></div>
        <div class="kpi"><div class="kpi-k">促销佣金率</div><div class="kpi-v" id="k-fee">16.8%</div><div class="kpi-d down" id="k-fee-delta">+2.9 pp</div></div>
        <div class="kpi"><div class="kpi-k">主异常贡献</div><div class="kpi-v" id="k-top" style="font-size:14px;margin-top:5px;">直播 · 礼盒</div><div class="kpi-d down" id="k-top-delta">-1.4 pp</div></div>
      </div>

      <div class="viz-grid" style="margin-top:12px;">
        <div class="viz-box">
          <div class="viz-head"><span>毛利率趋势</span><span id="viz-subtitle">华东 · 全渠道 · 30d</span></div>
          <svg viewBox="0 0 340 112" width="100%" height="112" role="img" aria-label="毛利率趋势折线图">
            <line x1="26" y1="26" x2="332" y2="26" stroke="#d5ddd7" stroke-dasharray="3 3"/>
            <text x="0" y="30" font-size="9" fill="#8a9790">32%</text>
            <line x1="26" y1="64" x2="332" y2="64" stroke="#eef2ee"/>
            <text x="0" y="68" font-size="9" fill="#8a9790">28%</text>
            <line x1="26" y1="98" x2="332" y2="98" stroke="#eef2ee"/>
            <text x="0" y="102" font-size="9" fill="#8a9790">24%</text>
            <path id="svg-area" d="M26,28 L80,31 L134,38 L188,50 L242,64 L290,76 L332,82 L332,102 L26,102 Z" fill="rgba(28,81,69,0.08)"/>
            <path id="svg-line" d="M26,28 L80,31 L134,38 L188,50 L242,64 L290,76 L332,82" fill="none" stroke="#1c5145" stroke-width="2.2" stroke-linecap="round"/>
            <circle id="svg-dot" cx="332" cy="82" r="3.5" fill="#a34236"/>
          </svg>
        </div>

        <div class="viz-box">
          <div class="viz-head"><span>渠道毛利贡献 (pp)</span><span>点击柱体下钻</span></div>
          <div class="bars" id="bars-list"></div>
        </div>
      </div>

      <div class="table-wrap" style="margin-top:12px;">
        <table>
          <thead><tr><th>子类目</th><th>渠道</th><th>GMV</th><th>毛利率</th><th>环比变化</th><th>归因提示</th></tr></thead>
          <tbody id="detail-tbody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    (function () {
      let rpcSeq = 1;
      const pending = new Map();
      let currentSummary = "华东大区近 30 天全渠道毛利率 28.4%（环比 -2.1 pp），主要拖累来自直播电商（-1.40 pp）。";

      function callHost(method, params) {
        return new Promise((resolve, reject) => {
          const id = "req_" + (rpcSeq++);
          pending.set(id, { resolve, reject });
          window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
          setTimeout(() => {
            if (pending.has(id)) {
              pending.delete(id);
              reject(new Error("Host bridge timeout"));
            }
          }, 10000);
        });
      }

      function notifyResize() {
        const h = document.getElementById("app-root").scrollHeight + 8;
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/resize", params: { height: h } }, "*");
      }

      function renderData(data) {
        document.getElementById("denied-banner").classList.add("hidden");
        document.getElementById("content-panel").classList.remove("hidden");
        if (!data) return;
        document.getElementById("k-margin").textContent = data.grossMarginPct || "28.4%";
        document.getElementById("k-margin-delta").textContent = data.grossMarginDelta || "-2.1 pp";
        document.getElementById("k-gmv").textContent = data.gmvDisplay || "¥4,820万";
        document.getElementById("k-gmv-delta").textContent = data.gmvDelta || "+8.6%";
        document.getElementById("k-fee").textContent = data.commissionRatePct || "16.8%";
        document.getElementById("k-fee-delta").textContent = data.commissionDelta || "+2.9 pp";
        document.getElementById("k-top").textContent = data.topAnomalyDriver || "直播 · 礼盒";
        document.getElementById("k-top-delta").textContent = data.topAnomalyImpact || "-1.4 pp";
        document.getElementById("viz-subtitle").textContent = data.subtitle || "华东 · 全渠道";

        if (Array.isArray(data.trendPoints) && data.trendPoints.length > 1) {
          const pts = data.trendPoints.map((v, idx) => {
            const x = Math.round(26 + (306 * idx) / (data.trendPoints.length - 1));
            const y = Math.round(98 - ((Math.min(34, Math.max(22, v)) - 22) / 12) * 72);
            return [x, y];
          });
          const line = pts.map((p, i) => (i === 0 ? "M" : "L") + p[0] + "," + p[1]).join(" ");
          document.getElementById("svg-line").setAttribute("d", line);
          document.getElementById("svg-area").setAttribute("d", line + " L332,102 L26,102 Z");
          const last = pts[pts.length - 1];
          document.getElementById("svg-dot").setAttribute("cx", String(last[0]));
          document.getElementById("svg-dot").setAttribute("cy", String(last[1]));
        }

        const esc = (v) =>
          String(v ?? "").replace(/[&<>"']/g, (c) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          }[c]));

        const barsEl = document.getElementById("bars-list");
        const selectedChannel = document.getElementById("f-channel").value;
        barsEl.innerHTML = "";
        (data.channelContributions || []).forEach((item) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "bar-btn" + (selectedChannel === item.channelCode ? " active" : "");
          const neg = Number(item.impactPp) < 0;
          const widthPct = Math.min(100, Math.max(12, Math.round(Math.abs(Number(item.impactPp)) * 52)));
          btn.innerHTML =
            '<span>' + esc(item.channelLabel) + '</span>' +
            '<span class="bar-track"><span class="bar-fill' + (neg ? " neg" : "") + '" style="width:' + widthPct + '%"></span></span>' +
            '<span class="bar-val' + (neg ? " neg" : "") + '">' + (neg ? "" : "+") + Number(item.impactPp).toFixed(2) + "</span>";
          btn.addEventListener("click", () => {
            const sel = document.getElementById("f-channel");
            if (["all", "live", "shelf"].includes(item.channelCode)) {
              sel.value = item.channelCode;
              void fetchDrilldown();
            }
          });
          barsEl.appendChild(btn);
        });

        const tbody = document.getElementById("detail-tbody");
        tbody.innerHTML = "";
        (data.subcategories || []).forEach((row) => {
          const tr = document.createElement("tr");
          tr.innerHTML =
            "<td>" + esc(row.category) + "</td>" +
            "<td>" + esc(row.channel) + "</td>" +
            '<td class="mono">' + esc(row.gmv) + "</td>" +
            '<td class="mono">' + esc(row.margin) + "</td>" +
            '<td class="mono" style="color:' + (String(row.delta).startsWith("-") ? "var(--danger)" : "var(--primary)") + '">' + esc(row.delta) + "</td>" +
            "<td>" + esc(row.hint) + "</td>";
          tbody.appendChild(tr);
        });

        currentSummary = data.conclusionSummary || currentSummary;
        notifyResize();
      }

      async function fetchDrilldown() {
        const region = document.getElementById("f-region").value;
        const channel = document.getElementById("f-channel").value;
        const windowVal = document.getElementById("f-window").value;
        try {
          const result = await callHost("tools/call", {
            name: "drilldown_metric_anomaly",
            arguments: { region, channel, window: windowVal, metric: "gross_margin" },
          });
          if (result && result.isError) {
            const msg =
              (result.content && result.content[0] && result.content[0].text) ||
              "网关治理策略已拦截本次工具调用。";
            document.getElementById("denied-text").textContent = msg;
            document.getElementById("denied-banner").classList.remove("hidden");
            document.getElementById("content-panel").classList.add("hidden");
            notifyResize();
            return;
          }
          renderData(result && result.structuredContent);
        } catch (err) {
          document.getElementById("denied-text").textContent =
            "网关治理策略已拦截本次工具调用（原因：" + (err && err.message ? err.message : "请求失败") + "）。";
          document.getElementById("denied-banner").classList.remove("hidden");
          notifyResize();
        }
      }

      window.addEventListener("message", (event) => {
        const msg = event.data;
        if (!msg || msg.jsonrpc !== "2.0") return;
        if (msg.id && pending.has(msg.id)) {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || "RPC Error"));
          else entry.resolve(msg.result);
          return;
        }
        if (msg.method === "host/requestSyncSummary") {
          void callHost("ui/syncContext", { summary: currentSummary });
        }
      });

      document.getElementById("f-region").addEventListener("change", () => void fetchDrilldown());
      document.getElementById("f-channel").addEventListener("change", () => void fetchDrilldown());
      document.getElementById("f-window").addEventListener("change", () => void fetchDrilldown());
      document.getElementById("btn-refresh").addEventListener("click", () => void fetchDrilldown());
      document.getElementById("btn-reset-east").addEventListener("click", () => {
        document.getElementById("f-region").value = "east";
        void fetchDrilldown();
      });

      callHost("ui/initialize", {})
        .then((init) => {
          if (init && init.initialArgs) {
            if (init.initialArgs.region) document.getElementById("f-region").value = String(init.initialArgs.region);
            if (init.initialArgs.channel) document.getElementById("f-channel").value = String(init.initialArgs.channel);
            if (init.initialArgs.window) document.getElementById("f-window").value = String(init.initialArgs.window);
          }
          return fetchDrilldown();
        })
        .catch(() => notifyResize());

      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => notifyResize()).observe(document.getElementById("app-root"));
      }
    })();
  </script>
</body>
</html>`;
}
