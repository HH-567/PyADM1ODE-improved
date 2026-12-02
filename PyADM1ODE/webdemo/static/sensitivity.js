/* 敏感性分析页：局部弹性与 Morris 全局筛选，共用同一套图表主题 */
"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  meta: null,
  result: null,
  params: [],
  outputs: ["q_ch4", "ph_min"],
  focus: "q_ch4",
  polling: null,
  method: "local",
};

const COLOR = {
  q_ch4: "#38e0d0",
  q_gas: "#8fe36f",
  ph_min: "#f2b344",
  vfa_tac_max: "#7fb2ff",
};

function setStatus(t, c) {
  const el = $("status");
  el.textContent = t;
  el.className = "status" + (c ? " " + c : "");
}

async function getJSON(url) {
  const r = await fetch(url);
  return r.json();
}

async function postJSON(url, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
  return j;
}

/* ---------------------------------------------------------------- 控件 */

function renderMeta() {
  const m = state.meta;
  $("outputs").innerHTML = m.outputs
    .map(
      (o) =>
        `<label><input type="checkbox" value="${o.id}" ${state.outputs.includes(o.id) ? "checked" : ""} />${o.name}</label>`
    )
    .join("");
  $("outputs").querySelectorAll("input").forEach((cb) =>
    cb.addEventListener("change", () => {
      state.outputs = [...$("outputs").querySelectorAll("input:checked")].map((x) => x.value);
      if (!state.outputs.includes(state.focus) && state.outputs.length) state.focus = state.outputs[0];
      if (state.result) draw(state.result);
    })
  );

  $("params").innerHTML = m.params
    .map(
      (p) =>
        `<label><input type="checkbox" value="${p.id}" ${state.params.includes(p.id) ? "checked" : ""} />
          ${p.name}<span class="grp">· ${p.group}</span></label>`
    )
    .join("");
  $("params").querySelectorAll("input").forEach((cb) =>
    cb.addEventListener("change", () => {
      state.params = [...$("params").querySelectorAll("input:checked")].map((x) => x.value);
    })
  );
}

function setParams(ids) {
  state.params = ids.filter((id) => state.meta.params.some((p) => p.id === id));
  renderMeta();
}

/* ---------------------------------------------------------------- 运行 */

async function run() {
  if (!state.params.length) return setStatus("至少选一个参数", "err");
  if (!state.outputs.length) return setStatus("至少选一个输出", "err");
  const method = document.querySelector('input[name="method"]:checked').value;
  state.method = method;
  $("run").disabled = true;
  $("progress").style.width = "0%";
  setStatus("正在提交…", "busy");
  try {
    await postJSON("/api/sensitivity/start", {
      method,
      params: state.params,
      outputs: state.outputs,
      days: parseInt($("days").value, 10) || 20,
      window: parseInt($("window").value, 10) || 5,
      delta: parseFloat($("delta").value) || 0.05,
      trajectories: parseInt($("traj").value, 10) || 8,
    });
    poll();
  } catch (e) {
    $("run").disabled = false;
    setStatus("启动失败：" + e.message, "err");
  }
}

function poll() {
  clearTimeout(state.polling);
  state.polling = setTimeout(async () => {
    try {
      const st = await getJSON("/api/sensitivity/status");
      if (st.state === "running") {
        const pct = st.total ? Math.round((st.progress / st.total) * 100) : 0;
        $("progress").style.width = pct + "%";
        setStatus(`运行中 ${st.progress}/${st.total || "?"}（已用 ${st.elapsed}s）`, "busy");
        poll();
        return;
      }
      $("run").disabled = false;
      if (st.state === "error") {
        setStatus("分析失败：" + st.error, "err");
        return;
      }
      if (st.result) {
        state.result = st.result;
        fillFocus();
        draw(st.result);
        setStatus(
          `${st.result.method === "morris" ? "Morris 全局筛选" : "局部弹性"}完成：${st.result.runs} 次仿真，用时 ${st.result.elapsed_s}s。`,
          "ok"
        );
      }
    } catch (e) {
      $("run").disabled = false;
      setStatus("状态查询失败：" + e.message, "err");
    }
  }, 400);
}

function fillFocus() {
  const outs = (state.result.outputs || []).map((o) => ({
    id: o,
    name: (state.meta.outputs.find((m) => m.id === o) || {}).name || o,
  }));
  if (!state.focus || !outs.some((o) => o.id === state.focus)) state.focus = outs[0] && outs[0].id;
}

/* ---------------------------------------------------------------- 绘图 */

function draw(res) {
  const outs = res.outputs || [];
  const focus = state.focus;
  $("k-ch4").textContent = res.baseline.q_ch4 !== undefined ? Math.round(res.baseline.q_ch4) : "—";
  $("k-ph").textContent = res.baseline.ph_min !== undefined ? res.baseline.ph_min.toFixed(3) : "—";
  $("k-runs").textContent = res.runs;
  $("k-time").textContent = res.elapsed_s + "s";

  const metric = res.method === "morris" ? "mu_star" : "elasticity";
  const rows = res.rows || [];

  // 影响排序：每个输出一组横向条
  const byParam = {};
  for (const r of rows) {
    const v = Math.abs(r[metric] || 0);
    byParam[r.param] = byParam[r.param] || { name: r.name, values: {} };
    byParam[r.param].values[r.output] = r[metric];
  }
  const params = Object.keys(byParam).sort((a, b) => {
    const av = byParam[a].values[focus] !== undefined ? Math.abs(byParam[a].values[focus]) : 0;
    const bv = byParam[b].values[focus] !== undefined ? Math.abs(byParam[b].values[focus]) : 0;
    return av - bv;
  });

  const traces = outs.map((o) => ({
    type: "bar",
    orientation: "h",
    name: (state.meta.outputs.find((m) => m.id === o) || {}).name || o,
    y: params.map((p) => byParam[p].name),
    x: params.map((p) => byParam[p].values[o] || 0),
    marker: { color: COLOR[o] || "#7fb2ff" },
    showlegend: outs.length > 1,
    hovertemplate: "%{y}: %{x:.4f}<extra>" + o + "</extra>",
  }));

  Plotly.react(
    $("chart-rank"),
    traces,
    CHART.layout({
      title: res.method === "morris" ? "影响排序（μ*，越大越重要）" : "影响排序（弹性：参数变 1% 输出变百分之几）",
      xTitle: metric === "mu_star" ? "μ*（归一化）" : "弹性 dY/Y ÷ dθ/θ",
      legendTitle: "输出",
      marginLeft: 104,
    }),
    CHART.config
  );

  // 细节图
  if (res.method === "morris") {
    const pts = rows.filter((r) => r.output === focus);
    Plotly.react(
      $("chart-detail"),
      [
        {
          type: "scatter",
          mode: "markers+text",
          text: pts.map((p) => p.name),
          textposition: "middle right",
          textfont: { size: 9, color: "#9fb2c8" },
          x: pts.map((p) => p.mu_star),
          y: pts.map((p) => p.sigma),
          marker: { size: 10, color: COLOR[focus] || "#38e0d0", line: { color: "#061018", width: 1 } },
          hovertemplate: "%{text}<br>μ*=%{x:.4f}<br>σ=%{y:.4f}<extra></extra>",
        },
        {
          type: "line",
          mode: "lines",
          x: [0, Math.max(...pts.map((p) => p.mu_star), 0.001)],
          y: [0, Math.max(...pts.map((p) => p.mu_star), 0.001)],
          line: { color: "rgba(190,215,240,.25)", width: 1, dash: "dot" },
          name: "σ = μ*（线性参照）",
          hoverinfo: "skip",
        },
      ],
      CHART.layout({ title: `μ*–σ 图（${focus}）：偏上方的更有非线性/交互`, xTitle: "μ*", yTitle: "σ" }),
      CHART.config
    );
  } else {
    const pts = rows.filter((r) => r.output === focus);
    Plotly.react(
      $("chart-detail"),
      [
        {
          type: "bar",
          orientation: "v",
          x: pts.map((p) => p.name),
          y: pts.map((p) => p.y_plus - p.y_base),
          name: "参数上调",
          marker: { color: "#38e0d0" },
          hovertemplate: "%{x}: %{y:+.2f}<extra>上调</extra>",
        },
        {
          type: "bar",
          orientation: "v",
          x: pts.map((p) => p.name),
          y: pts.map((p) => p.y_minus - p.y_base),
          name: "参数下调",
          marker: { color: "#ffb45a" },
          hovertemplate: "%{x}: %{y:+.2f}<extra>下调</extra>",
        },
      ],
      CHART.layout({
        title: `龙卷风图（${(state.meta.outputs.find((m) => m.id === focus) || {}).name || focus}，相对基准的变化）`,
        yTitle: (state.meta.outputs.find((m) => m.id === focus) || {}).unit || "-",
        barmode: "relative",
      }),
      CHART.config
    );
  }

  drawTable(res, metric);
}

function drawTable(res, metric) {
  const rows = (res.rows || []).filter((r) => r.output === state.focus);
  rows.sort((a, b) => Math.abs(b[metric] || 0) - Math.abs(a[metric] || 0));
  const head =
    res.method === "morris"
      ? "<tr><th>参数</th><th>分组</th><th>μ*</th><th>σ</th><th>方向 μ</th><th>范围</th></tr>"
      : "<tr><th>参数</th><th>分组</th><th>弹性 S</th><th>基准</th><th>下调</th><th>上调</th></tr>";
  const body = rows
    .map((r) => {
      if (res.method === "morris") {
        return `<tr><td>${r.name}</td><td>${r.group}</td><td>${r.mu_star.toFixed(4)}</td>
          <td>${r.sigma.toFixed(4)}</td><td class="${r.mu >= 0 ? "pos" : "neg"}">${r.mu >= 0 ? "+" : ""}${r.mu.toFixed(4)}</td>
          <td>${r.lo.toPrecision(3)}–${r.hi.toPrecision(3)}</td></tr>`;
      }
      return `<tr><td>${r.name}</td><td>${r.group}</td>
        <td class="${r.elasticity >= 0 ? "pos" : "neg"}">${r.elasticity >= 0 ? "+" : ""}${r.elasticity.toFixed(4)}</td>
        <td>${r.y_base}</td><td>${r.y_minus}</td><td>${r.y_plus}</td></tr>`;
    })
    .join("");
  $("table").innerHTML = head + `<tbody>${body}</tbody>`;

  $("banner").className = res.method === "morris" ? "banner" : "banner";
  $("banner").textContent =
    res.method === "morris"
      ? `Morris 全局筛选：${res.params.length} 个参数 × ${res.trajectories} 条轨迹，参数在各自范围内同时变动。μ* 排序，σ 大表示非线性/与其他参数有交互。这不是 Sobol 方差分解。`
      : `局部弹性：在当前工作点分别把每个参数 ±${(res.delta * 100).toFixed(0)}%，其余不变。只反映这个工作点附近，不看全范围。`;
}

/* ---------------------------------------------------------------- 启动 */

document.querySelectorAll('input[name="method"]').forEach((el) =>
  el.addEventListener("change", () => {
    const m = document.querySelector('input[name="method"]:checked').value;
    $("method-hint").innerHTML =
      m === "morris"
        ? "每个参数在范围内随机取起点，<b>参数同时变动</b>，统计 μ*（影响）与 σ（非线性/交互）。"
        : "在<b>当前工作点</b>附近各推 ±δ，回答\"这里谁最敏感\"。";
  })
);

$("run").addEventListener("click", run);
$("p-all").addEventListener("click", () => setParams(state.meta.params.map((p) => p.id)));
$("p-def").addEventListener("click", () => setParams(state.meta.defaults));
$("p-none").addEventListener("click", () => setParams([]));

(async function boot() {
  try {
    state.meta = await getJSON("/api/sensitivity/meta");
    state.params = [...state.meta.defaults];
    renderMeta();
    const st = await getJSON("/api/sensitivity/status");
    if (st.state === "running") {
      $("run").disabled = true;
      poll();
    }
    setStatus("选好参数后点「开始分析」。数据取自当前工作区会话的罐内状态。", "");
  } catch (e) {
    setStatus("读取参数库失败：" + e.message, "err");
  }
})();
