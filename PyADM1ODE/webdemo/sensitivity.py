"""敏感性分析：局部（一次一变，OAT）与全局（Morris 初等效应筛选）。

两种方法的区别要说清楚，否则容易被当成同一件事：

* **局部**：把参数在基准值附近 ±δ 各推一次，其余不变，算"参数变 1% 输出变
  百分之几"（弹性）。它回答"在这个工作点附近，谁最敏感"，不看范围外的情况。
* **全局**：Morris 初等效应。每个参数在自己的范围里随机取起点，一次轨迹里
  所有参数依次各动一步，统计每一步带来的变化。它回答"在整个不确定范围里，
  谁的影响大、是否非线性/有交互"。成本只有 ``r(k+1)`` 次仿真，适合先筛一遍；
  真正的方差分解要用 Sobol（成本高一个量级），这里不假装做了。

参数分两类，缺一不可：

* **操作参数**（投料总量、温度）—— 厂里能拧的旋钮，弹性通常是 1 量级；
* **动力学参数** —— 模型里的物性，稳态下弹性往往只有百分之几甚至千分之几。

只给动力学参数会得出"什么都不敏感"的结论，那是把"物料衡算限制"误当成了
"模型不敏感"。
"""

from __future__ import annotations

import time
from typing import Any, Callable

import numpy as np

from pyadm1 import Feedstock

import substrates as sub_store

# kind: kinetic = ADM1 动力学常数；flow = 全部投料量的倍数；temp = 罐温（摄氏度）
PARAM_LIBRARY: dict[str, dict[str, Any]] = {
    "Q_total": {"name": "投料总量", "group": "操作", "kind": "flow", "range": 0.2},
    "T_ad": {"name": "罐温", "group": "操作", "kind": "temp", "range": 1.0},
    "k_dis_PS": {"name": "颗粒有机物水解", "group": "水解", "kind": "kinetic", "range": 0.3},
    "k_dis_PF": {"name": "颗粒脂肪水解", "group": "水解", "kind": "kinetic", "range": 0.3},
    "k_hyd_ch": {"name": "碳水化合物水解", "group": "水解", "kind": "kinetic", "range": 0.3},
    "k_hyd_pr": {"name": "蛋白质水解", "group": "水解", "kind": "kinetic", "range": 0.3},
    "k_hyd_li": {"name": "脂类水解", "group": "水解", "kind": "kinetic", "range": 0.3},
    "k_m_su": {"name": "糖类产甲烷", "group": "产甲烷", "kind": "kinetic", "range": 0.3},
    "k_m_aa": {"name": "氨基酸产甲烷", "group": "产甲烷", "kind": "kinetic", "range": 0.3},
    "k_m_fa": {"name": "长链脂肪酸降解", "group": "产甲烷", "kind": "kinetic", "range": 0.3},
    "k_m_c4": {"name": "丁酸降解", "group": "产酸", "kind": "kinetic", "range": 0.3},
    "k_m_pro": {"name": "丙酸降解", "group": "产酸", "kind": "kinetic", "range": 0.3},
    "k_m_ac": {"name": "乙酸产甲烷", "group": "产甲烷", "kind": "kinetic", "range": 0.3},
    "k_m_h2": {"name": "氢产甲烷", "group": "产甲烷", "kind": "kinetic", "range": 0.3},
    "k_dec_ac": {"name": "乙酸菌衰减", "group": "衰减", "kind": "kinetic", "range": 0.3},
    "Y_su": {"name": "糖类产率系数", "group": "化学计量", "kind": "kinetic", "range": 0.2},
    "Y_ac": {"name": "乙酸产率系数", "group": "化学计量", "kind": "kinetic", "range": 0.2},
    "K_S_ac": {"name": "乙酸半饱和常数", "group": "亲和", "kind": "kinetic", "range": 0.4},
}

DEFAULT_PARAMS = ["Q_total", "T_ad", "k_hyd_ch", "k_m_su", "k_m_ac", "k_m_pro", "k_m_c4", "k_dis_PS"]

OUTPUTS: dict[str, dict[str, Any]] = {
    "q_ch4": {"name": "甲烷产气", "unit": "m³/d", "worse": "lower"},
    "q_gas": {"name": "总产气", "unit": "m³/d", "worse": "lower"},
    "ph_min": {"name": "最低 pH", "unit": "-", "worse": "lower"},
    "vfa_tac_max": {"name": "最高 VFA/TAC", "unit": "-", "worse": "higher"},
}

KINDS = {k: v.get("kind", "kinetic") for k, v in PARAM_LIBRARY.items()}


class Runner:
    """One plant, reused for every sample.

    Rebuilding the plant for each sample would cost more than the simulation
    itself (~2 ms build vs ~8 ms per day); a 100-sample screening should not
    spend half its time constructing digesters.
    """

    def __init__(self, plant: Any, state0: dict[str, Any], ids: list[str], flows: list[float], t_c: float, days: int, window: int):
        self.plant = plant
        self.comp = plant.components["main_digester"]
        self.state0 = state0
        self.ids = list(ids)
        self.flows = [float(f) for f in flows]
        self.t_c = float(t_c)
        self.days = int(days)
        self.window = max(1, int(window))
        self.kinetic0 = {k: np.array(v, dtype=float) for k, v in self.comp.adm1._kinetic.items()}
        self.on_run: Callable[[], None] | None = None

    def base_value(self, param: str) -> float:
        kind = KINDS.get(param, "kinetic")
        if kind == "flow":
            return 1.0
        if kind == "temp":
            return self.t_c
        arr = np.ravel(np.asarray(self.comp.adm1._kinetic.get(param), dtype=float))
        return float(arr[0]) if arr.size else 0.0

    def _apply(self, overrides: dict[str, float]) -> None:
        # 依赖顺序：先做会重建装置内部对象的操作（改温度、换进料——两者都会
        # 把动力学参数表整个冲掉），最后统一写回动力学基线 + 本样本的覆盖值。
        # 顺序反了就会出现"改了参数但结果一模一样"的假零敏感性。
        flows = list(self.flows)
        temp = self.t_c
        for param, value in overrides.items():
            kind = KINDS.get(param, "kinetic")
            if kind == "flow":
                flows = [f * float(value) for f in self.flows]
            elif kind == "temp":
                temp = float(value)

        if abs(temp - self.t_c) > 1e-9:
            self.comp.set_temperature(temp + 273.15)
        if any(abs(a - b) > 1e-12 for a, b in zip(flows, self.flows, strict=False)):
            params = [sub_store.make_params(i) for i in self.ids]
            fs = Feedstock(params, feeding_freq=24, total_simtime=400)
            self.comp.set_feedstock(fs, Q_substrates=flows, rebuild_state=False)

        for key, val in self.kinetic0.items():
            self.comp.adm1._kinetic[key] = np.array(val, dtype=float)
        for param, value in overrides.items():
            if KINDS.get(param, "kinetic") != "kinetic":
                continue
            cur = self.comp.adm1._kinetic.get(param)
            if np.ndim(cur) == 0:
                self.comp.adm1._kinetic[param] = np.array(float(value), dtype=float)
            else:
                self.comp.adm1._kinetic[param] = np.full_like(np.asarray(cur, dtype=float), float(value))

    def run(self, overrides: dict[str, float]) -> dict[str, float]:
        # 顺序要紧：先 set_state 再改进料。反过来 set_state 会把刚设好的流量冲掉，
        # 表现出来就是"投料量怎么变都不影响产气"——一个假结论。
        self.comp.set_state(self.state0)
        self._apply(overrides)

        q_ch4: list[float] = []
        q_gas: list[float] = []
        ph: list[float] = []
        ratio: list[float] = []
        for _ in range(self.days):
            c = self.plant.step(dt=1.0)["main_digester"]
            q_ch4.append(float(c.get("Q_ch4", np.nan)))
            q_gas.append(float(c.get("Q_gas", np.nan)))
            ph.append(float(c.get("pH", np.nan)))
            tac = float(c.get("TAC", 0.0))
            vfa = float(c.get("VFA", 0.0))
            ratio.append(vfa / tac if tac > 0 else np.nan)
        tail = slice(max(0, len(q_ch4) - self.window), None)
        out = {
            "q_ch4": float(np.nanmean(q_ch4[tail])),
            "q_gas": float(np.nanmean(q_gas[tail])),
            "ph_min": float(np.nanmin(ph)),
            "vfa_tac_max": float(np.nanmax(ratio)),
        }
        self._apply({})
        if self.on_run is not None:
            self.on_run()
        return out

    def bounds(self, param: str, rel_range: float | None = None) -> tuple[float, float, float]:
        """``(base, lo, hi)`` in the parameter's own units."""
        base = self.base_value(param)
        kind = KINDS.get(param, "kinetic")
        if kind == "temp":
            delta = float(PARAM_LIBRARY[param]["range"] if rel_range is None else rel_range)
            return base, base - delta, base + delta
        r = float(PARAM_LIBRARY[param]["range"] if rel_range is None else rel_range)
        return base, base * (1.0 - r), base * (1.0 + r)


def _describe(param: str) -> dict[str, str]:
    meta = PARAM_LIBRARY.get(param, {})
    return {
        "param": param,
        "name": meta.get("name", param),
        "group": meta.get("group", "-"),
        "kind": meta.get("kind", "kinetic"),
    }


def local(
    runner: Runner,
    params: list[str],
    outputs: list[str],
    delta: float = 0.05,
) -> dict[str, Any]:
    """One-at-a-time sensitivity around the current operating point.

    ``delta`` is a *relative* perturbation for kinetic/flow parameters and an
    absolute one (in °C) for temperature, because "5% of 42 °C" is not a number
    an operator would recognise.
    """
    started = time.perf_counter()
    base = runner.run({})
    rows = []
    for key in params:
        base_v, lo_v, hi_v = runner.bounds(key, delta)
        kind = KINDS.get(key, "kinetic")
        if kind == "temp":
            hi_v, lo_v = base_v + delta, base_v - delta
        if base_v == 0:
            continue
        hi = runner.run({key: hi_v})
        lo = runner.run({key: lo_v})
        for out in outputs:
            y0 = base.get(out)
            if not y0 or not np.isfinite(y0):
                continue
            if kind == "temp":
                # 温度按"每 +1 °C"归一，避免围绕 42 °C 的百分比没有物理含义
                s = (hi[out] - lo[out]) / (2.0 * delta * y0)
            else:
                s = (hi[out] - lo[out]) / (2.0 * delta * y0)
            rows.append(
                {
                    **_describe(key),
                    "output": out,
                    "elasticity": round(float(s), 4),
                    "y_base": round(float(y0), 3),
                    "y_plus": round(float(hi[out]), 3),
                    "y_minus": round(float(lo[out]), 3),
                    "lo": round(float(lo_v), 5),
                    "hi": round(float(hi_v), 5),
                }
            )
    return {
        "ok": True,
        "method": "local",
        "delta": delta,
        "days": runner.days,
        "window": runner.window,
        "params": params,
        "outputs": outputs,
        "baseline": {k: round(float(v), 3) for k, v in base.items()},
        "rows": rows,
        "runs": 1 + 2 * len(params),
        "elapsed_s": round(time.perf_counter() - started, 2),
    }


def morris(
    runner: Runner,
    params: list[str],
    outputs: list[str],
    trajectories: int = 8,
    levels: int = 4,
    seed: int = 20261130,
) -> dict[str, Any]:
    """Morris elementary-effects screening (a global method, not variance decomposition).

    ``mu*`` ranks influence, ``sigma`` reveals non-linearity or interaction: a
    parameter with large ``mu*`` and small ``sigma`` acts almost linearly, while
    a large ``sigma`` means its effect depends on where the others are.
    """
    started = time.perf_counter()
    k = len(params)
    delta = levels / (2.0 * (levels - 1.0))
    grid = np.linspace(0.0, 1.0, int(levels))
    starts = grid[grid <= 1.0 - delta + 1e-9]
    rng = np.random.default_rng(seed)

    bounds = {p: runner.bounds(p) for p in params}

    def values(u: np.ndarray) -> dict[str, float]:
        return {p: float(lo + u[i] * (hi - lo)) for i, (p, (_b, lo, hi)) in enumerate(zip(params, [bounds[p] for p in params], strict=False))}

    ee: dict[str, dict[str, list[float]]] = {p: {o: [] for o in outputs} for p in params}
    base_y: dict[str, float] = {}
    runs = 0

    for t in range(int(trajectories)):
        u = rng.choice(starts, size=k)
        mirror = bool(t % 2)  # 隔一条镜像，正负方向都采到
        cur_u = u if not mirror else 1.0 - u
        cur = runner.run(values(cur_u))
        runs += 1
        if t == 0:
            base_y = dict(cur)
        for idx in rng.permutation(k):
            nxt_u = cur_u.copy()
            nxt_u[idx] = nxt_u[idx] + delta if nxt_u[idx] + delta <= 1.0 + 1e-9 else nxt_u[idx] - delta
            nxt = runner.run(values(nxt_u))
            runs += 1
            for out in outputs:
                ee[params[idx]][out].append(float((nxt[out] - cur[out]) / delta))
            cur_u, cur = nxt_u, nxt

    rows = []
    for key in params:
        for out in outputs:
            vals = np.asarray(ee[key][out], dtype=float)
            vals = vals[np.isfinite(vals)]
            if vals.size == 0:
                continue
            scale = abs(base_y.get(out, 0.0)) or 1.0
            b, lo, hi = bounds[key]
            rows.append(
                {
                    **_describe(key),
                    "output": out,
                    "mu_star": round(float(np.mean(np.abs(vals))) / scale, 5),
                    "sigma": round(float(np.std(vals)) / scale, 5),
                    "mu": round(float(np.mean(vals)) / scale, 5),
                    "ee_raw": [round(float(v), 3) for v in vals],
                    "lo": round(float(lo), 5),
                    "hi": round(float(hi), 5),
                    "base": round(float(b), 5),
                }
            )

    return {
        "ok": True,
        "method": "morris",
        "trajectories": int(trajectories),
        "levels": int(levels),
        "days": runner.days,
        "window": runner.window,
        "params": params,
        "outputs": outputs,
        "baseline": {k2: round(float(v), 3) for k2, v in base_y.items()},
        "rows": rows,
        "runs": runs,
        "elapsed_s": round(time.perf_counter() - started, 2),
        "note": "Morris 是全局筛选（参数同时变动），不等于 Sobol 方差分解。",
    }
