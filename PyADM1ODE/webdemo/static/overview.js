/* 运行总览：当前工作区一眼看完，给下一步动作 */
"use strict";

const $ = (id) => document.getElementById(id);
const state = { snap: null, wsName: "", busy: false };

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

async function loadWorkspaces() {
  const j = await getJSON("/api/workspaces");
  const items = j.items || [];
  const active = (j.active && j.active.id) || "";
  $("ws-select").innerHTML = items.length
    ? items
        .map(
          (w) =>
            `<option value="${w.id}" ${w.id === active ? "selected" : ""}>${w.name}（第 ${(w.summary && w.summary.day) || 0} 天）</option>`
        )
        .join("")
    : `<option value="">（还没有工作区）</option>`;
  state.wsName = (j.active && j.active.name) || "";
  $("ws-hint").textContent = state.wsName ? `当前：${state.wsName}` : "还没有工作区。";
  return j;
}

function renderAlerts(s) {
  const box = $("alerts");
  const list = s.alerts || [];
  if (!list.length) {
    box.className = "banner";
    box.textContent = `运行状态：${s.alert_summary || "正常"}`;
    return;
  }
  const serious = list.some((a) => a.level === "serious");
  box.className = "banner " + (serious ? "serious" : "warn");
  box.innerHTML =
    `<div style="margin-bottom:4px">运行状态：${s.alert_summary}</div>` +
    list.map((a) => `<div>${a.level === "serious" ? "⛔" : "⚠"} <b>${a.text}</b> —— ${a.advice}</div>`).join("");
}

async function loadDiagnosis() {
  const box = $("diag");
  try {
    const j = await getJSON("/api/diagnose");
    if (!j.ok) {
      box.className = "diag";
      box.textContent = "诊断：" + (j.headline || "还没有会话");
      return;
    }
    box.className = "diag" + (j.level === "serious" ? " serious" : j.level === "warn" ? " warn" : "");
    const causes = (j.causes || [])
      .map(
        (c) => `<div class="cause"><b>${c.cause}</b>
          <span style="opacity:.65">（可能性：${c.likelihood}）</span>
          <div class="ev">${c.evidence}</div>
          <div>立即：${c.now}</div></div>`
      )
      .join("");
    box.innerHTML = `<div><b>${j.level === "serious" ? "⛔ 异常" : j.level === "warn" ? "⚠ 注意" : "✓ 正常"}</b> ｜ ${j.headline}</div>
      ${causes || `<div class="ev">${j.detail || ""}</div>`}`;
  } catch (e) {
    box.className = "diag";
    box.textContent = "诊断不可用：" + e.message;
  }
}

function drawCharts(s) {
  const put = (id, traces, title, unit) => {
    const el = $(id);
    if (!s || !s.series || !s.series.day.length) {
      Plotly.purge(el);
      return;
    }
    Plotly.react(el, traces, CHART.layout({ title, yTitle: unit, xTitle: "天" }), CHART.config);
  };

  const ser = s && s.series;
  put(
    "chart-ch4",
    ser
      ? [
          CHART.line(ser.day, ser.q_ch4, { name: "甲烷", color: CHART.COLOR.ch4, unit: "m³/d" }),
          CHART.line(ser.day, ser.q_gas, { name: "沼气", color: CHART.COLOR.gas, unit: "m³/d" }),
        ]
      : [],
    "产气趋势",
    "m³/d"
  );
  put(
    "chart-ph",
    ser
      ? [
          CHART.line(ser.day, ser.ph, { name: "pH", color: CHART.COLOR.ph }),
          CHART.limit(ser.day, 6.8, { name: "酸化线 6.8" }),
        ]
      : [],
    "pH 趋势",
    "pH"
  );
}

function renderPlan(s) {
  const plan = (s && s.plan) || [];
  if (!plan.length) {
    $("plan-mini").innerHTML = "还没有计划。在「日常运行」里按日期排产。";
    return;
  }
  const next = s.next_day;
  const lines = plan.slice(0, 4).map((e) => {
    const hit = e.start_day <= next && next <= e.end_day;
    const feed = Object.values(e.feed).map((v) => Number(v).toFixed(1)).join(" / ");
    return `${hit ? "▶ " : "· "}第 ${e.start_day}–${e.end_day} 天：<b>${feed}</b>`;
  });
  $("plan-mini").innerHTML = `${lines.join("<br>")}<br><span style="color:#7f8fa6">下一天：第 ${next} 天</span>`;
}

function render(s) {
  state.snap = s;
  const has = s && s.ok && s.day > 0;
  $("start-card").hidden = has;
  $("btn-day").disabled = !has || state.busy;
  $("btn-plan7").disabled = !has || state.busy;

  if (!has) {
    ["k-day", "k-gas", "k-ch4", "k-ph", "k-vfa"].forEach((id) => ($(id).textContent = "—"));
    $("alerts").className = "banner";
    $("alerts").textContent = "运行状态：还没有在跑的工作区";
    $("diag").className = "diag";
    $("diag").textContent = "诊断：还没有读数";
    drawCharts(null);
    $("plan-mini").textContent = "还没有计划。";
    return;
  }

  const l = s.latest || {};
  $("k-day").textContent = s.day;
  $("k-gas").textContent = l.q_gas === null ? "—" : Math.round(l.q_gas);
  $("k-ch4").textContent = l.q_ch4 === null ? "—" : Math.round(l.q_ch4);
  $("k-ph").textContent = l.ph === null ? "—" : l.ph.toFixed(2);
  $("k-vfa").textContent = l.vfa_tac === null || l.vfa_tac === undefined ? "—" : l.vfa_tac.toFixed(3);
  renderAlerts(s);
  drawCharts(s);
  renderPlan(s);
}

async function refresh() {
  try {
    await loadWorkspaces();
    const s = await getJSON("/api/daily/state");
    render(s && s.ok ? s : null);
    await loadDiagnosis();
    setStatus(state.snap && state.snap.ok ? `第 ${state.snap.day} 天 · 数据已更新` : "还没有在跑的工作区", "ok");
  } catch (e) {
    setStatus("读取失败：" + e.message, "err");
  }
}

async function advance(opts) {
  state.busy = true;
  $("btn-day").disabled = true;
  $("btn-plan7").disabled = true;
  try {
    const j = await postJSON("/api/daily/advance", opts);
    render(j);
    await loadDiagnosis();
    setStatus(`已推进到第 ${j.day} 天。`, "ok");
  } catch (e) {
    setStatus("推进失败：" + e.message, "err");
  } finally {
    state.busy = false;
    $("btn-day").disabled = false;
    $("btn-plan7").disabled = false;
  }
}

$("btn-day").addEventListener("click", () => advance({ steps: 1, step: 1 }));
$("btn-plan7").addEventListener("click", () => {
  const t = (state.snap && state.snap.t_days) || 0;
  advance({ target_day: t + 7, step: 1 });
});
$("btn-open").addEventListener("click", () => (location.href = "/daily"));
$("btn-start").addEventListener("click", async () => {
  try {
    const name = prompt("新工作区名称", `工作区 ${new Date().toLocaleDateString("zh-CN")}`);
    if (!name) return;
    await postJSON("/api/workspaces", { name });
    location.href = "/daily";
  } catch (e) {
    setStatus("新建失败：" + e.message, "err");
  }
});
$("ws-new").addEventListener("click", () => $("btn-start").click());
$("ws-manage").addEventListener("click", () => (location.href = "/workspaces"));
$("ws-select").addEventListener("change", async (e) => {
  const id = e.target.value;
  if (!id) return;
  try {
    await postJSON(`/api/workspaces/${encodeURIComponent(id)}/open`, {});
    await refresh();
  } catch (err) {
    setStatus("切换失败：" + err.message, "err");
  }
});

refresh();
