import { ui, list } from "./common.js";
import {
  mountOpsMap,
  openOpsStationEditor,
  opsStationStateInfo,
  opsIsFaultStation,
  opsHasAnyIncident,
  OPS_PILLAR_META,
} from "./ops-map.js?v=7";

export async function stationStatusMap(context) {
  const u = ui(context);
  const { h, target } = u;
  const isAdmin = () => u.getUser()?.role === "ADMIN";
  const apiPrefix = () => (isAdmin() ? "/admin" : "/operator");

  let allStations = [];
  let statusFilter = "ALL";
  let searchQuery = "";
  let mapCtrl = null;
  let timer = null;
  let firstFit = true;
  let inFlight = false;

  const kpiTotal = h("strong", {}, "0");
  const kpiOk = h("strong", {}, "0");
  const kpiBusy = h("strong", {}, "0");
  const kpiPaused = h("strong", {}, "0");
  const kpiIncident = h("strong", {}, "0");

  const kpis = h(
    "div",
    { class: "admin-map-kpis ops-map-kpis" },
    h("div", { class: "admin-map-kpi" }, h("span", {}, "Tổng trạm"), kpiTotal),
    h("div", { class: "admin-map-kpi is-ok" }, h("span", {}, "Còn cổng trống"), kpiOk),
    h("div", { class: "admin-map-kpi is-busy" }, h("span", {}, "Đang kín cổng"), kpiBusy),
    h("div", { class: "admin-map-kpi is-warn" }, h("span", {}, "Bảo trì / ngừng"), kpiPaused),
    h("div", { class: "admin-map-kpi is-fault" }, h("span", {}, "Trụ có sự cố"), kpiIncident),
  );

  const countAll = h("span", { class: "cfg-tab-count" }, "0");
  const countOk = h("span", { class: "cfg-tab-count" }, "0");
  const countBusy = h("span", { class: "cfg-tab-count" }, "0");
  const countPaused = h("span", { class: "cfg-tab-count" }, "0");
  const countIncident = h("span", { class: "cfg-tab-count" }, "0");

  const filterBtns = [
    ["ALL", "Tất cả", countAll],
    ["AVAILABLE", "Còn trống", countOk],
    ["BUSY", "Kín cổng", countBusy],
    ["PAUSED", "Bảo trì / ngừng", countPaused],
    ["INCIDENT", "Sự cố / báo cáo", countIncident],
  ].map(([key, label, badgeEl]) =>
    h(
      "button",
      {
        type: "button",
        class: `cfg-filter-pill${key === "ALL" ? " is-active" : ""}`,
        "data-filter": key,
        onclick: () => {
          statusFilter = key;
          filterBtns.forEach((b) =>
            b.classList.toggle("is-active", b.dataset.filter === key),
          );
          render(false);
        },
      },
      h("span", {}, label),
      badgeEl,
    ),
  );

  const searchInput = h("input", {
    type: "search",
    class: "cfg-search-input",
    placeholder: "Tìm theo tên trạm, địa chỉ hoặc trụ…",
    "aria-label": "Tìm trạm trên bản đồ vận hành",
  });
  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    render(false);
  });

  const lastSyncEl = h("span", { class: "muted", style: "font-size:.78rem" }, "");

  const toolbar = h(
    "div",
    { class: "cfg-toolbar" },
    h(
      "div",
      { class: "cfg-toolbar-left" },
      h("div", { class: "cfg-search-box" }, searchInput),
      h("div", { class: "cfg-filter-group" }, ...filterBtns),
    ),
    h(
      "div",
      { class: "cfg-toolbar-right" },
      lastSyncEl,
      u.button("Làm mới", () => refresh(false), "secondary"),
    ),
  );

  const mapHost = h("div", { class: "admin-map-host" });
  const listHost = h("div", { class: "admin-map-grid" });

  target.replaceChildren(kpis, toolbar, mapHost, listHost);

  function filteredStations() {
    return allStations.filter((st) => {
      const info = opsStationStateInfo(st);
      if (statusFilter === "AVAILABLE" && info.key !== "AVAILABLE") return false;
      if (statusFilter === "BUSY" && info.key !== "BUSY") return false;
      if (statusFilter === "PAUSED" && info.key !== "PAUSED") return false;
      if (statusFilter === "INCIDENT" && !opsHasAnyIncident(st)) return false;
      if (searchQuery) {
        const pillarText = (st.pillars || [])
          .map((p) => `${p.label || ""} ${p.code || ""} ${p.incidentLabel || ""} ${p.faultLabel || ""}`)
          .join(" ");
        const hay = `${st.name || ""} ${st.address || ""} ${st.faultLabel || ""} ${pillarText}`.toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    });
  }

  function handleEditStation(stationId) {
    void openOpsStationEditor(u, stationId, {
      apiPrefix: apiPrefix(),
      onChanged: () => refresh(true),
    });
  }

  function render(refit = false) {
    const total = allStations.length;
    const okCount = allStations.filter((s) => opsStationStateInfo(s).key === "AVAILABLE").length;
    const busyCount = allStations.filter((s) => opsStationStateInfo(s).key === "BUSY").length;
    const pausedCount = allStations.filter((s) => opsStationStateInfo(s).key === "PAUSED").length;
    const incidentCount = allStations.filter(opsHasAnyIncident).length;

    kpiTotal.textContent = String(total);
    kpiOk.textContent = String(okCount);
    kpiBusy.textContent = String(busyCount);
    kpiPaused.textContent = String(pausedCount);
    kpiIncident.textContent = String(incidentCount);

    countAll.textContent = String(total);
    countOk.textContent = String(okCount);
    countBusy.textContent = String(busyCount);
    countPaused.textContent = String(pausedCount);
    countIncident.textContent = String(incidentCount);

    const items = filteredStations();
    const mapTitle = isAdmin()
      ? "Bản đồ vận hành toàn hệ thống — xem & sửa trực tiếp (tự cập nhật mỗi 6 giây)"
      : "Bản đồ vận hành các trạm quản lý — xem & sửa trực tiếp (tự cập nhật mỗi 6 giây)";

    if (!mapCtrl) {
      mapCtrl = mountOpsMap(mapHost, items, {
        title: mapTitle,
        height: 580,
        actionLabel: "Xem & Sửa trạm",
        showDistance: false,
        onEditStation: handleEditStation,
      });
      firstFit = false;
    } else {
      mapCtrl.update(items, { refit: refit || firstFit });
      firstFit = false;
    }

    if (!items.length) {
      listHost.replaceChildren(
        u.note("Không có trạm sạc nào khớp với bộ lọc hiện tại."),
      );
      return;
    }

    const sorted = [...items].sort((a, b) => {
      const rank = (s) =>
        opsIsFaultStation(s)
          ? 0
          : opsHasAnyIncident(s)
            ? 1
            : opsStationStateInfo(s).key === "PAUSED"
              ? 2
              : opsStationStateInfo(s).key === "BUSY"
                ? 3
                : 4;
      return rank(a) - rank(b) || (a.name || "").localeCompare(b.name || "");
    });

    listHost.replaceChildren(
      ...sorted.map((s) => {
        const info = opsStationStateInfo(s);
        const pillarChips = (s.pillars || []).map((pl) => {
          const pm = OPS_PILLAR_META[pl.status] || {
            label: pl.status || "Sẵn sàng",
            tone: "is-ok",
          };
          return h(
            "span",
            { class: `admin-pillar-chip ${pm.tone}${pl.hasIncident ? " has-incident" : ""}` },
            pl.hasIncident ? "⚠ " : "",
            `${pl.label || pl.code}: ${pl.incidentLabel || pl.faultLabel || pm.label}`,
          );
        });
        return h(
          "article",
          { class: `state-card admin-map-card ${info.cardTone}` },
          h(
            "div",
            { class: "admin-map-card-head" },
            h(
              "div",
              {},
              h("h3", {}, s.name),
              h("p", { class: "muted" }, s.address || "—"),
            ),
            h("span", { class: `p2-status-pill ${info.pillTone}` }, info.label),
          ),
          s.faultReason
            ? h(
                "div",
                { class: "map-popup-fault-banner", style: "margin-bottom:0" },
                h("strong", {}, s.faultLabel || "Cảnh báo sự cố"),
                h("span", {}, s.faultReason),
              )
            : Number(s.openReportCount || 0) > 0
              ? h(
                  "div",
                  { class: "map-popup-fault-banner is-report", style: "margin-bottom:0" },
                  h("strong", {}, `Có ${s.openReportCount} báo cáo sự cố từ khách`),
                )
              : null,
          pillarChips.length
            ? h("div", { class: "admin-map-pillar-chips" }, ...pillarChips)
            : h(
                "p",
                { class: "muted", style: "font-size:.78rem;margin:0" },
                "Chưa có dữ liệu trụ sạc.",
              ),
          h(
            "div",
            {
              style:
                "display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:auto",
            },
            h(
              "span",
              { class: "muted", style: "font-size:.78rem;font-weight:600" },
              `${info.pinClass === "pin-off" || info.pinClass === "pin-fault" ? 0 : (s.availablePorts ?? 0)}/${s.totalPorts ?? 0} cổng trống${Number(s.busyPorts || 0) > 0 ? ` · ${s.busyPorts} đang sạc` : ""}`,
            ),
            h(
              "div",
              { style: "display:flex;gap:6px" },
              u.button(
                "Định vị",
                () => mapCtrl?.focus(s.stationId),
                "secondary small",
              ),
              u.button(
                "Xem & Sửa",
                () => handleEditStation(s.stationId),
                "primary small",
              ),
            ),
          ),
        );
      }),
    );
  }

  async function refresh(silent = false) {
    if (!target.isConnected) {
      cleanup();
      return;
    }
    if (silent && inFlight) return;
    inFlight = true;
    const run = async () => {
      const url = isAdmin()
        ? "/stations?radiusKm=20000&includeUnavailable=1"
        : "/operator/stations";
      const data = await u.api(url);
      if (!target.isConnected) {
        cleanup();
        return;
      }
      allStations = list(data);
      const nowStr = new Date().toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      lastSyncEl.textContent = `Cập nhật ${nowStr}`;
      render(false);
    };
    try {
      if (silent) {
        try {
          await run();
        } catch {}
      } else {
        await u.load(listHost, run);
      }
    } finally {
      inFlight = false;
    }
  }

  function cleanup() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (mapCtrl) {
      mapCtrl.destroy();
      mapCtrl = null;
    }
  }

  await refresh(false);

  timer = setInterval(() => {
    if (!target.isConnected) {
      cleanup();
      return;
    }
    if (document.hidden || target.closest("[hidden]")) return;
    void refresh(true);
  }, 6000);
}
