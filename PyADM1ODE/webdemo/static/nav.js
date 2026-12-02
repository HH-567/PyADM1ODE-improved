/* 全站统一顶栏：一处维护，避免每个页面各写一套链接 */
(function () {
  const ITEMS = [
    { href: "/", label: "总览" },
    { href: "/daily", label: "日常运行" },
    { href: "/sensitivity", label: "敏感性分析" },
    { href: "/sensors", label: "传感器" },
    { href: "/calibration", label: "参数标定" },
    { href: "/demo", label: "方法演示" },
  ];

  const here = (location.pathname.replace(/\/+$/, "") || "/").toLowerCase();

  const css = `
  .globalnav { display:flex; gap:4px; align-items:center; flex-wrap:wrap;
    padding:10px 20px 0; font-family: var(--mono, monospace); font-size:12px;
    border-bottom:1px solid rgba(190,215,240,.10); margin-bottom:2px; }
  .globalnav a { color:#8b95a5; text-decoration:none; padding:6px 11px; border-radius:7px;
    border:1px solid transparent; }
  .globalnav a:hover { color:#eaf3fc; background:rgba(255,255,255,.04); }
  .globalnav a.on { color:#061018; background:#6fe3d4; font-weight:600; }
  .globalnav .grp { color:#5d6b7d; font-size:10.5px; margin-left:10px; margin-right:2px; }
  .globalnav .engine-pill { margin-left:auto; flex:0 0 auto; width:auto; font-family:inherit; font-size:11px; cursor:pointer;
    color:#9fb2c8; background:rgba(255,255,255,.04); border:1px solid rgba(190,215,240,.18);
    border-radius:20px; padding:5px 12px; }
  .globalnav .engine-pill:hover { color:#eaf3fc; border-color:#6fe3d4; }
  .globalnav .engine-pill.julia { color:#061018; background:#a78bfa; border-color:#a78bfa; font-weight:600; }
  .globalnav .engine-pill:disabled { opacity:.5; cursor:not-allowed; }
  `;

  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  const nav = document.createElement("nav");
  nav.className = "globalnav";
  nav.innerHTML = ITEMS.map((it) => {
    const on = it.href === here ? " on" : "";
    return `<a href="${it.href}" class="${on.trim()}">${it.label}</a>`;
  }).join("");

  const header = document.querySelector("header.top");
  if (header && header.parentNode) header.insertAdjacentElement("afterend", nav);
  else document.body.insertAdjacentElement("afterbegin", nav);

  /* 求解引擎切换：全站生效，点一下在 SciPy / Julia 之间切 */
  const pill = document.createElement("button");
  pill.className = "engine-pill";
  pill.type = "button";
  pill.title = "点击切换求解引擎（全站生效）";
  pill.textContent = "引擎 …";
  nav.appendChild(pill);

  async function refreshPill() {
    try {
      const j = await (await fetch("/api/solver")).json();
      pill.textContent = j.backend === "adm1jl" ? "引擎 Julia" : "引擎 SciPy";
      pill.classList.toggle("julia", j.backend === "adm1jl");
      pill.disabled = !j.julia && j.backend !== "adm1jl";
      pill.title = j.julia
        ? "点击切换求解引擎（全站生效）"
        : "Julia 运行时不可用，只能用 SciPy";
    } catch (e) {
      pill.textContent = "引擎 ?";
    }
  }

  pill.addEventListener("click", async () => {
    const cur = pill.textContent.includes("Julia") ? "adm1jl" : "scipy";
    const next = cur === "adm1jl" ? "scipy" : "adm1jl";
    pill.disabled = true;
    try {
      const r = await fetch("/api/solver", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backend: next }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.detail || `HTTP ${r.status}`);
      }
    } catch (e) {
      pill.title = "切换失败：" + e.message;
    } finally {
      await refreshPill();
    }
  });
  refreshPill();

  // lab.css 把 body 定义成两行网格（header + 内容）。插进第三个孩子后，
  // 原来那一行 minmax(0,1fr) 会被导航吃掉、内容被挤到下面去。
  // 注意：不能靠"数计算后的轨道个数"判断——插完导航后计算值里已经含隐式行
  // 一共三个了，条件永远不成立。这里直接写死三行。
  if (getComputedStyle(document.body).display === "grid") {
    document.body.style.gridTemplateRows = "auto auto minmax(0, 1fr)";
  }
})();
