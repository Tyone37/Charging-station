import { enc } from "./common.js";
import { stationPhotoUrl, directionsUrl, formatDistance } from "../map-view.js?v=status6";

const OPS_SVG = {
  pin: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`,
  bolt: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>`,
  plug: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>`,
  route: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>`,
  edit: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  nav: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>`,
  flame: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>`,
  warning: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`,
  expand: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
  minimize: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`,
  wrench: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
  ban: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/></svg>`,
};

const INCIDENT_REASON_LABELS = {
  HANDOVER_MISSING: "Chưa xác nhận bàn giao cổng",
  MAINTENANCE_BLOCKER: "Phiên hoặc bàn giao đang chặn bảo trì",
  DEVICE_FAULT: "Thiết bị báo lỗi",
  AWAITING_START_PROOF: "Chưa có chứng cứ bắt đầu",
  AWAITING_STOP_PROOF: "Chưa có chứng cứ đã dừng",
  AWAITING_START: "Chờ thiết bị xác nhận bắt đầu",
  AWAITING_STOP: "Chờ thiết bị xác nhận dừng",
  AWAITING_FINAL_METER: "Chưa có số đo cuối",
  MISSING_FINAL_METER: "Chưa có số đo cuối",
  MISSING_STOP: "Chưa xác minh thời điểm dừng",
  START_FAILURE_WITHOUT_RELEASE_PROOF: "Bắt đầu thất bại nhưng chưa xác minh cổng trống",
  STOP_FAILED: "Thiết bị chưa dừng thành công",
  EVENT_CONFLICT: "Thông tin sự kiện không nhất quán",
  COMMAND_PROOF_CONFLICT: "Kết quả lệnh không nhất quán",
  METER_SEQUENCE_CONFLICT: "Thứ tự hoặc số đo không nhất quán",
  FINAL_METER_CONFLICT: "Số đo cuối không nhất quán",
  LEGACY_CONFLICT: "Hồ sơ trước đây cần đối chiếu",
  MISSING_PROOF: "Thiếu bằng chứng xác minh từ thiết bị",
};

function formatIncidentReason(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  return INCIDENT_REASON_LABELS[text] || text;
}

export const OPS_PILLAR_META = {
  FIRE: { label: "Sự cố cháy", tone: "is-fault" },
  SHORT_CIRCUIT: { label: "Sự cố ngắn mạch", tone: "is-fault" },
  MAINTENANCE: { label: "Bảo trì", tone: "is-warn" },
  OUT_OF_SERVICE: { label: "Tạm ngừng", tone: "is-off" },
  BUSY: { label: "Đang kín cổng", tone: "is-warn" },
  AVAILABLE: { label: "Sẵn sàng", tone: "is-ok" },
};

const OPS_PORT_META = {
  AVAILABLE: { label: "Trống", tone: "is-ok" },
  BUSY: { label: "Đang sạc", tone: "is-warn" },
  OFFLINE: { label: "Mất kết nối", tone: "is-muted" },
  MAINTENANCE: { label: "Bảo trì", tone: "is-warn" },
  OUT_OF_SERVICE: { label: "Tạm ngừng", tone: "is-off" },
  FIRE: { label: "Cháy", tone: "is-fault" },
  SHORT_CIRCUIT: { label: "Ngắn mạch", tone: "is-fault" },
};

const moneyVnd = (value) => {
  try {
    return `${new Intl.NumberFormat("vi-VN").format(BigInt(value ?? "0"))} ₫`;
  } catch {
    return "—";
  }
};

const formatKw = (watts) => {
  const n = Number(watts);
  if (!Number.isFinite(n) || n <= 0) return "";
  return `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(n / 1000)} kW`;
};

export function opsIsFaultStation(s) {
  const eff = s?.effectiveStatus || s?.serviceStatus;
  return (
    eff === "FIRE" ||
    eff === "SHORT_CIRCUIT" ||
    s?.faultKind === "FIRE" ||
    s?.faultKind === "SHORT_CIRCUIT"
  );
}

export function opsHasAnyIncident(s) {
  return Boolean(
    opsIsFaultStation(s) ||
      s?.hasPillarIncident ||
      Number(s?.incidentPillarCount || 0) > 0 ||
      Number(s?.openReportCount || 0) > 0 ||
      Number(s?.openIncidentCount || 0) > 0 ||
      (s?.pillars || []).some((p) => p.hasIncident),
  );
}

export function opsStationStateInfo(station) {
  const eff = station?.effectiveStatus || station?.serviceStatus;
  if (eff === "FIRE" || station?.faultKind === "FIRE") {
    return {
      key: "FAULT",
      cardTone: "tone-fault",
      pinClass: "pin-fault",
      pillTone: "is-fault",
      label: station?.faultLabel || "Sự cố cháy",
    };
  }
  if (eff === "SHORT_CIRCUIT" || station?.faultKind === "SHORT_CIRCUIT") {
    return {
      key: "FAULT",
      cardTone: "tone-fault",
      pinClass: "pin-fault",
      pillTone: "is-fault",
      label: station?.faultLabel || "Sự cố ngắn mạch",
    };
  }
  if (eff && eff !== "AVAILABLE") {
    return {
      key: "PAUSED",
      cardTone: "tone-off",
      pinClass: "pin-off",
      pillTone: "is-off",
      label: eff === "MAINTENANCE" ? "Đang bảo trì" : "Tạm ngừng phục vụ",
    };
  }
  const total = Number(station?.totalPorts ?? 0);
  const avail = Number(station?.availablePorts ?? 0);
  if (total > 0 && avail === 0) {
    return {
      key: "BUSY",
      cardTone: "tone-warn",
      pinClass: "pin-warn",
      pillTone: "is-warn",
      label: "Đang kín cổng",
    };
  }
  return {
    key: "AVAILABLE",
    cardTone: "tone-ok",
    pinClass: "pin-ok",
    pillTone: "is-ok",
    label: "Còn cổng trống",
  };
}

function incidentIconSpec(kind) {
  if (kind === "FIRE") return { svg: OPS_SVG.flame, cls: "is-fault", title: "Sự cố cháy" };
  if (kind === "SHORT_CIRCUIT") return { svg: OPS_SVG.bolt, cls: "is-fault", title: "Sự cố ngắn mạch" };
  if (kind === "CUSTOMER_REPORT" || kind === "INCIDENT") {
    return { svg: OPS_SVG.warning, cls: "is-report", title: "Có báo cáo / sự cố" };
  }
  if (kind === "MAINTENANCE") return { svg: OPS_SVG.wrench, cls: "is-warn", title: "Đang bảo trì" };
  if (kind === "OUT_OF_SERVICE") return { svg: OPS_SVG.ban, cls: "is-off", title: "Tạm ngừng phục vụ" };
  return null;
}

function makeIncidentIconNode(kind, label) {
  const spec = incidentIconSpec(kind);
  if (!spec) return null;
  const span = document.createElement("span");
  span.className = `ops-pillar-alert-ico ${spec.cls}`;
  span.title = label || spec.title;
  span.setAttribute("aria-label", label || spec.title);
  span.innerHTML = spec.svg;
  return span;
}

function stationAlertBadgeHtml(s) {
  const fault = opsIsFaultStation(s);
  const incCount =
    Number(s?.incidentPillarCount || 0) ||
    (s?.pillars || []).filter((p) => p.hasIncident).length;
  const repCount = Number(s?.openReportCount || 0);
  const openInc = Number(s?.openIncidentCount || 0);
  if (!fault && !incCount && !repCount && !openInc) return "";
  const count = fault ? (incCount || 1) : incCount || repCount || openInc;
  const cls = fault
    ? "is-fault"
    : repCount > 0 || openInc > 0
      ? "is-report"
      : "is-warn";
  const svg =
    s?.faultKind === "FIRE" || s?.effectiveStatus === "FIRE"
      ? OPS_SVG.flame
      : s?.faultKind === "SHORT_CIRCUIT" || s?.effectiveStatus === "SHORT_CIRCUIT"
        ? OPS_SVG.bolt
        : repCount > 0 || openInc > 0
          ? OPS_SVG.warning
          : OPS_SVG.wrench;
  const tip = fault
    ? s.faultLabel || "Trụ gặp sự cố"
    : `${count} trụ có sự cố / cảnh báo`;
  return `<span class="ev-map-pin-alert ${cls}" title="${String(tip).replace(/"/g, "&quot;")}">${svg}<b>${count}</b></span>`;
}

function buildOpsPopupNode(s, onEditStation, opts = {}) {
  const st = opsStationStateInfo(s);
  const popupRoot = document.createElement("div");
  popupRoot.className = `state-card map-popup-card has-photo ${st.cardTone}`;

  const cover = document.createElement("div");
  cover.className = "map-popup-cover";
  const coverImg = document.createElement("img");
  coverImg.src = stationPhotoUrl(s.stationId, s.imageUrl);
  coverImg.alt = s.name || "Trạm sạc xe điện";
  coverImg.loading = "lazy";
  const pill = document.createElement("span");
  pill.className = `status-pill ${st.pillTone} map-popup-cover-pill`;
  pill.innerHTML = `<span class="status-pill-dot"></span><span>${st.label}</span>`;
  cover.append(coverImg, pill);

  const body = document.createElement("div");
  body.className = "map-popup-body";

  const head = document.createElement("div");
  head.className = "map-popup-head";
  const thumbWrap = document.createElement("div");
  thumbWrap.className = "map-popup-thumb-wrap";
  const thumb = document.createElement("img");
  thumb.src = "./assets/station-icon-3d.jpg";
  thumb.alt = "";
  thumb.className = "map-popup-thumb";
  thumbWrap.append(thumb);
  const headText = document.createElement("div");
  headText.className = "map-popup-head-text";
  const title = document.createElement("h4");
  title.textContent = s.name;
  headText.append(title);
  head.append(thumbWrap, headText);

  const addr = document.createElement("p");
  addr.className = "map-popup-addr";
  const addrText = document.createElement("span");
  addrText.textContent = s.address || "";
  addr.innerHTML = OPS_SVG.pin;
  addr.append(addrText);

  let faultBanner = null;
  if (s.faultKind || s.faultReason) {
    faultBanner = document.createElement("div");
    faultBanner.className = "map-popup-fault-banner";
    const strong = document.createElement("strong");
    strong.textContent =
      s.faultLabel ||
      (s.faultKind === "SHORT_CIRCUIT" ? "Cảnh báo ngắn mạch" : "Cảnh báo cháy");
    faultBanner.append(strong);
    if (s.faultReason) {
      const reason = document.createElement("span");
      reason.textContent = s.faultReason;
      faultBanner.append(reason);
    }
  } else if (Number(s.openReportCount || 0) > 0) {
    faultBanner = document.createElement("div");
    faultBanner.className = "map-popup-fault-banner is-report";
    const strong = document.createElement("strong");
    strong.textContent = `Có ${s.openReportCount} báo cáo từ khách hàng`;
    faultBanner.append(strong);
  }

  const infoGrid = document.createElement("div");
  infoGrid.className = "map-popup-info-grid";

  const priceVal = s.currentPriceVndPerKwh ?? s.priceVndPerKwh;
  const priceBox = document.createElement("div");
  priceBox.className = "map-popup-info-box is-price";
  priceBox.innerHTML = `<div class="map-popup-info-label">${OPS_SVG.bolt}<span>Đơn giá sạc</span></div><strong>${moneyVnd(priceVal)}<small>/ kWh</small></strong>`;

  const total = Number(s.totalPorts ?? 0);
  const avail =
    st.pinClass === "pin-off" || st.pinClass === "pin-fault"
      ? 0
      : Number(s.availablePorts ?? 0);
  const ratio =
    st.pinClass === "pin-off" || st.pinClass === "pin-fault"
      ? 0
      : total > 0
        ? Math.round((avail / total) * 100)
        : 100;
  const portBox = document.createElement("div");
  portBox.className = "map-popup-info-box";
  const portsText = total > 0 ? `${avail} / ${total} <small>trống</small>` : "Sẵn sàng";
  portBox.innerHTML = `<div class="map-popup-info-label">${OPS_SVG.plug}<span>Trạng thái cổng</span></div><strong>${portsText}</strong><div class="map-popup-port-bar"><div class="map-popup-port-fill${avail === 0 && total > 0 ? " is-full" : ""}" style="width:${ratio}%"></div></div>`;

  infoGrid.append(priceBox, portBox);

  const meta = document.createElement("div");
  meta.className = "map-popup-meta";
  if (Number(s.busyPorts || 0) > 0) {
    const bChip = document.createElement("span");
    bChip.className = "map-popup-chip is-warn";
    bChip.innerHTML = `${OPS_SVG.bolt}<span>${s.busyPorts} cổng đang sạc</span>`;
    meta.append(bChip);
  }
  const incPillars = Number(s.incidentPillarCount || 0);
  if (incPillars > 0) {
    const fChip = document.createElement("span");
    fChip.className = `map-popup-chip ${opsIsFaultStation(s) ? "is-fault" : "is-warn"}`;
    fChip.innerHTML = `${OPS_SVG.warning}<span>${incPillars} trụ có sự cố</span>`;
    meta.append(fChip);
  }
  if (opts.showDistance !== false && Number.isFinite(s.distanceKm)) {
    const dist = document.createElement("span");
    dist.className = "map-popup-chip";
    dist.innerHTML = `${OPS_SVG.route}<span>${formatDistance(s.distanceKm)}</span>`;
    meta.append(dist);
  }

  let pillarsList = null;
  if (Array.isArray(s.pillars) && s.pillars.length > 0) {
    pillarsList = document.createElement("div");
    pillarsList.className = "map-popup-pillars";
    for (const pl of s.pillars.slice(0, 6)) {
      const pm = OPS_PILLAR_META[pl.status] || {
        label: pl.status || "Sẵn sàng",
        tone: "is-ok",
      };
      const row = document.createElement("div");
      row.className = `map-popup-pillar-row ${pm.tone}${pl.hasIncident ? " has-incident" : ""}`;
      const left = document.createElement("span");
      left.className = "map-popup-pillar-name";
      const dot = document.createElement("i");
      dot.className = `map-popup-pillar-dot ${pm.tone}`;
      const labelEl = document.createElement("span");
      labelEl.textContent = pl.label || pl.code || "Trụ sạc";
      left.append(dot, labelEl);
      if (pl.hasIncident) {
        const ico = makeIncidentIconNode(
          pl.incidentKind || pl.faultKind || pl.status,
          pl.incidentLabel || pl.faultLabel || pm.label,
        );
        if (ico) left.append(ico);
      }
      const right = document.createElement("span");
      right.className = "map-popup-pillar-state";
      right.textContent =
        pl.faultLabel ||
        (pl.openReportCount > 0 ? `${pm.label} · ${pl.openReportCount} báo cáo` : pm.label);
      row.append(left, right);
      pillarsList.append(row);
    }
    if (s.pillars.length > 6) {
      const more = document.createElement("div");
      more.className = "map-popup-pillar-more";
      more.textContent = `+${s.pillars.length - 6} trụ khác`;
      pillarsList.append(more);
    }
  }

  const actions = document.createElement("div");
  actions.className = "map-popup-actions";
  const actionLabel = opts.actionLabel === undefined ? "Xem & Sửa trạm" : opts.actionLabel;
  if (actionLabel !== null && onEditStation) {
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "map-popup-btn primary";
    editBtn.innerHTML = `${OPS_SVG.edit}<span>${actionLabel}</span>`;
    editBtn.addEventListener("click", () => onEditStation(s.stationId));
    actions.append(editBtn);
  }
  const dirLink = document.createElement("a");
  dirLink.className = "map-popup-btn secondary";
  dirLink.href = directionsUrl(s);
  dirLink.target = "_blank";
  dirLink.rel = "noopener noreferrer";
  dirLink.innerHTML = `${OPS_SVG.nav}<span>Chỉ đường</span>`;
  actions.append(dirLink);

  body.append(head, addr);
  if (faultBanner) body.append(faultBanner);
  body.append(infoGrid, meta);
  if (pillarsList) body.append(pillarsList);
  body.append(actions);
  popupRoot.append(cover, body);
  return popupRoot;
}

function installWheelHint(map) {
  let hintTimer;
  const el = map.getContainer();
  map.scrollWheelZoom.disable();
  el.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        map.scrollWheelZoom.enable();
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => map.scrollWheelZoom.disable(), 250);
      } else {
        el.classList.add("wheel-hint-active");
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => el.classList.remove("wheel-hint-active"), 1100);
      }
    },
    { passive: false },
  );
}

/**
 * Dedicated Operations Map for Manager & Admin roles.
 * Separates live fault/occupancy monitoring & inline station editing from customer explore map.
 */
export function mountOpsMap(container, stations = [], options = {}) {
  const {
    title = "Bản đồ giám sát vận hành",
    height = 560,
    onEditStation = null,
    actionLabel = "Xem & Sửa trạm",
    showDistance = true,
  } = options;

  const wrap = document.createElement("div");
  wrap.className = "map-section admin-status-map ops-map-wrap";

  const toolbar = document.createElement("div");
  toolbar.className = "map-toolbar";
  toolbar.innerHTML = `<div class="map-toolbar-title">${OPS_SVG.pin}<span>${title}</span></div>`;
  const btnGroup = document.createElement("div");
  btnGroup.className = "actions";
  btnGroup.style.gap = "6px";

  const hybridBtn = document.createElement("button");
  hybridBtn.type = "button";
  hybridBtn.className = "button primary small";
  hybridBtn.textContent = "Vệ tinh";

  const roadBtn = document.createElement("button");
  roadBtn.type = "button";
  roadBtn.className = "button secondary small";
  roadBtn.textContent = "Đường phố";

  const fsBtn = document.createElement("button");
  fsBtn.type = "button";
  fsBtn.className = "button secondary small";
  fsBtn.innerHTML = `${OPS_SVG.expand}<span>Phóng to</span>`;
  fsBtn.title = "Phóng to bản đồ toàn màn hình";
  fsBtn.setAttribute("aria-pressed", "false");

  btnGroup.append(hybridBtn, roadBtn, fsBtn);
  toolbar.append(btnGroup);

  const stage = document.createElement("div");
  stage.className = "admin-status-map-stage";

  const canvas = document.createElement("div");
  canvas.className = "admin-status-map-canvas";
  canvas.style.height = `${height}px`;

  const drawer = document.createElement("aside");
  drawer.className = "asm-fs-drawer";
  drawer.setAttribute("aria-label", "Danh sách trạm, trụ và cổng");

  const drawerHead = document.createElement("div");
  drawerHead.className = "asm-fs-drawer-head";
  const drawerTitleWrap = document.createElement("div");
  const drawerTitle = document.createElement("strong");
  drawerTitle.textContent = "Giám sát & Sửa trạm";
  const drawerCount = document.createElement("span");
  drawerCount.className = "asm-fs-count";
  drawerCount.textContent = "0";
  drawerTitleWrap.append(drawerTitle, drawerCount);
  const collapseBtn = document.createElement("button");
  collapseBtn.type = "button";
  collapseBtn.className = "button secondary small";
  collapseBtn.textContent = "Ẩn";
  drawerHead.append(drawerTitleWrap, collapseBtn);

  const drawerSearch = document.createElement("input");
  drawerSearch.type = "search";
  drawerSearch.className = "asm-fs-search";
  drawerSearch.placeholder = "Tìm trạm, trụ, cổng…";
  drawerSearch.setAttribute("aria-label", "Tìm nhanh trạm, trụ hoặc cổng");

  const drawerFilters = document.createElement("div");
  drawerFilters.className = "asm-fs-filters";

  const drawerList = document.createElement("div");
  drawerList.className = "asm-fs-list";

  drawer.append(drawerHead, drawerSearch, drawerFilters, drawerList);

  const reopenBtn = document.createElement("button");
  reopenBtn.type = "button";
  reopenBtn.className = "button primary small asm-fs-reopen";
  reopenBtn.textContent = "Danh sách trạm";
  reopenBtn.hidden = true;

  stage.append(canvas, drawer, reopenBtn);

  const legend = document.createElement("div");
  legend.className = "map-legend";
  legend.innerHTML = `
    <span><i class="map-legend-dot ok"></i>Còn cổng trống</span>
    <span><i class="map-legend-dot warn"></i>Đang kín cổng</span>
    <span><i class="map-legend-dot off"></i>Bảo trì / tạm ngừng</span>
    <span><i class="map-legend-dot fault"></i>Sự cố cháy / ngắn mạch</span>
    <span class="map-legend-alert-sample"><span class="ops-pillar-alert-ico is-report">${OPS_SVG.warning}</span>Trụ có sự cố / báo cáo</span>
  `;

  wrap.append(toolbar, stage, legend);
  container.replaceChildren(wrap);

  let mode = "hybrid";
  let tileLayer = null;
  let markersLayer = null;
  let map = null;
  let destroyed = false;
  let resizeTimer = null;
  let fitDone = false;
  let isFullscreen = false;
  let prevOverflow = "";
  let drawerCollapsed = false;
  let drawerQuery = "";
  let drawerFilter = "ALL";
  let expandedStationId = null;
  let currentStations = Array.isArray(stations) ? stations : [];
  const markers = new Map();

  const filterMeta = [
    ["ALL", "Tất cả"],
    ["AVAILABLE", "Còn trống"],
    ["BUSY", "Kín cổng"],
    ["PAUSED", "Bảo trì"],
    ["INCIDENT", "Sự cố"],
  ];

  const popupOptions = () => {
    const size = map ? map.getSize() : { x: 900, y: height };
    const leftPad = isFullscreen && !drawerCollapsed && size.x > 640 ? 390 : 24;
    return {
      maxWidth: Math.min(360, Math.max(250, size.x - leftPad - 24)),
      maxHeight: Math.max(440, size.y - 56),
      autoPan: true,
      autoPanPaddingTopLeft: [leftPad, 24],
      autoPanPaddingBottomRight: [24, 36],
      keepInView: true,
      className: "cardloangmau-popup",
    };
  };

  const editHandler = onEditStation
    ? (stationId) => {
        if (isFullscreen) setFullscreen(false);
        onEditStation(stationId);
      }
    : null;

  const setDrawerCollapsed = (collapsed) => {
    drawerCollapsed = Boolean(collapsed);
    drawer.classList.toggle("is-collapsed", drawerCollapsed);
    reopenBtn.hidden = !isFullscreen || !drawerCollapsed;
  };
  collapseBtn.addEventListener("click", () => setDrawerCollapsed(true));
  reopenBtn.addEventListener("click", () => setDrawerCollapsed(false));

  const applyTiles = (nextMode) => {
    mode = nextMode === "roadmap" ? "roadmap" : "hybrid";
    hybridBtn.className = `button ${mode === "hybrid" ? "primary" : "secondary"} small`;
    roadBtn.className = `button ${mode === "roadmap" ? "primary" : "secondary"} small`;
    if (!map || !window.L) return;
    if (tileLayer) map.removeLayer(tileLayer);
    const lyrs = mode === "hybrid" ? "y" : "m";
    tileLayer = window.L.tileLayer(
      `https://mt{s}.google.com/vt/lyrs=${lyrs}&x={x}&y={y}&z={z}&hl=vi`,
      {
        subdomains: ["0", "1", "2", "3"],
        maxZoom: 20,
        attribution: "&copy; Google Maps",
      },
    ).addTo(map);
  };

  const setFullscreen = (next) => {
    const target = Boolean(next);
    if (target === isFullscreen) return;
    isFullscreen = target;
    if (isFullscreen) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      wrap.classList.add("is-fullscreen");
      setDrawerCollapsed(false);
      renderDrawer();
    } else {
      document.body.style.overflow = prevOverflow;
      wrap.classList.remove("is-fullscreen");
      reopenBtn.hidden = true;
    }
    fsBtn.innerHTML = isFullscreen
      ? `${OPS_SVG.minimize}<span>Thu nhỏ</span>`
      : `${OPS_SVG.expand}<span>Phóng to</span>`;
    fsBtn.setAttribute("aria-pressed", String(isFullscreen));
    fsBtn.className = `button ${isFullscreen ? "primary" : "secondary"} small`;
    requestAnimationFrame(() => {
      if (destroyed || !map) return;
      map.invalidateSize({ animate: false, pan: false });
      for (const marker of markers.values()) {
        const popup = marker.getPopup();
        if (popup) Object.assign(popup.options, popupOptions());
        if (marker.isPopupOpen()) popup.update();
      }
    });
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape" && isFullscreen) setFullscreen(false);
  };
  document.addEventListener("keydown", onKeyDown);
  hybridBtn.addEventListener("click", () => applyTiles("hybrid"));
  roadBtn.addEventListener("click", () => applyTiles("roadmap"));
  fsBtn.addEventListener("click", () => setFullscreen(!isFullscreen));

  const matchesFilter = (s, key) => {
    const info = opsStationStateInfo(s);
    if (key === "AVAILABLE") return info.key === "AVAILABLE";
    if (key === "BUSY") return info.key === "BUSY";
    if (key === "PAUSED") return info.key === "PAUSED";
    if (key === "INCIDENT") return opsHasAnyIncident(s);
    return true;
  };

  const focusStation = (stationId, { openPopup = true } = {}) => {
    if (destroyed || !map) return;
    const marker = markers.get(stationId);
    if (!marker) return;
    if (!isFullscreen) wrap.scrollIntoView({ behavior: "smooth", block: "center" });
    map.closePopup();
    if (openPopup) {
      map.once("moveend", () => {
        if (!destroyed && map) marker.openPopup();
      });
    }
    const targetLatLng = marker.getLatLng();
    const zoom = Math.max(map.getZoom(), 16);
    if (isFullscreen && !drawerCollapsed && map.getSize().x > 640) {
      const pt = map.project(targetLatLng, zoom);
      pt.x -= 185;
      map.flyTo(map.unproject(pt, zoom), zoom, { duration: 0.55 });
    } else {
      map.flyTo(targetLatLng, zoom, { duration: 0.55 });
    }
  };

  const renderDrawer = () => {
    const counts = {
      ALL: currentStations.length,
      AVAILABLE: currentStations.filter((s) => matchesFilter(s, "AVAILABLE")).length,
      BUSY: currentStations.filter((s) => matchesFilter(s, "BUSY")).length,
      PAUSED: currentStations.filter((s) => matchesFilter(s, "PAUSED")).length,
      INCIDENT: currentStations.filter((s) => matchesFilter(s, "INCIDENT")).length,
    };
    drawerCount.textContent = String(counts.ALL);

    drawerFilters.replaceChildren(
      ...filterMeta.map(([key, label]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `asm-fs-filter${drawerFilter === key ? " is-active" : ""}${key === "INCIDENT" && counts.INCIDENT > 0 ? " has-fault" : ""}`;
        b.textContent = `${label} (${counts[key]})`;
        b.addEventListener("click", () => {
          drawerFilter = key;
          renderDrawer();
        });
        return b;
      }),
    );

    const q = drawerQuery.trim().toLowerCase();
    const items = currentStations
      .filter((s) => {
        if (!matchesFilter(s, drawerFilter)) return false;
        if (!q) return true;
        const pillarHay = (s.pillars || [])
          .map((p) => {
            const portHay = (p.ports || [])
              .map((pt) => `${pt.label || ""} ${pt.code || ""} ${pt.connectorType || ""}`)
              .join(" ");
            return `${p.label || ""} ${p.code || ""} ${p.incidentLabel || ""} ${portHay}`;
          })
          .join(" ");
        return `${s.name || ""} ${s.address || ""} ${s.faultLabel || ""} ${pillarHay}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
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

    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "asm-fs-empty";
      empty.textContent = "Không có trạm, trụ hoặc cổng khớp bộ lọc.";
      drawerList.replaceChildren(empty);
      return;
    }

    drawerList.replaceChildren(
      ...items.map((s) => {
        const st = opsStationStateInfo(s);
        const expanded = expandedStationId === s.stationId;
        const card = document.createElement("article");
        card.className = `state-card asm-fs-station ${st.cardTone}${expanded ? " is-expanded" : ""}`;

        const headBtn = document.createElement("button");
        headBtn.type = "button";
        headBtn.className = "asm-fs-station-btn";
        headBtn.setAttribute("aria-expanded", String(expanded));

        const topRow = document.createElement("div");
        topRow.className = "asm-fs-station-top";
        const nameWrap = document.createElement("span");
        nameWrap.className = "ops-fs-name-wrap";
        const nameEl = document.createElement("strong");
        nameEl.textContent = s.name || "Trạm sạc";
        nameWrap.append(nameEl);
        if (opsHasAnyIncident(s)) {
          const ico = makeIncidentIconNode(
            opsIsFaultStation(s)
              ? s.faultKind || s.effectiveStatus
              : Number(s.openReportCount || 0) > 0
                ? "CUSTOMER_REPORT"
                : "MAINTENANCE",
            "Trạm có trụ gặp sự cố hoặc cảnh báo",
          );
          if (ico) nameWrap.append(ico);
        }
        const pill = document.createElement("span");
        pill.className = `status-pill ${st.pillTone}`;
        pill.textContent = st.label;
        topRow.append(nameWrap, pill);

        const addrEl = document.createElement("div");
        addrEl.className = "asm-fs-station-addr";
        addrEl.textContent = s.address || "";

        const subEl = document.createElement("div");
        subEl.className = "asm-fs-station-sub";
        const avail = st.pinClass === "pin-off" || st.pinClass === "pin-fault" ? 0 : (s.availablePorts ?? 0);
        const total = s.totalPorts ?? 0;
        const pTotal = s.pillarsSummary?.total ?? (s.pillars || []).length;
        const incCount = Number(s.incidentPillarCount || 0);
        subEl.textContent = `${pTotal} trụ · ${avail}/${total} cổng trống${incCount > 0 ? ` · ${incCount} trụ sự cố` : ""}`;

        headBtn.append(topRow, addrEl, subEl);
        headBtn.addEventListener("click", () => {
          expandedStationId = expanded ? null : s.stationId;
          renderDrawer();
          focusStation(s.stationId, { openPopup: true });
        });
        card.append(headBtn);

        if (expanded) {
          const detailBox = document.createElement("div");
          detailBox.className = "asm-fs-detail";

          if (s.faultReason) {
            const banner = document.createElement("div");
            banner.className = "map-popup-fault-banner";
            banner.style.marginBottom = "8px";
            const strong = document.createElement("strong");
            strong.textContent = s.faultLabel || "Cảnh báo sự cố";
            const span = document.createElement("span");
            span.textContent = s.faultReason;
            banner.append(strong, span);
            detailBox.append(banner);
          }

          const pillars = Array.isArray(s.pillars) ? s.pillars : [];
          for (const pl of pillars) {
            const pm = OPS_PILLAR_META[pl.status] || { label: pl.status || "Sẵn sàng", tone: "is-ok" };
            const plBox = document.createElement("div");
            plBox.className = `asm-fs-pillar ${pm.tone}${pl.hasIncident ? " has-incident" : ""}`;

            const plHead = document.createElement("div");
            plHead.className = "asm-fs-pillar-head";
            const plNameWrap = document.createElement("span");
            plNameWrap.className = "ops-fs-name-wrap";
            const plName = document.createElement("strong");
            plName.textContent = pl.label || pl.code || "Trụ sạc";
            plNameWrap.append(plName);
            if (pl.hasIncident) {
              const ico = makeIncidentIconNode(
                pl.incidentKind || pl.faultKind || pl.status,
                pl.incidentLabel || pl.faultLabel || pm.label,
              );
              if (ico) plNameWrap.append(ico);
            }
            const plState = document.createElement("span");
            plState.className = `asm-port-pill ${pm.tone}`;
            plState.textContent = pl.incidentLabel || pl.faultLabel || pm.label;
            plHead.append(plNameWrap, plState);
            plBox.append(plHead);

            if (pl.incidentReason) {
              const rLine = document.createElement("div");
              rLine.className = "ops-pillar-reason";
              rLine.textContent = formatIncidentReason(pl.incidentReason);
              plBox.append(rLine);
            }

            const ports = Array.isArray(pl.ports) ? pl.ports : [];
            if (ports.length) {
              const portList = document.createElement("div");
              portList.className = "asm-fs-ports";
              for (const pt of ports) {
                const ptm = OPS_PORT_META[pt.status] || { label: pt.status || "Trống", tone: "is-ok" };
                const row = document.createElement("div");
                row.className = "asm-fs-port-row";
                const left = document.createElement("div");
                left.className = "asm-fs-port-info";
                const pLabel = document.createElement("span");
                pLabel.className = "asm-fs-port-name";
                pLabel.textContent = pt.label || pt.code || "Cổng sạc";
                const pMeta = document.createElement("small");
                pMeta.textContent = [pt.connectorType, formatKw(pt.ratedPowerW)].filter(Boolean).join(" · ");
                left.append(pLabel, pMeta);
                const badge = document.createElement("span");
                badge.className = `asm-port-pill ${ptm.tone}`;
                badge.textContent = ptm.label;
                row.append(left, badge);
                portList.append(row);
              }
              plBox.append(portList);
            }
            detailBox.append(plBox);
          }

          if (editHandler && actionLabel !== null) {
            const actBtn = document.createElement("button");
            actBtn.type = "button";
            actBtn.className = "button primary small asm-fs-action";
            actBtn.innerHTML = `${OPS_SVG.edit}<span>${actionLabel}</span>`;
            actBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              editHandler(s.stationId);
            });
            detailBox.append(actBtn);
          }

          card.append(detailBox);
        }

        return card;
      }),
    );
  };

  drawerSearch.addEventListener("input", () => {
    drawerQuery = drawerSearch.value;
    renderDrawer();
  });

  if (typeof window.L !== "undefined") {
    map = window.L.map(canvas, {
      center: [13.7559, 109.2155],
      zoom: 6,
      scrollWheelZoom: true,
      zoomControl: false,
    });
    installWheelHint(map);
    window.L.control.zoom({ position: "bottomright" }).addTo(map);
    applyTiles(mode);
    markersLayer = window.L.layerGroup().addTo(map);
  }

  function renderMarkers(nextStations = [], { refit = false } = {}) {
    currentStations = Array.isArray(nextStations) ? nextStations : [];
    renderDrawer();
    if (destroyed || !map || !markersLayer || !window.L) return;
    const seenIds = new Set();
    const bounds = [];
    for (const s of currentStations) {
      if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) continue;
      seenIds.add(s.stationId);
      bounds.push([s.latitude, s.longitude]);
      const st = opsStationStateInfo(s);
      const alertHtml = stationAlertBadgeHtml(s);
      const iconHtml = `<div class="ev-map-pin-3d ${st.pinClass}${alertHtml ? " has-alert-badge" : ""}" title="${String(s.name || "").replace(/"/g, "&quot;")}"><img src="./assets/station-icon-3d.jpg" alt="" /><span class="ev-map-pin-dot"></span>${alertHtml}</div>`;
      const digest = JSON.stringify([
        s.name,
        s.address,
        s.latitude,
        s.longitude,
        st.pinClass,
        s.availablePorts,
        s.totalPorts,
        s.busyPorts,
        s.currentPriceVndPerKwh,
        s.faultKind,
        s.faultReason,
        s.openReportCount,
        s.incidentPillarCount,
        (s.pillars || []).map((p) => [p.pillarId, p.status, p.openReportCount, p.incidentKind, p.availablePorts]),
      ]);
      const existing = markers.get(s.stationId);
      if (existing) {
        if (existing._opsDigest === digest) continue;
        existing.setLatLng([s.latitude, s.longitude]);
        const icon = window.L.divIcon({
          className: "",
          html: iconHtml,
          iconSize: [46, 54],
          iconAnchor: [23, 54],
          popupAnchor: [0, -50],
        });
        existing.setIcon(icon);
        // Keep open popups undisturbed while user interacts with buttons inside them.
        if (!existing.isPopupOpen()) {
          existing.setPopupContent(buildOpsPopupNode(s, editHandler, { actionLabel, showDistance }));
        }
        existing._opsDigest = digest;
        continue;
      }
      const icon = window.L.divIcon({
        className: "",
        html: iconHtml,
        iconSize: [46, 54],
        iconAnchor: [23, 54],
        popupAnchor: [0, -50],
      });
      const marker = window.L.marker([s.latitude, s.longitude], { icon });
      marker._opsDigest = digest;
      marker.bindPopup(
        buildOpsPopupNode(s, editHandler, { actionLabel, showDistance }),
        popupOptions(),
      );
      marker.on("popupopen", () => {
        const popup = marker.getPopup();
        Object.assign(popup.options, popupOptions());
        const cover = popup.getElement()?.querySelector("img");
        if (cover && !cover.complete) {
          cover.addEventListener("load", () => {
            if (marker.isPopupOpen()) popup.update();
          }, { once: true });
        }
        requestAnimationFrame(() => {
          if (marker.isPopupOpen()) popup.update();
        });
      });
      marker.addTo(markersLayer);
      markers.set(s.stationId, marker);
    }
    for (const [id, marker] of markers.entries()) {
      if (!seenIds.has(id)) {
        markersLayer.removeLayer(marker);
        markers.delete(id);
      }
    }
    if (refit || !fitDone) {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (destroyed || !map) return;
        map.invalidateSize({ pan: false });
        if (bounds.length === 1) {
          map.setView(bounds[0], 15, { animate: false });
          fitDone = true;
        } else if (bounds.length > 1) {
          map.fitBounds(bounds, { padding: [38, 38], maxZoom: 14, animate: false });
          fitDone = true;
        }
      }, 120);
    }
  }

  renderMarkers(stations, { refit: true });

  return {
    update(nextStations = [], opts = {}) {
      renderMarkers(nextStations, { refit: Boolean(opts.refit) });
    },
    focus(stationId) {
      expandedStationId = stationId;
      renderDrawer();
      focusStation(stationId, { openPopup: true });
    },
    invalidate() {
      map?.invalidateSize({ pan: false });
    },
    destroy() {
      destroyed = true;
      clearTimeout(resizeTimer);
      document.removeEventListener("keydown", onKeyDown);
      if (isFullscreen) {
        isFullscreen = false;
        document.body.style.overflow = prevOverflow;
      }
      if (map) {
        map.remove();
        map = null;
      }
      markers.clear();
    },
  };
}

const SVC_LABEL = {
  AVAILABLE: "Đang phục vụ",
  MAINTENANCE: "Đang bảo trì",
  OUT_OF_SERVICE: "Tạm ngừng",
};
const SVC_TONE = {
  AVAILABLE: "is-ok",
  MAINTENANCE: "is-warn",
  OUT_OF_SERVICE: "is-off",
};

/**
 * Shared modal Station / Pillar / Port View & Edit dialog used by both
 * Manager (/operator/*) and Admin (/admin/*) on the Operations Map.
 */
export async function openOpsStationEditor(u, stationId, { apiPrefix = "/operator", onChanged = null } = {}) {
  const { h } = u;
  const endpoint = (suffix) => `${apiPrefix}${suffix}`;
  const content = u.dialogContent();
  u.openDialog("Xem & Sửa trạm sạc");
  content.replaceChildren(h("p", { class: "muted", role: "status" }, "Đang tải cấu hình trạm…"));

  async function runMaintenanceChange(targetType, targetId, expectedVersion, kind, title, defaultReason) {
    u.dialog(
      title,
      u.note("Thao tác sẽ kiểm tra ảnh hưởng tới lịch đặt/phiên đang mở trước khi áp dụng.", true),
      u.form(
        [u.reason(defaultReason)],
        "Kiểm tra & Áp dụng",
        async (f) => {
          const reason = u.value(f, "reason");
          const preview = await u.post(endpoint("/changes/preview"), {
            target: { type: targetType, id: targetId },
            expectedVersion,
            change: { kind },
            reason,
          });
          await u.post(endpoint("/changes/commit"), {
            previewId: preview.previewId,
            impactHash: preview.impactHash,
            changeHash: preview.changeHash,
            expectedVersion: preview.target.version,
            cancelBookingIds: preview.bookings.filter((b) => b.cancellable).map((b) => b.bookingId),
            reason,
          });
          u.notify("Đã cập nhật trạng thái thiết bị.", "success");
          if (onChanged) await onChanged();
          await loadAndRender();
        },
      ),
      u.button("← Quay lại cấu hình", () => loadAndRender(), "secondary small"),
    );
  }

  async function loadAndRender() {
    try {
      const cfg = await u.api(endpoint(`/stations/${enc(stationId)}/config`));
      u.openDialog(`Xem & Sửa · ${cfg.name}`);

      const infoForm = u.form(
        [
          u.field("Tên trạm", "name", cfg.name, { maxlength: 200 }),
          u.field("Địa chỉ", "address", cfg.address, { maxlength: 400 }),
          u.field("Vĩ độ (latitude)", "latitude", String(cfg.latitude), { type: "number", step: "any" }),
          u.field("Kinh độ (longitude)", "longitude", String(cfg.longitude), { type: "number", step: "any" }),
          u.reason("Cập nhật thông tin trạm từ bản đồ"),
        ],
        "Lưu thông tin trạm",
        async (f) => {
          await u.post(endpoint(`/stations/${enc(cfg.stationId)}/update`), {
            expectedVersion: cfg.configVersion,
            name: u.value(f, "name"),
            address: u.value(f, "address"),
            latitude: Number(u.value(f, "latitude")),
            longitude: Number(u.value(f, "longitude")),
            reason: u.value(f, "reason"),
          });
          u.notify("Đã lưu thông tin trạm sạc.", "success");
          if (onChanged) await onChanged();
          await loadAndRender();
        },
      );

      const stationJobs = (cfg.activeJobs || []).filter((j) => j.state !== "RESTORED");

      const statusBar = u.actions(
        cfg.serviceStatus !== "AVAILABLE"
          ? u.button(
              "Kích hoạt phục vụ lại trạm",
              async () => {
                const job = stationJobs.find((j) => j.targetType === "STATION" && j.targetId === cfg.stationId);
                if (job) {
                  await u.post(endpoint(`/maintenance/${enc(job.jobId)}/restore`), {
                    expectedVersion: job.version,
                    reason: "Phục hồi trạm từ bản đồ vận hành",
                  });
                } else {
                  await u.post(endpoint(`/stations/${enc(cfg.stationId)}/activate`), {
                    expectedVersion: cfg.configVersion,
                    reason: "Kích hoạt lại trạm từ bản đồ vận hành",
                  });
                }
                u.notify("Đã khôi phục hoạt động trạm.", "success");
                if (onChanged) await onChanged();
                await loadAndRender();
              },
              "primary small",
            )
          : u.button(
              "Đưa trạm vào bảo trì",
              () =>
                runMaintenanceChange(
                  "STATION",
                  cfg.stationId,
                  cfg.configVersion,
                  "MAINTENANCE",
                  `Bảo trì · ${cfg.name}`,
                  "Bảo trì trạm định kỳ",
                ),
              "secondary small",
            ),
        cfg.serviceStatus === "AVAILABLE"
          ? u.button(
              "Tạm ngừng trạm",
              () =>
                runMaintenanceChange(
                  "STATION",
                  cfg.stationId,
                  cfg.configVersion,
                  "DEACTIVATE",
                  `Tạm ngừng · ${cfg.name}`,
                  "Tạm ngừng phục vụ trạm",
                ),
              "danger-soft small",
            )
          : null,
        u.button(
          "+ Thêm trụ sạc",
          () => {
            u.dialog(
              `Thêm trụ mới · ${cfg.name}`,
              u.form(
                [
                  u.field("Mã trụ (vd: dc-02)", "code", "", { maxlength: 120 }),
                  u.field("Tên trụ", "label", "", { maxlength: 200 }),
                  u.reason("Bổ sung trụ sạc mới"),
                ],
                "Tạo trụ sạc",
                async (f) => {
                  await u.post(endpoint(`/stations/${enc(cfg.stationId)}/pillars`), {
                    code: u.value(f, "code"),
                    label: u.value(f, "label"),
                    reason: u.value(f, "reason"),
                  });
                  u.notify("Đã thêm trụ sạc mới.", "success");
                  if (onChanged) await onChanged();
                  await loadAndRender();
                },
              ),
              u.button("← Quay lại cấu hình", () => loadAndRender(), "secondary small"),
            );
          },
          "secondary small",
        ),
      );

      const pillarCards = (cfg.pillars || []).map((pl) => {
        const plJob = stationJobs.find((j) => j.targetType === "PILLAR" && j.targetId === pl.pillarId);
        const portsNode = (pl.ports || []).map((pt) => {
          const ptJob = stationJobs.find((j) => j.targetType === "PORT" && j.targetId === pt.portId);
          return h(
            "div",
            { class: "ops-edit-port-row" },
            h(
              "div",
              { class: "ops-edit-port-meta" },
              h("strong", {}, pt.label || pt.code),
              h("small", { class: "muted" }, `${pt.connectorType} · ${formatKw(pt.ratedPowerW)} · ${pt.sourceId}`),
            ),
            h("span", { class: `p2-status-pill ${SVC_TONE[pt.serviceStatus] || "is-muted"}` }, SVC_LABEL[pt.serviceStatus] || pt.serviceStatus),
            h(
              "div",
              { class: "ops-edit-port-btns" },
              u.button(
                "Đổi tên",
                () => {
                  u.dialog(
                    `Sửa tên cổng · ${pt.label}`,
                    u.form(
                      [
                        u.field("Tên cổng", "label", pt.label, { maxlength: 200 }),
                        u.reason("Đổi tên cổng sạc"),
                      ],
                      "Lưu tên cổng",
                      async (f) => {
                        await u.post(endpoint(`/ports/${enc(pt.portId)}/update`), {
                          expectedVersion: pt.version,
                          label: u.value(f, "label"),
                          reason: u.value(f, "reason"),
                        });
                        u.notify("Đã cập nhật tên cổng.", "success");
                        if (onChanged) await onChanged();
                        await loadAndRender();
                      },
                    ),
                    u.button("← Quay lại cấu hình", () => loadAndRender(), "secondary small"),
                  );
                },
                "ghost small",
              ),
              pt.serviceStatus === "AVAILABLE"
                ? u.button(
                    "Bảo trì",
                    () =>
                      runMaintenanceChange(
                        "PORT",
                        pt.portId,
                        pt.version,
                        "MAINTENANCE",
                        `Bảo trì cổng · ${pt.label}`,
                        "Bảo trì cổng sạc",
                      ),
                    "secondary small",
                  )
                : u.button(
                    "Phục hồi",
                    async () => {
                      try {
                        if (ptJob) {
                          await u.post(endpoint(`/maintenance/${enc(ptJob.jobId)}/restore`), {
                            expectedVersion: ptJob.version,
                            reason: "Khôi phục cổng từ bản đồ vận hành",
                          });
                        } else {
                          await u.post(endpoint(`/ports/${enc(pt.portId)}/activate`), {
                            expectedVersion: pt.version,
                            reason: "Kích hoạt cổng từ bản đồ vận hành",
                          });
                        }
                        u.notify("Đã khôi phục cổng sạc.", "success");
                        if (onChanged) await onChanged();
                        await loadAndRender();
                      } catch (err) {
                        u.showError(err);
                      }
                    },
                    "primary small",
                  ),
            ),
          );
        });

        return h(
          "section",
          { class: "ops-edit-pillar" },
          h(
            "div",
            { class: "ops-edit-pillar-head" },
            h(
              "div",
              {},
              h("strong", {}, pl.label || pl.code),
              h("small", { class: "muted", style: "display:block" }, `Mã: ${pl.code} · ${(pl.ports || []).length} cổng`),
            ),
            h("span", { class: `p2-status-pill ${SVC_TONE[pl.serviceStatus] || "is-muted"}` }, SVC_LABEL[pl.serviceStatus] || pl.serviceStatus),
          ),
          u.actions(
            u.button(
              "Đổi tên trụ",
              () => {
                u.dialog(
                  `Sửa tên trụ · ${pl.label}`,
                  u.form(
                    [
                      u.field("Tên trụ", "label", pl.label, { maxlength: 200 }),
                      u.reason("Đổi tên trụ sạc"),
                    ],
                    "Lưu tên trụ",
                    async (f) => {
                      await u.post(endpoint(`/pillars/${enc(pl.pillarId)}/update`), {
                        expectedVersion: pl.version,
                        label: u.value(f, "label"),
                        reason: u.value(f, "reason"),
                      });
                      u.notify("Đã cập nhật tên trụ.", "success");
                      if (onChanged) await onChanged();
                      await loadAndRender();
                    },
                  ),
                  u.button("← Quay lại cấu hình", () => loadAndRender(), "secondary small"),
                );
              },
              "secondary small",
            ),
            pl.serviceStatus === "AVAILABLE"
              ? u.button(
                  "Bảo trì trụ",
                  () =>
                    runMaintenanceChange(
                      "PILLAR",
                      pl.pillarId,
                      pl.version,
                      "MAINTENANCE",
                      `Bảo trì trụ · ${pl.label}`,
                      "Bảo trì trụ sạc",
                    ),
                  "secondary small",
                )
              : u.button(
                  "Phục hồi trụ",
                  async () => {
                    try {
                      if (plJob) {
                        await u.post(endpoint(`/maintenance/${enc(plJob.jobId)}/restore`), {
                          expectedVersion: plJob.version,
                          reason: "Khôi phục trụ từ bản đồ vận hành",
                        });
                      } else {
                        await u.post(endpoint(`/pillars/${enc(pl.pillarId)}/activate`), {
                          expectedVersion: pl.version,
                          reason: "Kích hoạt trụ từ bản đồ vận hành",
                        });
                      }
                      u.notify("Đã khôi phục trụ sạc.", "success");
                      if (onChanged) await onChanged();
                      await loadAndRender();
                    } catch (err) {
                      u.showError(err);
                    }
                  },
                  "primary small",
                ),
            pl.serviceStatus === "AVAILABLE"
              ? u.button(
                  "Tạm ngừng trụ",
                  () =>
                    runMaintenanceChange(
                      "PILLAR",
                      pl.pillarId,
                      pl.version,
                      "DEACTIVATE",
                      `Tạm ngừng trụ · ${pl.label}`,
                      "Tạm ngừng trụ sạc",
                    ),
                  "danger-soft small",
                )
              : null,
          ),
          portsNode.length
            ? h("div", { class: "ops-edit-ports" }, ...portsNode)
            : h("p", { class: "muted", style: "font-size:.82rem;margin:6px 0 0" }, "Trụ chưa có cổng sạc nào."),
        );
      });

      content.replaceChildren(
        h(
          "div",
          { class: "ops-editor-wrap" },
          h(
            "div",
            { class: "ops-editor-head-row" },
            h("span", { class: `p2-status-pill ${SVC_TONE[cfg.serviceStatus] || "is-muted"}` }, SVC_LABEL[cfg.serviceStatus] || cfg.serviceStatus),
            h("span", { class: "muted", style: "font-size:.82rem" }, `Mã trạm: ${cfg.code} · Phiên bản ${cfg.configVersion}`),
          ),
          statusBar,
          stationJobs.length
            ? h(
                "div",
                { class: "ops-editor-jobs" },
                h("strong", {}, `Hồ sơ bảo trì / tạm ngừng đang mở (${stationJobs.length})`),
                ...stationJobs.map((j) =>
                  h(
                    "div",
                    { class: "ops-editor-job-row" },
                    h("span", {}, `${j.targetType} · ${j.state} — ${j.reason}`),
                    ["ACTIVE", "OUT_OF_SERVICE"].includes(j.state)
                      ? u.button(
                          "Phục hồi",
                          async () => {
                            try {
                              await u.post(endpoint(`/maintenance/${enc(j.jobId)}/restore`), {
                                expectedVersion: j.version,
                                reason: "Phục hồi từ bản đồ vận hành",
                              });
                              u.notify("Đã phục hồi thiết bị.", "success");
                              if (onChanged) await onChanged();
                              await loadAndRender();
                            } catch (err) {
                              u.showError(err);
                            }
                          },
                          "primary small",
                        )
                      : null,
                  ),
                ),
              )
            : null,
          h("h3", { class: "ops-editor-sec-title" }, "Thông tin cơ bản"),
          infoForm,
          h("h3", { class: "ops-editor-sec-title" }, `Trụ & cổng sạc (${(cfg.pillars || []).length} trụ)`),
          ...pillarCards,
        ),
      );
    } catch (error) {
      content.replaceChildren();
      u.showError(error, content);
    }
  }

  await loadAndRender();
}
