import { ui } from "./common.js";
import { liveBalance } from "./live-balance.js?v=8";
import { renderPagination } from "../pagination.js";

const svgEl = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  for (const ch of children.flat()) {
    if (ch) node.append(ch instanceof Node ? ch : document.createTextNode(String(ch)));
  }
  return node;
};

const fmtVnd = (n) => `${new Intl.NumberFormat("vi-VN").format(Math.round(Number(n) || 0))} ₫`;
const kw = watts => (watts/1000).toLocaleString("vi-VN",{maximumFractionDigits:3})+" kW";
const fmtShortVnd = (n) => {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}M`;
  if (v >= 1_000) return `${(v / 1_000).toLocaleString("vi-VN", { maximumFractionDigits: 0 })}k`;
  return String(Math.round(v));
};

export async function analytics(context) {
  const u = ui(context);
  const { h, target } = u;

  const revenueHeroWrap = h("div", { class: "rev-hero-grid" });
  const kpiWrap = h("div", { class: "kpi-grid" });
  const chartsWrap = h("div", { class: "analytics-charts-grid" });
  const stationListWrap = h("div", { class: "p2-list" });
  const stationPager = h("div", { class: "pager-wrap", hidden: "" });
  const details = h("p", { class: "muted" });
  const tooltip = h("div", { class: "chart-tooltip", hidden: "", role: "tooltip" });
  let donutMode = "revenue"; // "revenue" | "load"

  const pct = (v) =>
    v == null
      ? "—"
      : v > 0 && v < 0.01
        ? "< 0,01%"
        : v.toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + "%";

  let currentWindow = "2h";
  let trendWindow = null;
  let refreshId = 0;
  const windowDefs = [
    ["2h", "2 giờ (trực tiếp)"],
    ["24h", "24 giờ"],
    ["7d", "7 ngày"],
  ];
  const windowBtns = windowDefs.map(([key, label]) =>
    h(
      "button",
      {
        type: "button",
        class: `cfg-filter-pill${key === currentWindow ? " is-active" : ""}`,
        "data-window": key,
        "aria-pressed": String(key === currentWindow),
        onclick: () => {
          if (currentWindow === key) return;
          currentWindow = key;
          windowBtns.forEach((b) => {
            const active = b.dataset.window === currentWindow;
            b.classList.toggle("is-active", active);
            b.setAttribute("aria-pressed", String(active));
          });
          void refresh();
        },
      },
      label,
    ),
  );

  const live=liveBalance(u);
  target.replaceChildren(
    live.el,
    h(
      "div",
      { class: "cfg-toolbar", style: "margin-bottom:14px" },
      h("div", { class: "cfg-filter-group", role: "group", "aria-label": "Khung thời gian đo tải" }, ...windowBtns),
      h("div", { class: "cfg-toolbar-right" }, u.button("Làm mới thống kê", refresh, "secondary")),
    ),
    details,
    revenueHeroWrap,
    kpiWrap,
    chartsWrap,
    h("h2", { style: "margin:18px 0 12px" }, "Mức sử dụng & doanh thu theo trạm"),
    stationListWrap,
    stationPager,
    tooltip,
  );
  live.start();

  function showTip(ev, title, lines = []) {
    tooltip.replaceChildren(
      h("strong", {}, title),
      ...lines.map((line) => h("span", {}, line)),
    );
    tooltip.hidden = false;
    const x = Math.min(window.innerWidth - 230, Math.max(12, ev.clientX + 14));
    const y = Math.min(window.innerHeight - 120, Math.max(12, ev.clientY - 14));
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
  }
  function hideTip() {
    tooltip.hidden = true;
  }

  function kpiBox(label, value, sub, tone = "") {
    return h(
      "div",
      { class: `kpi-card ${tone}` },
      h("div", { class: "kpi-label" }, label),
      h("div", { class: "kpi-value" }, value),
      h("div", { class: "kpi-sub" }, sub),
    );
  }

  function buildRevenueBarsCard(stations) {
    const ranked = [...stations]
      .sort(
        (a, b) =>
          b.expectedRevenueVnd + b.actualRevenueVnd - (a.expectedRevenueVnd + a.actualRevenueVnd),
      )
      .slice(0, 7);
    const maxVal = Math.max(
      1,
      ...ranked.map((s) => Math.max(s.actualRevenueVnd || 0, s.expectedRevenueVnd || 0)),
    );
    const rows = ranked.map((st, idx) => {
      const actualPct = Math.round(((st.actualRevenueVnd || 0) / maxVal) * 100);
      const chargingPct = Math.round(((st.chargingProjectedRevenueVnd || 0) / maxVal) * 100);
      const scheduledPct = Math.round(((st.scheduledProjectedRevenueVnd || 0) / maxVal) * 100);
      const shortName = st.name.replace(/^Trạm sạc\s+/i, "");
      const row = h(
        "div",
        {
          class: "rev-bar-row",
          style: `--bar-delay:${idx * 65}ms`,
          onmousemove: (e) =>
            showTip(e, st.name, [
              `Dự kiến đang sạc: ${fmtVnd(st.chargingProjectedRevenueVnd)} (${st.activeSessionsCount} phiên)`,
              `Dự kiến đặt trước: ${fmtVnd(st.scheduledProjectedRevenueVnd)} (${st.upcomingBookingsCount} lịch)`,
              `Thực tế đã chốt: ${fmtVnd(st.actualRevenueVnd)}`,
              `Đơn giá: ${fmtVnd(st.currentPriceVndPerKwh)}/kWh`,
            ]),
          onmouseleave: hideTip,
        },
        h(
          "div",
          { class: "rev-bar-head" },
          h("span", { class: "rev-bar-name" }, shortName),
          h("strong", { class: "rev-bar-total" }, fmtVnd(st.expectedRevenueVnd)),
        ),
        h(
          "div",
          { class: "rev-bar-stack" },
          h("span", {
            class: "rev-bar-seg is-charging",
            style: `width:${chargingPct}%`,
            title: "Dự kiến từ phiên đang sạc",
          }),
          h("span", {
            class: "rev-bar-seg is-scheduled",
            style: `width:${scheduledPct}%`,
            title: "Dự kiến từ lịch đặt trước",
          }),
        ),
        h(
          "div",
          { class: "rev-bar-actual-track" },
          h("span", {
            class: "rev-bar-seg is-actual",
            style: `width:${actualPct}%`,
            title: "Doanh thu thực tế đã chốt",
          }),
          h("small", { class: "muted" }, `Đã thu: ${fmtShortVnd(st.actualRevenueVnd)} ₫`),
        ),
      );
      return row;
    });

    return h(
      "section",
      { class: "analytics-chart-card analytics-chart-wide" },
      h(
        "div",
        { class: "analytics-chart-head" },
        h("div", {}, h("h3", {}, "Doanh thu theo trạm"), h("p", { class: "muted" }, "So sánh doanh thu dự kiến (đang sạc & đặt trước) với đã ghi nhận")),
        h(
          "div",
          { class: "chart-legend" },
          h("span", {}, h("i", { class: "chart-dot is-charging" }), "Đang sạc"),
          h("span", {}, h("i", { class: "chart-dot is-scheduled" }), "Đặt trước"),
          h("span", {}, h("i", { class: "chart-dot is-actual" }), "Đã thu"),
        ),
      ),
      rows.length ? h("div", { class: "rev-bars-list" }, ...rows) : h("p", { class: "muted" }, "Chưa có dữ liệu trạm."),
    );
  }

  function donutArcPath(cx, cy, r, startDeg, endDeg) {
    const toRad = (deg) => ((deg - 90) * Math.PI) / 180;
    const x1 = cx + r * Math.cos(toRad(startDeg));
    const y1 = cy + r * Math.sin(toRad(startDeg));
    const x2 = cx + r * Math.cos(toRad(endDeg));
    const y2 = cy + r * Math.sin(toRad(endDeg));
    const largeArc = endDeg - startDeg > 180 ? 1 : 0;
    return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  }

  function buildDonutCard(summary, stations = []) {
    const segsWrap = h("div", { class: "donut-stage" });
    const legendWrap = h("div", { class: "donut-legend" });
    const tabRev = h("button", { type: "button", class: `chart-switch-btn${donutMode === "revenue" ? " is-active" : ""}` }, "Cơ cấu");
    const tabLoad = h("button", { type: "button", class: `chart-switch-btn${donutMode === "load" ? " is-active" : ""}` }, "Tải trạm");

    const drawDonut = () => {
      tabRev.classList.toggle("is-active", donutMode === "revenue");
      tabLoad.classList.toggle("is-active", donutMode === "load");
      const items =
        donutMode === "revenue"
          ? [
              { label: "Phiên đang sạc", value: Number(summary.totalChargingProjectedVnd || 0), color: "#0ea5e9", fmt: fmtVnd },
              { label: "Lịch đặt trước", value: Number(summary.totalScheduledProjectedVnd || 0), color: "#8b5cf6", fmt: fmtVnd },
              { label: "Đã ghi nhận", value: Number(summary.totalActualRevenueVnd || 0), color: "#10b981", fmt: fmtVnd },
            ]
          : [
              { label: "Tải cao", value: Number(summary.overloadedCount || 0), color: "#f43f5e", fmt: (v) => `${v} trạm` },
              { label: "Ổn định", value: Number(summary.balancedCount || 0), color: "#10b981", fmt: (v) => `${v} trạm` },
              { label: "Tải thấp", value: Number(summary.underutilizedCount || 0), color: "#94a3b8", fmt: (v) => `${v} trạm` },
            ];

      const total = items.reduce((sum, x) => sum + x.value, 0);
      const r = 60;
      const svg = svgEl("svg", { viewBox: "0 0 160 160", class: "donut-svg", role: "img", "aria-label": "Biểu đồ phân bổ" });
      svg.append(
        svgEl("circle", {
          cx: 80,
          cy: 80,
          r,
          fill: "none",
          stroke: "var(--line, #e2e8f0)",
          "stroke-width": 18,
          "stroke-opacity": 0.55,
        }),
      );

      const arcNodes = new Map();
      const nonZero = items.filter((it) => it.value > 0);
      if (total > 0 && nonZero.length === 1) {
        const it = nonZero[0];
        const ring = svgEl("circle", {
          cx: 80,
          cy: 80,
          r,
          fill: "none",
          stroke: it.color,
          "stroke-width": 18,
          class: "donut-arc",
        });
        ring.addEventListener("mousemove", (e) =>
          showTip(e, it.label, [`Giá trị: ${it.fmt(it.value)}`, "Tỷ trọng: 100%"]),
        );
        ring.addEventListener("mouseleave", hideTip);
        svg.append(ring);
        arcNodes.set(it.label, ring);
      } else if (total > 0) {
        const minSweep = 5;
        const rawSweeps = nonZero.map((it) => (it.value / total) * 360);
        const deficit = rawSweeps.reduce((acc, deg) => acc + Math.max(0, minSweep - deg), 0);
        const donorTotal = rawSweeps.reduce((acc, deg) => acc + (deg > minSweep + 10 ? deg - minSweep : 0), 0);
        const adjSweeps = rawSweeps.map((deg) => {
          if (deg < minSweep) return minSweep;
          if (donorTotal > 0 && deg > minSweep + 10) {
            return deg - deficit * ((deg - minSweep) / donorTotal);
          }
          return deg;
        });
        let startDeg = 0;
        const gapDeg = nonZero.length > 1 ? 2.5 : 0;
        nonZero.forEach((it, idx) => {
          const sweepDeg = adjSweeps[idx];
          const aStart = startDeg + gapDeg / 2;
          const aEnd = startDeg + sweepDeg - gapDeg / 2;
          const safeEnd = aEnd > aStart + 1.5 ? aEnd : aStart + 1.5;
          const arc = svgEl("path", {
            d: donutArcPath(80, 80, r, aStart, Math.min(aStart + 359.5, safeEnd)),
            fill: "none",
            stroke: it.color,
            "stroke-width": 18,
            "stroke-linecap": "butt",
            class: "donut-arc",
          });
          arc.addEventListener("mousemove", (e) =>
            showTip(e, it.label, [
              `Giá trị: ${it.fmt(it.value)}`,
              `Tỷ trọng: ${((it.value / total) * 100).toFixed(1)}%`,
            ]),
          );
          arc.addEventListener("mouseleave", hideTip);
          svg.append(arc);
          arcNodes.set(it.label, arc);
          startDeg += sweepDeg;
        });
      }

      const centerText = donutMode === "revenue" ? fmtShortVnd(total) + " ₫" : String(total);
      const centerSub = donutMode === "revenue" ? "Tổng dòng tiền" : "Tổng trạm";
      segsWrap.replaceChildren(
        svg,
        h("div", { class: "donut-center" }, h("strong", {}, centerText), h("span", {}, centerSub)),
      );
      legendWrap.replaceChildren(
        ...items.map((it) => {
          const share = total > 0 ? Math.round((it.value / total) * 100) : 0;
          const row = h(
            "div",
            {
              class: "donut-legend-row",
              onmouseenter: () => {
                const node = arcNodes.get(it.label);
                if (node) node.classList.add("is-hovered");
              },
              onmouseleave: () => {
                const node = arcNodes.get(it.label);
                if (node) node.classList.remove("is-hovered");
              },
            },
            h("span", { class: "donut-legend-label" }, h("i", { class: "chart-dot", style: `background:${it.color}` }), it.label),
            h("span", { class: "donut-legend-val" }, h("strong", {}, it.fmt(it.value)), h("small", {}, `${share}%`)),
          );
          return row;
        }),
      );
    };

    tabRev.onclick = () => {
      donutMode = "revenue";
      drawDonut();
    };
    tabLoad.onclick = () => {
      donutMode = "load";
      drawDonut();
    };
    drawDonut();

    const totalPorts = stations.reduce((sum, st) => sum + Number(st.portCount || 0), 0);
    const onlinePorts = stations.reduce((sum, st) => sum + Number(st.onlinePorts || 0), 0);
    const activeSessions = Number(summary.totalActiveSessions || 0);
    const avgUtil = summary.avgUtilizationPct == null ? 0 : Math.min(100, Math.max(0, Number(summary.avgUtilizationPct)));
    const onlinePct = totalPorts > 0 ? Math.round((onlinePorts / totalPorts) * 100) : 0;
    const chargingPct = totalPorts > 0 ? Math.min(100, Math.round((activeSessions / totalPorts) * 100)) : 0;

    const miniMeter = (label, valueText, fillPct, toneClass) =>
      h(
        "div",
        { class: "mini-meter-row" },
        h("div", { class: "mini-meter-head" }, h("span", {}, label), h("strong", {}, valueText)),
        h("div", { class: "mini-meter-track" }, h("div", { class: `mini-meter-fill ${toneClass}`, style: `width:${fillPct}%` })),
      );

    const miniMetrics = h(
      "div",
      { class: "analytics-mini-metrics" },
      h("h4", { class: "analytics-subhead" }, "Hiệu suất & Cổng trực tuyến"),
      miniMeter("Hiệu suất khai thác TB", pct(summary.avgUtilizationPct), avgUtil, "is-teal"),
      miniMeter("Cổng trực tuyến", `${onlinePorts}/${totalPorts} cổng (${onlinePct}%)`, onlinePct, "is-ok"),
      miniMeter("Cổng đang có phiên", `${activeSessions}/${totalPorts} cổng (${chargingPct}%)`, chargingPct, "is-charging"),
    );

    const busiest = summary.busiestStation;
    const quietest = summary.quietestStation;
    const topRev = [...stations].sort((a, b) => Number(b.expectedRevenueVnd || 0) - Number(a.expectedRevenueVnd || 0))[0] || null;
    const shortName = (n) => String(n || "—").replace(/^Trạm sạc\s+/i, "");

    const insightRow = (tone, badge, name, metric) =>
      h(
        "div",
        { class: `analytics-insight-row ${tone}` },
        h(
          "div",
          { class: "analytics-insight-copy" },
          h("span", { class: "analytics-insight-badge" }, badge),
          h("strong", {}, shortName(name)),
        ),
        h("span", { class: "analytics-insight-metric" }, metric),
      );

    const highlights = h(
      "div",
      { class: "analytics-highlights" },
      h("h4", { class: "analytics-subhead" }, "Điểm nóng vận hành"),
      busiest ? insightRow("tone-bad", "Tải cao nhất", busiest.name, pct(busiest.utilizationPct)) : null,
      topRev && Number(topRev.expectedRevenueVnd || 0) > 0
        ? insightRow("tone-charging", "Dự kiến cao nhất", topRev.name, fmtShortVnd(topRev.expectedRevenueVnd) + " ₫")
        : null,
      quietest && quietest.stationId !== busiest?.stationId
        ? insightRow("tone-good", "Nhiều dư địa", quietest.name, pct(quietest.utilizationPct))
        : null,
    );

    return h(
      "section",
      { class: "analytics-chart-card analytics-donut-card" },
      h(
        "div",
        { class: "analytics-chart-head" },
        h("div", {}, h("h3", {}, "Phân bổ trực quan"), h("p", { class: "muted" }, "Chuyển nhanh giữa cơ cấu doanh thu và tải trạm")),
        h("div", { class: "chart-switch" }, tabRev, tabLoad),
      ),
      h("div", { class: "donut-layout" }, segsWrap, legendWrap),
      miniMetrics,
      highlights,
    );
  }

  function buildTimelineCard(data, dashboard) {
    const timeline = data.revenueTimeline || [];
    const winLabel = data.windowLabel;
    const picker = h("select", {"aria-label":"Thời gian xu hướng doanh thu",style:"width:auto;max-width:100%"},
      h("option",{value:""},"Theo bộ lọc chung"),
      windowDefs.map(([key,label])=>h("option",{value:key},label)));
    picker.value=trendWindow || "";
    const error=h("span",{role:"status",class:"muted"});
    picker.onchange=async()=>{
      const next=picker.value;
      picker.disabled=true;
      error.textContent="Đang tải…";
      try {
        const result=!next || next===currentWindow ? dashboard :
          await u.api("/operator/analytics/utilization?window="+encodeURIComponent(next));
        if(!picker.isConnected)return;
        trendWindow=next || null;
        tooltip.hidden=true;
        const replacement=buildTimelineCard(result,dashboard);
        card.replaceWith(replacement);
        replacement.querySelector("select").focus({preventScroll:true});
      } catch {
        picker.value=trendWindow || "";
        picker.disabled=false;
        error.textContent="Không tải được xu hướng. Vui lòng thử lại.";
      }
    };
    const w = 640;
    const ht = 210;
    const padL = 48;
    const padR = 18;
    const padT = 18;
    const padB = 34;
    const innerW = w - padL - padR;
    const innerH = ht - padT - padB;
    const maxV = Math.max(
      1000,
      ...timeline.map((p) => Math.max(Number(p.actualVnd || 0), Number(p.projectedVnd || 0))),
    );
    const xOf = (i) =>
      timeline.length <= 1 ? padL + innerW / 2 : padL + (i / (timeline.length - 1)) * innerW;
    const yOf = (v) => padT + innerH - (Math.max(0, v) / maxV) * innerH;

    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${ht}`, class: "timeline-svg", role: "img", "aria-label": "Biểu đồ xu hướng doanh thu" });
    const defs = svgEl("defs", {},
      svgEl("linearGradient", { id: "grad-proj", x1: 0, y1: 0, x2: 0, y2: 1 },
        svgEl("stop", { offset: "0%", "stop-color": "#0ea5e9", "stop-opacity": 0.35 }),
        svgEl("stop", { offset: "100%", "stop-color": "#0ea5e9", "stop-opacity": 0.02 }),
      ),
      svgEl("linearGradient", { id: "grad-actual", x1: 0, y1: 0, x2: 0, y2: 1 },
        svgEl("stop", { offset: "0%", "stop-color": "#10b981", "stop-opacity": 0.32 }),
        svgEl("stop", { offset: "100%", "stop-color": "#10b981", "stop-opacity": 0.02 }),
      ),
    );
    svg.append(defs);

    for (let g = 0; g <= 3; g++) {
      const y = padT + (innerH * g) / 3;
      const val = maxV * (1 - g / 3);
      svg.append(svgEl("line", { x1: padL, x2: w - padR, y1: y, y2: y, stroke: "var(--line, #e2e8f0)", "stroke-dasharray": "4 4", opacity: 0.7 }));
      const lbl = svgEl("text", { x: padL - 8, y: y + 4, "text-anchor": "end", class: "chart-axis-text" }, fmtShortVnd(val));
      svg.append(lbl);
    }

    if (timeline.length) {
      const projPts = timeline.map((p, i) => [xOf(i), yOf(p.projectedVnd || 0)]);
      const actPts = timeline.map((p, i) => [xOf(i), yOf(p.actualVnd || 0)]);
      const toLine = (pts) => pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      const toArea = (pts) =>
        `${toLine(pts)} L${pts.at(-1)[0].toFixed(1)},${(padT + innerH).toFixed(1)} L${pts[0][0].toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

      svg.append(svgEl("path", { d: toArea(projPts), fill: "url(#grad-proj)", class: "timeline-area" }));
      svg.append(svgEl("path", { d: toArea(actPts), fill: "url(#grad-actual)", class: "timeline-area" }));
      svg.append(svgEl("path", { d: toLine(projPts), fill: "none", stroke: "#0ea5e9", "stroke-width": 2.8, "stroke-linecap": "round", "stroke-linejoin": "round", class: "timeline-line" }));
      svg.append(svgEl("path", { d: toLine(actPts), fill: "none", stroke: "#10b981", "stroke-width": 2.8, "stroke-linecap": "round", "stroke-linejoin": "round", class: "timeline-line" }));

      timeline.forEach((pt, i) => {
        const [px, py] = projPts[i];
        const [, ay] = actPts[i];
        svg.append(svgEl("text", { x: px, y: ht - 10, "text-anchor": "middle", class: "chart-axis-text" }, pt.label));
        const pDot = svgEl("circle", { cx: px, cy: py, r: 4.5, fill: "#0ea5e9", stroke: "#fff", "stroke-width": 2, class: "timeline-dot" });
        const aDot = svgEl("circle", { cx: px, cy: ay, r: 4.5, fill: "#10b981", stroke: "#fff", "stroke-width": 2, class: "timeline-dot" });
        const onMove = (e) =>
          showTip(e, `Mốc ${pt.label}`, [
            `Dự kiến: ${fmtVnd(pt.projectedVnd)}`,
            `Thực tế: ${fmtVnd(pt.actualVnd)}`,
            `Phiên sạc: ${pt.sessions} · Đặt trước: ${pt.bookings}`,
          ]);
        pDot.addEventListener("mousemove", onMove);
        pDot.addEventListener("mouseleave", hideTip);
        aDot.addEventListener("mousemove", onMove);
        aDot.addEventListener("mouseleave", hideTip);
        svg.append(pDot, aDot);
      });
    }

    const card = h(
      "section",
      { class: "analytics-chart-card analytics-chart-full" },
      h(
        "div",
        { class: "analytics-chart-head" },
        h("div", {}, h("h3", {}, `Xu hướng doanh thu · ${winLabel}`), h("p", { class: "muted" }, "Rê chuột vào từng điểm để xem chi tiết doanh thu thực tế và dự kiến")),
        picker,error,
        h(
          "div",
          { class: "chart-legend" },
          h("span", {}, h("i", { class: "chart-dot is-charging" }), "Dự kiến"),
          h("span", {}, h("i", { class: "chart-dot is-actual" }), "Thực tế"),
        ),
      ),
      svg,
    );
    return card;
  }

  async function refresh() {
    const request=++refreshId;
    details.replaceChildren();
    revenueHeroWrap.replaceChildren();
    kpiWrap.replaceChildren();
    chartsWrap.replaceChildren();
    stationPager.hidden = true;
    await u.load(stationListWrap, async () => {
      const getWindow=key=>u.api("/operator/analytics/utilization?window="+encodeURIComponent(key));
      const [data,trend]=await Promise.all([getWindow(currentWindow),
        trendWindow && trendWindow!==currentWindow ? getWindow(trendWindow).catch(()=>null) : null]);
      if(request!==refreshId)return;
      if(!trend && trendWindow!==currentWindow)trendWindow=null;
      const s = data.summary || {};
      const th = data.thresholds || { highPct: 60, lowPct: 15, waitlistHigh: 1 };
      const cachedStations = data.stations || [];
      live.stations(cachedStations);
      const winLabel = data.windowLabel || "2 giờ (trực tiếp)";
      const time = new Date(data.generatedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
      details.textContent =
        "Cập nhật " + time + " (giờ Việt Nam). Trong khung " + winLabel +
        ", các trạm sử dụng " + pct(s.avgUtilizationPct) +
        " tổng công suất thời gian. Doanh thu dự kiến được tính từ công suất định mức × thời lượng còn/đã đặt của các phiên đang sạc và lịch đặt trước tại các trạm được phân công." +
        (s.unclassifiedCount ? " Chưa đủ dữ liệu công suất cho " + s.unclassifiedCount + " trạm." : "");

      revenueHeroWrap.replaceChildren(
        h(
          "article",
          { class: "rev-hero-card is-projected" },
          h("div", { class: "rev-hero-kicker" }, "DOANH THU DỰ KIẾN (ĐANG SẠC & ĐẶT TRƯỚC)"),
          h("div", { class: "rev-hero-value" }, fmtVnd(s.totalExpectedRevenueVnd)),
          h(
            "div",
            { class: "rev-hero-chips" },
            h("span", { class: "rev-chip is-charging" }, `Đang sạc: ${fmtVnd(s.totalChargingProjectedVnd)} (${s.totalActiveSessions || 0} phiên)`),
            h("span", { class: "rev-chip is-scheduled" }, `Đặt trước: ${fmtVnd(s.totalScheduledProjectedVnd)} (${s.totalUpcomingBookings || 0} lịch)`),
          ),
        ),
        h(
          "article",
          { class: "rev-hero-card is-actual" },
          h("div", { class: "rev-hero-kicker" }, "DOANH THU THỰC TẾ ĐÃ GHI NHẬN"),
          h("div", { class: "rev-hero-value" }, fmtVnd(s.totalActualRevenueVnd)),
          h(
            "div",
            { class: "rev-hero-chips" },
            h("span", { class: "rev-chip is-actual" }, `Trong khung ${winLabel}: ${fmtVnd(s.totalWindowActualRevenueVnd)}`),
            h("span", { class: "rev-chip" }, `Tạm tính điện đã tiêu thụ: ${fmtVnd(s.totalChargingAccruedVnd)}`),
          ),
        ),
      );

      kpiWrap.replaceChildren(
        kpiBox("Trạm tải cao", String(s.overloadedCount || 0), `Từ ${th.highPct}% hoặc có ít nhất ${th.waitlistHigh} lượt chờ`, "tone-bad"),
        kpiBox("Trạm ổn định", String(s.balancedCount || 0), `Từ ${th.lowPct}% đến dưới ${th.highPct}% và không có lượt chờ`, "tone-good"),
        kpiBox("Trạm tải thấp", String(s.underutilizedCount || 0), `Dưới ${th.lowPct}% và không có lượt chờ`, "tone-muted"),
        kpiBox("Đang chờ", String(s.totalWaitlist || 0), `Trên ${s.totalStations || 0} trạm đang theo dõi`, "tone-warn"),
      );

      chartsWrap.replaceChildren(
        buildRevenueBarsCard(cachedStations),
        buildDonutCard(s, cachedStations),
        buildTimelineCard(trend || data, data),
      );

      if (!cachedStations.length) {
        stationPager.replaceChildren();
        stationPager.hidden = true;
        stationListWrap.replaceChildren(u.note("Chưa có dữ liệu trạm để thống kê."));
        return;
      }
      renderPagination({
        items: cachedStations,
        page: 1,
        pageSize: 5,
        target: stationListWrap,
        pagerContainer: stationPager,
        unitLabel: "trạm",
        scrollAnchor: stationListWrap,
        renderItem: (st) => {
          const tone =
            st.loadCategory === "OVERLOADED"
              ? "is-off"
              : st.loadCategory !== "BALANCED"
                ? "is-muted"
                : "is-ok";
          const card = u.card(
            st.name,
            `${st.address} · ${st.onlinePorts}/${st.portCount} cổng trực tuyến · Giờ đặt phổ biến: ${st.peakHour}`,
            h(
              "div",
              { class: "util-bar-wrap" },
              h(
                "div",
                { class: "util-bar-track" },
                h("div", {
                  class: `util-bar-fill ${st.loadCategory}`,
                  style: `width:${st.utilizationPct ?? 0}%`,
                }),
              ),
              h("strong", {}, pct(st.utilizationPct)),
            ),
            h(
              "div",
              { class: "p2-spec-chips" },
              ...(st.power ? [
                h("span",{class:"p2-spec-chip"},"Giới hạn trạm: "+kw(st.power.limit)),
                h("span",{class:"p2-spec-chip"},"Phân bổ A/B: "+kw(st.power.allocated)+" / "+kw(Math.max(0,st.power.limit-st.power.reserved))),
                st.power.reserved ? h("span",{class:"p2-spec-chip"},"Dành riêng cho ESP: "+kw(st.power.reserved)) : null,
              ] : [h("span",{class:"p2-spec-chip"},"Chưa có dữ liệu phân bổ công suất")]),
              h("span", { class: "p2-spec-chip rev-chip-inline is-charging" }, `Dự kiến: ${fmtVnd(st.expectedRevenueVnd)}`),
              h("span", { class: "p2-spec-chip" }, `Đang sạc: ${st.activeSessionsCount || 0}`),
              h("span", { class: "p2-spec-chip" }, `Đặt trước: ${st.upcomingBookingsCount || 0}`),
              h("span", { class: "p2-spec-chip rev-chip-inline is-actual" }, `Đã thu: ${fmtVnd(st.actualRevenueVnd)}`),
              h("span", { class: "p2-spec-chip" }, `Đặt hợp lệ: ${st.totalBookings}`),
              h("span", { class: "p2-spec-chip" }, `Hoàn tất: ${st.completedSessions}`),
              h("span", { class: "p2-spec-chip" }, `Hàng chờ: ${st.waitlistCount}`),
              h("span", { class: "p2-spec-chip" }, `Sản lượng: ${st.totalEnergyKwh.toLocaleString("vi-VN", { maximumFractionDigits: 3 })} kWh`),
            ),
            h("p", { class: "muted", style: "margin:8px 0 0;font-size:.82rem" }, `Gợi ý vận hành: ${st.recommendation}`),
          );
          card.classList.add(tone.replace(/^is-/, "tone-"));
          const heading = card.querySelector(".p2-record-heading");
          if (heading) {
            heading.append(h("span", { class: `p2-status-pill ${tone}` }, st.loadLabel));
          }
          return card;
        },
      });
    });
  }

  await refresh();
}
