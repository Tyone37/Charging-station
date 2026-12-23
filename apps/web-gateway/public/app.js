"use strict";
import { installBookingPicker } from "./booking-picker.js";
import { createApiClient, withBusyButton } from "./client.js";
import { sessionControls } from "./session-controls.js";
import { ui as managementUI } from "./p2/common.js";
import { accounts } from "./p2/accounts.js";
import { stations as configureStations } from "./p2/stations.js";
import { maintenance } from "./p2/maintenance.js";
import { incidents } from "./p2/incidents.js";
import { collections } from "./p2/collections.js";
import { audit } from "./p2/audit.js";
import { reconcileAttempt } from "./p2/reconciliation.js";
const $ = (selector) => document.querySelector(selector);
const state = {
  user: null,
  tab: "explore",
  stationCursor: null,
  bookingCursor: null,
  salesCursor: null,
  search: null,
  sessionId: null,
  timer: null,
  dialogVersion: 0,
};
const managementScreens = {
  configuration: [
    "Cấu hình trạm",
    "Khai báo trạm, trụ, cổng và giờ phục vụ.",
    configureStations,
  ],
  maintenance: [
    "Bảo trì",
    "Theo dõi việc ngừng và phục vụ lại thiết bị.",
    maintenance,
  ],
  incidents: [
    "Sự cố vận hành",
    "Đối chiếu chứng cứ và xử lý các phiên cần xác minh.",
    incidents,
  ],
  collections: [
    "Tổng tiền đã thu",
    "Theo trạm và ngày hệ thống ghi nhận thành công.",
    collections,
  ],
  accounts: [
    "Tài khoản & quyền",
    "Quản trị tài khoản và phân công quyền theo trạm.",
    accounts,
  ],
  audit: [
    "Nhật ký quản trị",
    "Tra cứu thay đổi từ các dịch vụ trong hệ thống.",
    audit,
  ],
};
const names = {
  CONFIRMED: "Đã xác nhận",
  IN_USE: "Đang sử dụng",
  COMPLETED: "Hoàn tất",
  CANCELLED: "Đã hủy",
  EXPIRED: "Hết hạn",
  START_PENDING: "Chờ thiết bị bắt đầu",
  CHARGING: "Đang sạc",
  STOP_PENDING: "Chờ thiết bị dừng",
  VERIFY_PENDING: "Chờ xác minh",
  INTERRUPTED: "Kết thúc gián đoạn",
  START_FAILED: "Bắt đầu không thành công",
  UNPAID: "Chưa thanh toán",
  PAID: "Đã thanh toán",
  NO_PAYMENT_REQUIRED: "Không cần thanh toán",
  PENDING: "Đang xử lý",
  SUCCEEDED: "Thành công",
  FAILED: "Không thành công",
  READY: "Sẵn sàng",
  AVAILABLE: "Sẵn sàng",
  ONLINE: "Đang kết nối",
  OFFLINE: "Mất kết nối",
  OCCUPIED: "Đang có xe",
  OUT_OF_SERVICE: "Tạm ngừng",
};
const messages = {
  SLOT_CONFLICT:
    "Khung giờ này vừa có người đặt. Hãy chọn cổng hoặc khung giờ khác.",
  ACTIVE_SESSION:
    "Bạn còn một phiên sạc chưa kết thúc. Hãy theo dõi phiên đó trước khi đặt tiếp.",
  PRICE_CHANGED: "Giá sạc vừa thay đổi. Vui lòng xem và xác nhận lại giá mới.",
  BOOKING_NOT_CANCELLABLE:
    "Lượt đặt đã được sử dụng hoặc đang chờ bắt đầu nên không thể hủy.",
  BOOKING_NOT_STARTABLE: "Lượt đặt chưa đủ điều kiện bắt đầu.",
  NOT_START_TIME: "Chưa đến thời gian bắt đầu của lượt đặt.",
  START_WINDOW_CLOSED: "Đã quá thời gian bắt đầu lượt đặt.",
  PORT_NOT_READY:
    "Cổng chưa sẵn sàng hoặc chưa có bằng chứng bàn giao. Vui lòng thử lại sau.",
  PORT_OFFLINE:
    "Cổng đang mất kết nối với thiết bị. Vui lòng thử lại khi cổng kết nối trở lại.",
  MAINTENANCE_ACTIVE:
    "Vẫn còn hồ sơ bảo trì đang mở ở cấp trên hoặc trên thiết bị này. Hãy phục vụ lại hồ sơ đó trước.",
  JOB_NOT_RESTORABLE:
    "Hồ sơ bảo trì không còn ở trạng thái có thể phục vụ lại. Vui lòng làm mới danh sách.",
  EVIDENCE_REQUIRED:
    "Còn phiên sạc đang chạy, tạm giữ cổng hoặc sự cố chưa xử lý nên chưa thể phục vụ lại.",
  CONFIG_NOT_READY:
    "Cấu hình trạm/trụ chưa có cổng sạc nào sẵn sàng để phục vụ lại.",
  PAYMENT_IN_PROGRESS:
    "Một lần thanh toán đang được xác minh. Hãy theo dõi trạng thái, chưa mở lần mới.",
  ALREADY_PAID: "Phiếu này đã được thanh toán.",
  NO_PAYMENT_REQUIRED: "Phiếu này không cần thanh toán.",
  REVIEW_REQUIRED: "Giao dịch đang được đối chiếu. Chưa thể thanh toán lại.",
  TARIFF_CONFLICT:
    "Giá đã được cập nhật hoặc thời điểm hiệu lực không hợp lệ. Hãy làm mới dữ liệu.",
  KEY_REUSED: "Nội dung yêu cầu đã thay đổi. Vui lòng thử lại.",
  SESSION_REQUIRED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  ACCESS_DENIED: "Bạn không có quyền thực hiện thao tác này.",
  NOT_FOUND: "Không tìm thấy dữ liệu trong phạm vi được cấp quyền.",
  DEPENDENCY_UNAVAILABLE:
    "Dịch vụ tạm thời chưa sẵn sàng. Thử lại sẽ dùng cùng mã yêu cầu để tránh lặp thao tác.",
  LOGIN_THROTTLED: "Đăng nhập sai quá 5 lần. Vui lòng thử lại sau 15 phút.",
  INVALID_CREDENTIALS: "Tài khoản hoặc mật khẩu chưa đúng.",
};
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "class") node.className = value;
    else if (key === "disabled") node.disabled = Boolean(value);
    else if (value !== undefined && value !== null)
      node.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity))
    if (child !== null && child !== undefined)
      node.append(
        child instanceof Node ? child : document.createTextNode(String(child)),
      );
  return node;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "ui-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `./assets/icons.svg#${name}`);
  svg.append(use);
  return svg;
}
const money = (value) => {
  try {
    return `${new Intl.NumberFormat("vi-VN").format(BigInt(value ?? "0"))} ₫`;
  } catch {
    return "—";
  }
};
const energy = (value) => {
  try {
    const n = BigInt(value ?? "0");
    return `${n / 1000n},${String(n % 1000n).padStart(3, "0")} kWh`;
  } catch {
    return "—";
  }
};
const time = (value) =>
  value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(value))
    : "—";
const localTime = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 16);
const toIso = (value) => new Date(`${value}:00+07:00`).toISOString();
const label = (status) => names[status] || status || "Chưa có dữ liệu";
const badge = (status) =>
  h(
    "span",
    {
      class: `badge ${["COMPLETED", "PAID", "SUCCEEDED", "CONFIRMED", "CHARGING", "NO_PAYMENT_REQUIRED", "AVAILABLE", "READY"].includes(status) ? "good" : ["CANCELLED", "EXPIRED", "FAILED", "START_FAILED", "INTERRUPTED", "OFFLINE"].includes(status) ? "bad" : "pending"}`,
    },
    label(status),
  );
const button = (text, action, kind = "secondary", extra = {}) =>
  h(
    "button",
    {
      type: "button",
      class: `button ${kind}`,
      onclick: (event) => runButton(event.currentTarget, action),
      ...extra,
    },
    text,
  );
function empty(target, title, description, iconName = "search") {
  target.replaceChildren(
    h(
      "div",
      { class: "empty" },
      h("span", { class: "empty-symbol" }, illustration(iconName === "calendar" ? "booking" : iconName === "warning" ? "care" : "charging")),
      h("strong", {}, title),
      h("p", { class: "empty-description" }, description),
    ),
  );
}
function loading(target, text = "Đang tải dữ liệu…") {
  target.replaceChildren(h("div", { class: "skeleton", role: "status" }, text));
}
function notify(message, kind = "info") {
  const el = $("#notice");
  const iconName =
    kind === "error" ? "warning" : kind === "success" ? "check" : "bolt";
  el.replaceChildren(
    h("span", { class: "notice-icon", "aria-hidden": "true" }, icon(iconName)),
    h("span", {}, message),
  );
  el.className = `notice ${kind}`;
  el.hidden = false;
}
function errorMessage(error) {
  return (
    messages[error.code] ||
    (error.message && !/^[A-Z_]+$/.test(error.message)
      ? error.message
      : "Chưa thể hoàn tất yêu cầu. Vui lòng thử lại.")
  );
}
function showError(error, target) {
  if (target) {
    target.replaceChildren(
      h(
        "div",
        { class: "inline-error", role: "alert" },
        errorMessage(error),
        error.correlationId
          ? h("small", {}, ` Mã tra cứu: ${error.correlationId}`)
          : null,
      ),
    );
  } else
    notify(
      `${errorMessage(error)}${error.correlationId ? ` Mã tra cứu: ${error.correlationId}` : ""}`,
      "error",
    );
}
const runButton = (el, action) => withBusyButton(el, action, showError);
const api = createApiClient({
  getUser: () => state.user,
  onSessionExpired: signOutView,
  storage: {
    getItem: (key) => sessionStorage.getItem(key),
    setItem: (key, value) => sessionStorage.setItem(key, value),
    removeItem: (key) => sessionStorage.removeItem(key),
  },
});
function signOutView() {
  state.user = null;
  sessionStorage.removeItem("tramsac_login_name");
  closeDialog();
  $("#app-view").hidden = true;
  $("#login-view").hidden = false;
  $("#account").hidden = true;
  $(".tabs").hidden = true;
  $("#login-form").elements.password.value = "";
  setAuthMode(false);
  $("#login-form").elements.identifier.focus();
}
async function signInView(user) {
  state.user = user;
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  $("#account").hidden = false;
  $(".tabs").hidden = false;
  const manager = user.role === "MANAGER",
    admin = user.role === "ADMIN";
  const roleLabel = admin ? "Quản trị viên" : manager ? "Quản lý" : "Khách hàng";
  $("#account-name").replaceChildren(
    h("span", { class: "account-role" }, roleLabel),
  );
  const visible = new Set(
    admin
      ? ["accounts", ...(user.flags?.auditRead ? ["audit"] : [])]
      : manager
        ? [
            "operator",
            "sales",
            "configuration",
            "maintenance",
            "incidents",
            "collections",
          ]
        : ["explore", "bookings"],
  );
  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.hidden = !visible.has(el.dataset.tab);
  });
  if (manager) {
    await loadOperator();
    await switchTab("operator");
  } else await switchTab(admin ? "accounts" : "explore");
}
const destinations = {
  explore: "Tìm trạm", bookings: "Lượt đặt", operator: "Giá", sales: "Tra cứu",
  configuration: "Trạm", maintenance: "Bảo trì", incidents: "Sự cố",
  collections: "Tổng thu", accounts: "Tài khoản", audit: "Nhật ký",
};

function featureArt(name, type) {
  return h("span", {
    class: `feature-art ${type} art-${name}`,
    "aria-hidden": "true",
  });
}

function setupDock() {
  const nav = $(".tabs");
  const marker = h("span", { class: "dock-marker", "aria-hidden": "true" });
  nav.prepend(marker);
  for (const tab of nav.querySelectorAll("button")) {
    const short = destinations[tab.dataset.tab];
    const label = tab.textContent.trim();
    tab.setAttribute("aria-label", label);
    tab.title = label;
    tab.replaceChildren(
      featureArt(tab.dataset.tab, "nav-art"),
      h("span", { class: "dock-label" }, label),
      h("span", { class: "dock-short" }, short),
    );
  }
  function place() {
    const current = nav.querySelector("button.active:not([hidden])");
    if (!current?.offsetWidth) return;
    marker.style.width = current.offsetWidth + "px";
    marker.style.height = current.offsetHeight + "px";
    marker.style.transform = `translate(${current.offsetLeft}px, ${current.offsetTop}px)`;
    nav.classList.toggle("many", nav.querySelectorAll("button:not([hidden])").length > 3);

  }
  const observer = new ResizeObserver(place);
  observer.observe(nav);
  nav.querySelectorAll("button").forEach(tab => observer.observe(tab));
  new MutationObserver(place).observe(nav, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
}

async function switchTab(name) {
  if (state.tab !== name) window.scrollTo({ top: 0, behavior: "instant" });
  state.tab = name;
  $("#notice").hidden = true;
  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === name);
    el.setAttribute("aria-current", el.dataset.tab === name ? "page" : "false");
  });
  document.querySelectorAll(".panel").forEach((el) => {
    el.hidden = el.id !== `${name}-panel`;
  });
  if (name === "explore") await searchStations();
  else if (name === "bookings") await loadBookings();
  else if (name === "operator") await loadOperator();
  else if (name === "sales") await loadSales();
  else if (managementScreens[name]) {
    const body = h("div", { class: "p2-workspace" });
    $(`#${name}-body`).replaceChildren(body);
    try {
      await managementScreens[name][2](managementContext(body));
    } catch (error) {
      showError(error, body);
    }
  }
}
function managementContext(target) {
  return {
    target,
    h,
    api,
    button,
    showError,
    notify,
    openDialog,
    closeDialog,
    details,
    money,
    time,
    withBusyButton,
    getUser: () => state.user,
    dialogContent: () => $("#dialog-content"),
    vnInstant: (value) => {
      if (
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(value)
      )
        throw new Error("Thời điểm không hợp lệ.");
      return new Date(`${value}+07:00`).toISOString();
    },
  };
}
function illustration(name, className = "") {
  return h("img", { src: `./assets/${name}-3d.png`, alt: "", class: `illustration-3d ${className}`, loading: "lazy", width: "160", height: "160" });
}
function installManagement() {
  const nav = $(".tabs"),
    workspace = $(".workspace-content");
  for (const [name, [title, description]] of Object.entries(
    managementScreens,
  )) {
    nav.append(
      h(
        "button",
        { "data-tab": name, type: "button", hidden: "" },
        icon(
          name === "accounts"
            ? "user"
            : name === "collections"
              ? "receipt"
              : "station",
        ),
        title,
      ),
    );
    workspace.append(
      h(
        "section",
        { id: `${name}-panel`, class: "panel", hidden: "" },
        h(
          "div",
          { class: "page-heading" },
          h(
            "div",
            {},
            h("h1", {}, title),
            h("p", { class: "muted" }, description),
          ),
        ),
        h("div", { id: `${name}-body` }),
      ),
    );
  }
}
function decorateWorkspace() {
  document.querySelectorAll(".panel").forEach(panel => {
    const name = panel.id.replace("-panel", "");
    if (name === "explore") return;
    const heading = panel.querySelector(".page-heading");
    if (heading) {
      heading.classList.add("illustrated-heading");
      heading.append(featureArt(name, "heading-art"));
    }
  });
}
function openDialog(title) {
  clearTimeout(state.timer);
  state.sessionId = null;
  state.dialogVersion++;
  $("#dialog-title").textContent = title;
  loading($("#dialog-content"));
  if (!$("#detail-dialog").open) $("#detail-dialog").showModal();
  return state.dialogVersion;
}
let activeStationPicker = null;
function closeDialog() {
  clearTimeout(state.timer);
  state.sessionId = null;
  state.dialogVersion++;
  if (activeStationPicker) {
    activeStationPicker.destroy();
    activeStationPicker = null;
  }
  if ($("#detail-dialog").open) $("#detail-dialog").close();
}
function details(entries) {
  return h(
    "dl",
    { class: "detail-list" },
    entries.map(([key, value]) =>
      h("div", {}, h("dt", {}, key), h("dd", {}, value ?? "—")),
    ),
  );
}
function inlineNotice(text, warn = false) {
  return h("div", { class: `info-box${warn ? " warning-box" : ""}` }, text);
}
function searchParams(form) {
  return new URLSearchParams(
    [...new FormData(form)].filter(([_key, value]) => value !== ""),
  );
}
function searchTimes() {
  const form = $("#search-form");
  const startAt = toIso(form.elements.startAt.value),
    endAt = toIso(form.elements.endAt.value);
  if (Date.parse(endAt) <= Date.parse(startAt))
    throw new Error("Giờ kết thúc phải sau giờ bắt đầu.");
  return { startAt, endAt };
}
async function searchStations(more = false) {
  const target = $("#stations");
  try {
    if (!more) {
      state.stationCursor = null;
      loading(target, "Đang tìm các trạm phù hợp…");
    }
    const params = searchParams($("#search-form"));
    if (state.showAllStations) {
      params.set("radiusKm", "20000");
      params.delete("connectorType");
    }
    const times = searchTimes();
    params.set("startAt", times.startAt);
    params.set("endAt", times.endAt);
    if (more && state.stationCursor) params.set("cursor", state.stationCursor);
    state.search = { times };
    const result = await api(`/stations?${params}`);
    if (!more) target.replaceChildren();
    const items = result.items || [];
    for (const station of items) {
      target.append(
        h(
          "article",
          { class: "station-card" },
          h(
            "div",
            { class: "station-card-body" },
            h(
              "div",
              { class: "card-top" },
              h(
                "div",
                { class: "station-heading" },
                h(
                  "span",
                  { class: "station-symbol" },
                  h("img", {
                    src: "./assets/station-icon-3d.jpg",
                    alt: "",
                    class: "station-3d-thumb",
                    loading: "lazy",
                    width: "64",
                    height: "64",
                  }),
                ),
                h(
                  "div",
                  { class: "station-title-wrap" },
                  h("h3", {}, station.name),
                  h(
                    "span",
                    { class: "station-live-pill" },
                    h("span", { class: "station-live-dot", "aria-hidden": "true" }),
                    "Sẵn sàng phục vụ",
                  ),
                ),
              ),
              h("span", { class: "distance" }, icon("route"), `${station.distanceKm} km`),
            ),
            h(
              "p",
              { class: "station-address" },
              icon("pin"),
              h("span", {}, station.address),
            ),
            h(
              "div",
              { class: "connector-list" },
              (station.connectorTypes || []).map((type) =>
                h("span", { class: "tag" }, icon("plug"), type),
              ),
            ),
          ),
          h(
            "footer",
            { class: "price-row" },
            h(
              "span",
              { class: "price" },
              money(station.currentPriceVndPerKwh),
              h("small", {}, " / kWh"),
            ),
            button(
              [h("span", {}, "Chọn cổng"), icon("arrow-right")],
              () => viewStation(station.stationId),
              "primary small station-cta",
            ),
          ),
        ),
      );
    }
    if (!target.children.length)
      empty(
        target,
        "Chưa có trạm phù hợp",
        "Thử mở rộng bán kính, đổi chuẩn cổng hoặc chọn một khung giờ khác.",
      );
    state.stationCursor = result.nextCursor;
    $("#more-stations").hidden = !result.nextCursor;
    $("#station-count").textContent =
      target.querySelectorAll(".station-card").length;
  } catch (error) {
    if (!more)
      empty(target, "Chưa thể tải trạm sạc", errorMessage(error), "warning");
    showError(error);
  }
}
function formatOpeningHours(raw) {
  if (!raw || typeof raw !== "string") return "—";
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const all247 =
    parts.length === 7 &&
    parts.every((p) => /^\d:\s*00:00\s*[–-]\s*24:00$/.test(p));
  if (all247) return "Mở cửa 24/7 · Tất cả các ngày";
  const dayNames = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
  return parts
    .map((p) => p.replace(/^([0-6]):/, (_, d) => `${dayNames[Number(d)]}:`))
    .join(" · ");
}
function formatPowerKw(watts) {
  const n = Number(watts);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return `${new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(n / 1000)} kW`;
}
async function viewStation(id) {
  const version = openDialog("Chọn cổng sạc");
  if (activeStationPicker) {
    activeStationPicker.destroy();
    activeStationPicker = null;
  }
  try {
    let times = state.search?.times || searchTimes();
    const fetchStation = (t) =>
      api(`/stations/${encodeURIComponent(id)}?${new URLSearchParams(t)}`);
    const station = await fetchStation(times);
    if (version !== state.dialogVersion) return;
    $("#dialog-title").textContent = station.name;
    const content = $("#dialog-content");

    const startInput = h("input", {
      name: "startAt",
      type: "datetime-local",
      step: "1800",
      value: localTime(Date.parse(times.startAt)),
    });
    const endInput = h("input", {
      name: "endAt",
      type: "datetime-local",
      step: "1800",
      value: localTime(Date.parse(times.endAt)),
    });
    const timeForm = h(
      "form",
      { class: "modal-time-form" },
      h(
        "div",
        { class: "modal-time-grid" },
        h("label", {}, "Bắt đầu", startInput),
        h("span", { class: "modal-time-arrow", "aria-hidden": "true" }, "→"),
        h("label", {}, "Kết thúc", endInput),
      ),
    );
    const durationSlider = h("span", { class: "duration-slider", "aria-hidden": "true" });
    const durationButtons = [30, 60, 90, 120].map((mins) =>
      h(
        "button",
        {
          type: "button",
          class: "duration-pill",
          "data-mins": String(mins),
          onclick: () => {
            const s = Date.parse(toIso(startInput.value));
            endInput.value = localTime(s + mins * 60000);
            activeStationPicker?.sync();
            onTimeUpdated();
          },
        },
        `${mins} phút`,
      ),
    );
    const durationSegment = h(
      "div",
      { class: "duration-segment" },
      durationSlider,
      ...durationButtons,
    );
    const durationRow = h(
      "div",
      { class: "modal-duration-pills" },
      h("span", { class: "duration-label" }, "Thời lượng nhanh"),
      durationSegment,
    );
    const durationBadge = h("span", { class: "modal-duration-badge" });
    const portsWrap = h("div", { class: "modal-ports-wrap" });

    function placeDurationSlider() {
      const activeBtn = durationButtons.find((b) => b.classList.contains("is-active"));
      if (!activeBtn || !activeBtn.offsetWidth) {
        durationSlider.style.opacity = "0";
        return;
      }
      durationSlider.style.opacity = "1";
      durationSlider.style.width = `${activeBtn.offsetWidth}px`;
      durationSlider.style.height = `${activeBtn.offsetHeight}px`;
      durationSlider.style.transform = `translate(${activeBtn.offsetLeft}px, ${activeBtn.offsetTop}px)`;
    }

    function renderDurationPills() {
      const durMin = Math.round(
        (Date.parse(toIso(endInput.value)) - Date.parse(toIso(startInput.value))) /
          60000,
      );
      durationBadge.textContent = `${durMin} phút`;
      durationButtons.forEach((btn) => {
        btn.classList.toggle("is-active", Number(btn.dataset.mins) === durMin);
      });
      requestAnimationFrame(placeDurationSlider);
    }

    function renderPorts(st, currentTimes) {
      const ports = st.ports || [];
      const portList = h("div", { class: "modal-port-list" });
      for (const port of ports) {
        const available = (port.bookableIntervals || []).some(
          (i) =>
            Date.parse(i.startAt) <= Date.parse(currentTimes.startAt) &&
            Date.parse(i.endAt) >= Date.parse(currentTimes.endAt),
        );
        portList.append(
          h(
            "div",
            {
              class: `port-card port-card-v2${available ? " is-available" : " is-unavailable"}`,
            },
            h(
              "div",
              { class: "port-card-head" },
              h(
                "div",
                { class: "port-title-group" },
                h("span", { class: "port-icon-box", "aria-hidden": "true" }, icon("plug")),
                h("h4", {}, port.label || port.portId),
              ),
              badge(port.disconnected ? "OFFLINE" : port.serviceStatus),
            ),
            h(
              "div",
              { class: "port-specs" },
              h("span", { class: "port-spec-chip" }, icon("plug"), port.connectorType),
              h(
                "span",
                { class: "port-spec-chip port-spec-power" },
                icon("bolt"),
                formatPowerKw(port.ratedPowerW),
              ),
              h(
                "span",
                { class: `port-spec-chip${port.readyToStart ? " is-ready" : ""}` },
                icon(port.readyToStart ? "check" : "warning"),
                port.readyToStart ? "Thiết bị sẵn sàng" : "Chưa sẵn sàng",
              ),
            ),
            h(
              "div",
              { class: "port-card-foot" },
              h(
                "span",
                { class: `port-avail-text${available ? " good" : " bad"}` },
                icon(available ? "check" : "clock"),
                available
                  ? "Có lịch trống trong khung giờ đã chọn"
                  : "Không có khung giờ đặt phù hợp",
              ),
              button(
                [h("span", {}, "Đặt cổng này"), icon("arrow-right")],
                async () => {
                  const receipt = await api("/bookings", {
                    method: "POST",
                    body: { portId: port.portId, ...currentTimes },
                  });
                  closeDialog();
                  notify(
                    `Đặt chỗ thành công · ${receipt.bookingCode}. Hãy đến đúng khung giờ đã đặt.`,
                    "success",
                  );
                  await switchTab("bookings");
                  notify(
                    `Đặt chỗ thành công · ${receipt.bookingCode}. Hãy đến đúng khung giờ đã đặt.`,
                    "success",
                  );
                },
                "primary small station-cta",
                { disabled: !available },
              ),
            ),
          ),
        );
      }
      portsWrap.replaceChildren(
        h(
          "div",
          { class: "modal-ports-heading" },
          h("h3", {}, "Danh sách cổng sạc"),
          h("span", { class: "count" }, `${ports.length} cổng`),
        ),
        ports.length ? portList : inlineNotice("Trạm chưa có cổng phù hợp."),
      );
    }

    let timeReqSeq = 0;
    async function onTimeUpdated() {
      const nextStart = toIso(startInput.value);
      const nextEnd = toIso(endInput.value);
      if (Date.parse(nextEnd) <= Date.parse(nextStart)) return;
      times = { startAt: nextStart, endAt: nextEnd };
      state.search = { times };
      const sf = $("#search-form");
      if (sf) {
        sf.elements.startAt.value = startInput.value;
        sf.elements.endAt.value = endInput.value;
        mainSearchPicker?.sync();
      }
      renderDurationPills();
      const seq = ++timeReqSeq;
      portsWrap.classList.add("is-refreshing");
      try {
        const updated = await fetchStation(times);
        if (version !== state.dialogVersion || seq !== timeReqSeq) return;
        portsWrap.classList.add("no-anim");
        renderPorts(updated, times);
      } catch (err) {
        if (version === state.dialogVersion && seq === timeReqSeq)
          showError(err, portsWrap);
      } finally {
        if (seq === timeReqSeq) portsWrap.classList.remove("is-refreshing");
      }
    }

    content.replaceChildren(
      h(
        "div",
        { class: "station-modal-address" },
        icon("pin"),
        h("span", {}, station.address),
      ),
      h(
        "div",
        { class: "station-modal-metrics" },
        h(
          "div",
          { class: "modal-metric-card modal-metric-price" },
          h("span", { class: "modal-metric-label" }, icon("bolt"), "Giá sạc hiện tại"),
          h(
            "strong",
            { class: "modal-metric-value" },
            money(station.priceVndPerKwh),
            h("small", {}, " / kWh"),
          ),
        ),
        h(
          "div",
          { class: "modal-metric-card" },
          h("span", { class: "modal-metric-label" }, icon("calendar"), "Giờ mở cửa"),
          h(
            "strong",
            { class: "modal-metric-value modal-metric-time" },
            formatOpeningHours(station.openingHours),
          ),
        ),
        h(
          "div",
          { class: "modal-metric-card modal-metric-full modal-time-card" },
          h(
            "div",
            { class: "modal-time-head" },
            h("span", { class: "modal-metric-label" }, icon("clock"), "Chọn khung giờ đặt"),
            durationBadge,
          ),
          timeForm,
          durationRow,
        ),
      ),
      h(
        "div",
        { class: "station-modal-note" },
        h("span", { class: "note-icon-badge", "aria-hidden": "true" }, icon("warning")),
        h(
          "div",
          { class: "note-copy" },
          h("strong", {}, "Lưu ý trước khi đặt: "),
          "Giá được chốt khi bạn xác nhận bắt đầu sạc. Một cổng còn lịch trống có thể vẫn cần chờ thiết bị bàn giao trước khi bắt đầu.",
        ),
      ),
      portsWrap,
    );
    activeStationPicker = installBookingPicker(timeForm, {
      h,
      icon,
      localTime,
      toIso,
      onChange: onTimeUpdated,
    });
    renderDurationPills();
    renderPorts(station, times);
  } catch (error) {
    if (version === state.dialogVersion) showError(error, $("#dialog-content"));
  }
}
function bookingCard(booking, operator = false) {
  const code = booking.bookingCode || booking.bookingId;
  const statusTone = [
    "COMPLETED",
    "PAID",
    "SUCCEEDED",
    "CONFIRMED",
    "CHARGING",
    "IN_USE",
  ].includes(booking.status)
    ? "good"
    : ["CANCELLED", "EXPIRED", "FAILED", "START_FAILED", "INTERRUPTED"].includes(
          booking.status,
        )
      ? "bad"
      : "pending";
  const infoBoxes = [
    h(
      "div",
      { class: "booking-info-box" },
      h("span", { class: "booking-box-label" }, icon("plug"), "Cổng sạc"),
      h("strong", { class: "booking-box-value" }, booking.portLabel || booking.portId || "Cổng sạc"),
    ),
    h(
      "div",
      { class: "booking-info-box booking-info-box-wide" },
      h("span", { class: "booking-box-label" }, icon("clock"), "Khung giờ đặt"),
      h("strong", { class: "booking-box-value" }, `${time(booking.startAt)} → ${time(booking.endAt)}`),
    ),
    booking.cancellationReason
      ? h(
          "div",
          { class: "booking-info-box booking-info-box-warn" },
          h("span", { class: "booking-box-label" }, icon("warning"), "Lý do hủy"),
          h("strong", { class: "booking-box-value" }, reasonText(booking.cancellationReason)),
        )
      : h(
          "div",
          { class: "booking-info-box" },
          h("span", { class: "booking-box-label" }, icon("receipt"), "Mã lượt đặt"),
          h("strong", { class: "booking-box-value booking-box-code" }, code),
        ),
  ];
  return h(
    "article",
    { class: `booking-card booking-card-v2 tone-${statusTone}` },
    h(
      "div",
      { class: "booking-card-top" },
      h(
        "div",
        { class: "booking-card-identity" },
        h(
          "span",
          { class: "booking-symbol" },
          illustration(operator ? "payment" : "booking"),
        ),
        h(
          "div",
          { class: "booking-title-group" },
          h("h3", {}, booking.stationLabel || booking.stationId || "Trạm sạc"),
          h("span", { class: "code booking-code-chip" }, code),
        ),
      ),
      h(
        "div",
        { class: "booking-card-right" },
        badge(booking.status),
        h(
          "div",
          { class: "actions" },
          button(
            [h("span", {}, operator ? "Xem giao dịch" : "Xem chi tiết"), icon("arrow-right")],
            () =>
              operator
                ? viewSale(booking.bookingId)
                : viewBooking(booking.bookingId),
            "secondary small station-cta",
          ),
          !operator && booking.sessionId
            ? button(
                [icon("bolt"), h("span", {}, "Theo dõi sạc")],
                () => viewSession(booking.sessionId),
                "primary small station-cta",
              )
            : null,
        ),
      ),
    ),
    h("div", { class: "booking-info-boxes" }, ...infoBoxes),
  );
}
async function loadBookings(more = false) {
  const target = $("#bookings");
  try {
    if (!more) {
      loading(target);
      state.bookingCursor = null;
    }
    const params = searchParams($("#booking-filter"));
    if (more && state.bookingCursor) params.set("cursor", state.bookingCursor);
    const data = await api(`/bookings?${params}`);
    if (!more) target.replaceChildren();
    (data.items || []).forEach((booking) =>
      target.append(bookingCard(booking)),
    );
    if (!target.children.length)
      empty(
        target,
        "Chưa có lượt đặt",
        "Chọn “Tìm trạm sạc” để đặt cổng đầu tiên cho hành trình của bạn.",
        "calendar",
      );
    state.bookingCursor = data.nextCursor;
    $("#more-bookings").hidden = !data.nextCursor;
  } catch (error) {
    if (!more)
      empty(target, "Chưa thể tải lượt đặt", errorMessage(error), "warning");
    showError(error);
  }
}
function reasonText(value) {
  return (
    {
      CUSTOMER_REQUEST: "Khách hàng yêu cầu hủy",
      BOOKING_END: "Hết khung giờ đặt",
      USER_REQUEST: "Khách hàng yêu cầu dừng",
      VEHICLE_FULL: "Xe đã đầy pin",
      DEVICE_FAULT: "Thiết bị báo lỗi",
      METER_SEQUENCE_CONFLICT:
        "Số đo mâu thuẫn với dữ liệu đã nhận, đang chờ đối chiếu",
      AWAITING_START: "Đang chờ thiết bị xác nhận bắt đầu",
      AWAITING_STOP: "Đang chờ thiết bị xác nhận dừng",
      AWAITING_START_PROOF: "Đang chờ bằng chứng thiết bị bắt đầu sạc",
      AWAITING_STOP_PROOF: "Đang chờ bằng chứng thiết bị đã dừng sạc",
      AWAITING_FINAL_METER: "Đang chờ số đo cuối cùng",
      WAITING_START_RESULT: "Đang chờ thiết bị xác nhận bắt đầu",
      WAITING_STOP_RESULT: "Đang chờ thiết bị xác nhận dừng",
      WAITING_FINAL_METER: "Đang chờ số đo cuối cùng",
      WAITING_HANDOVER: "Đang chờ thiết bị bàn giao cổng",
      START_RESULT: "Đang chờ kết quả bắt đầu",
      STOP_RESULT: "Đang chờ kết quả dừng",
      FINAL_METER: "Đang chờ số đo cuối",
    }[value] ||
    value ||
    "Đang chờ xử lý"
  );
}
async function viewBooking(id) {
  const version = openDialog("Chi tiết lượt đặt");
  try {
    const booking = await api(`/bookings/${encodeURIComponent(id)}`);
    if (version !== state.dialogVersion) return;
    const content = $("#dialog-content");
    content.replaceChildren(
      h(
        "div",
        { class: "card-top" },
        h("h3", {}, booking.bookingCode || booking.bookingId),
        badge(booking.status),
      ),
      details([
        [
          "Trạm / cổng",
          `${booking.stationLabel || booking.stationId} / ${booking.portLabel || booking.portId}`,
        ],
        [
          "Khung giờ đặt ban đầu",
          `${time(booking.startAt)} → ${time(booking.endAt)}`,
        ],
        ["Ngày đặt", time(booking.createdAt)],
        ["Trạng thái lập phiếu", invoiceStateText(booking.invoiceState)],
      ]),
    );
    if (booking.cancellationReason)
      content.append(inlineNotice(reasonText(booking.cancellationReason)));
    if (booking.sessionId)
      content.append(
        button(
          "Theo dõi phiên sạc & phiếu",
          () => viewSession(booking.sessionId),
          "primary",
        ),
      );
    if (booking.status === "CONFIRMED") {
      content.append(
        inlineNotice(
          "Khi có mặt tại cổng, xem đơn giá hiện hành và xác nhận để bắt đầu. Thiết bị chỉ bắt đầu trong khung giờ được phép.",
        ),
      );
      const actions = h(
        "div",
        { class: "actions" },
        button("Xem giá & bắt đầu sạc", () => viewQuote(id), "primary"),
        button(
          "Hủy lượt đặt",
          async () => {
            content.replaceChildren(
              h("h3", {}, "Hủy lượt đặt này?"),
              h(
                "p",
                { class: "detail-intro" },
                `Bạn sẽ trả lại khung giờ ${time(booking.startAt)}. Thao tác hủy được áp dụng ngay.`,
              ),
              h(
                "div",
                { class: "actions" },
                button("Giữ lượt đặt", () => viewBooking(id)),
                button(
                  "Xác nhận hủy",
                  async () => {
                    await api(`/bookings/${encodeURIComponent(id)}/cancel`, {
                      method: "POST",
                    });
                    closeDialog();
                    await loadBookings();
                    notify("Đã hủy lượt đặt.", "success");
                  },
                  "danger",
                ),
              ),
            );
          },
          "danger",
        ),
      );
      content.append(actions);
    }
  } catch (error) {
    if (version === state.dialogVersion) showError(error, $("#dialog-content"));
  }
}
async function viewQuote(id) {
  const version = openDialog("Xác nhận đơn giá sạc");
  try {
    const quote = await api(`/bookings/${encodeURIComponent(id)}/start-quote`);
    if (version !== state.dialogVersion) return;
    const content = $("#dialog-content");
    const errorBox = h("div");
    content.replaceChildren(
      h(
        "p",
        { class: "detail-intro" },
        "Đơn giá được chốt khi hệ thống tiếp nhận yêu cầu bắt đầu sạc.",
      ),
      h(
        "div",
        { class: "operator-price" },
        money(quote.priceVndPerKwh),
        h("small", {}, " / kWh"),
      ),
      details([["Thời điểm tra giá", time(quote.capturedAt)]]),
      inlineNotice(
        "Phí tạm tính dựa trên số điện đo được. Phiếu chính thức chỉ xuất hiện khi thiết bị xác nhận kết thúc và số đo cuối.",
      ),
      errorBox,
      button(
        "Đồng ý giá & bắt đầu sạc",
        async () => {
          try {
            const receipt = await api(
              `/bookings/${encodeURIComponent(id)}/start`,
              {
                method: "POST",
                body: { acceptedTariffVersion: quote.tariffVersion },
              },
            );
            await viewSession(receipt.sessionId);
          } catch (error) {
            if (error.code === "PRICE_CHANGED") {
              await viewQuote(id);
              $("#dialog-content").prepend(
                inlineNotice(messages.PRICE_CHANGED, true),
              );
            } else showError(error, errorBox);
          }
        },
        "primary",
      ),
    );
  } catch (error) {
    if (version === state.dialogVersion) showError(error, $("#dialog-content"));
  }
}
function invoiceStateText(value) {
  return (
    {
      NOT_ELIGIBLE: "Chưa đủ căn cứ lập phiếu",
      PENDING_CREATION: "Đang tạo phiếu",
      TEMP_UNAVAILABLE: "Thu phí tạm thời chưa sẵn sàng",
      AVAILABLE: "Đã có phiếu",
    }[value] || "Chưa có phiên sạc"
  );
}
async function viewSession(id) {
  openDialog("Theo dõi phiên sạc");
  state.sessionId = id;
  await refreshSession();
}
async function refreshSession() {
  const id = state.sessionId,
    version = state.dialogVersion;
  if (!id || !$("#detail-dialog").open) return;
  try {
    const session = await api(`/sessions/${encodeURIComponent(id)}`);
    const view = await api(`/sessions/${encodeURIComponent(id)}/invoice`);
    if (state.sessionId !== id || state.dialogVersion !== version) return;
    const content = $("#dialog-content");
    const seconds = Number(session.durationSeconds || 0),
      duration = `${Math.floor(seconds / 60)} phút ${seconds % 60} giây`;
    content.replaceChildren(
      h(
        "div",
        { class: "card-top" },
        h("h3", {}, "Phiên sạc của bạn"),
        badge(session.status),
      ),
      h("p", { class: "hint" }, session.sessionId),
      h(
        "div",
        { class: "metrics" },
        metric("Điện năng đã đo", energy(session.energyWh)),
        metric("Thời lượng", duration),
        metric("Phí tạm tính", money(session.estimatedFeeVnd)),
      ),
      details([
        ["Bắt đầu thực tế", time(session.startedAt)],
        ["Kết thúc thực tế", time(session.endedAt)],
        ["Đơn giá đã chốt", `${money(session.priceVndPerKwh)} / kWh`],
        ["Số đo cập nhật", time(session.lastMeterAt)],
      ]),
    );
    if (session.pendingReason)
      content.append(inlineNotice(reasonText(session.pendingReason), true));
    if (session.staleData || session.disconnected)
      content.append(
        inlineNotice(
          session.disconnected
            ? "Mất kết nối thiết bị. Số đo đang hiển thị là dữ liệu gần nhất, chưa thể coi là kết quả cuối."
            : "Số đo cập nhật chậm. Phí tạm tính có thể thay đổi khi nhận dữ liệu mới.",
          true,
        ),
      );
    if (session.needsReview)
      content.append(
        inlineNotice(
          "Phiên đang được đối chiếu số đo. Cổng chỉ được nhả khi có đủ bằng chứng kết thúc.",
          true,
        ),
      );
    const errorBox = h("div");
    const controls = sessionControls(session);
    if (controls.canRequestStop)
      content.append(
        button(
          "Yêu cầu dừng sạc",
          async () => {
            try {
              await api(`/sessions/${encodeURIComponent(id)}/stop`, {
                method: "POST",
              });
              await refreshSession();
            } catch (error) {
              showError(error, errorBox);
            }
          },
          "danger",
        ),
      );
    if (controls.notice) content.append(inlineNotice(controls.notice));
    if (session.handoverAt)
      content.append(
        h(
          "p",
          { class: "hint" },
          `Cổng đã bàn giao: ${time(session.handoverAt)}`,
        ),
      );
    content.append(errorBox);
    const invoiceSection = h(
      "section",
      { class: "dialog-section" },
      h("h3", {}, "Phiếu & thanh toán"),
    );
    content.append(invoiceSection);
    await renderInvoice(invoiceSection, view, true);
    content.append(
      h(
        "p",
        { class: "loading-note" },
        "Tự động cập nhật mỗi 3 giây · Giờ Việt Nam.",
      ),
    );
  } catch (error) {
    if (state.sessionId === id && state.dialogVersion === version) {
      const content = $("#dialog-content");
      if (!content.querySelector(".metrics")) showError(error, content);
      else
        content.append(
          h("div", { class: "inline-error" }, errorMessage(error)),
        );
    }
  } finally {
    if (
      state.sessionId === id &&
      state.dialogVersion === version &&
      $("#detail-dialog").open
    ) {
      clearTimeout(state.timer);
      state.timer = setTimeout(refreshSession, 3000);
    }
  }
}
function metric(name, value) {
  return h(
    "div",
    { class: "metric" },
    h("span", {}, name),
    h("strong", {}, value),
  );
}
async function renderInvoice(target, view, canPay = false, suppliedAttempts) {
  if (view.invoiceState !== "AVAILABLE" || !view.invoice) {
    target.append(
      inlineNotice(
        invoiceStateText(view.invoiceState),
        view.invoiceState === "TEMP_UNAVAILABLE",
      ),
    );
    return;
  }
  const invoice = view.invoice;
  target.append(
    h(
      "div",
      { class: "card-top" },
      h("span", { class: "code" }, invoice.invoiceId),
      badge(invoice.status),
    ),
    details([
      [
        "Trạm / cổng",
        `${invoice.stationLabel || invoice.stationId} / ${invoice.portLabel || invoice.portId}`,
      ],
      ["Điện năng chính thức", energy(invoice.energyWh)],
      ["Thời gian bắt đầu", time(invoice.startedAt)],
      ["Thời gian kết thúc", time(invoice.endedAt)],
      ["Đơn giá", `${money(invoice.priceVndPerKwh)} / kWh`],
      ["Thời gian chốt", time(invoice.finalizedAt)],
    ]),
    h(
      "div",
      { class: "invoice-total" },
      "Tổng tiền trên phiếu",
      h("strong", {}, money(invoice.totalVnd)),
    ),
  );
  if (invoice.needsReview)
    target.append(
      inlineNotice(
        "Kết quả đang được đối chiếu. Tạm thời không mở thêm lần thanh toán.",
        true,
      ),
    );
  let attempts = suppliedAttempts || [];
  if (canPay) {
    try {
      const result = await api(
        `/invoices/${encodeURIComponent(invoice.invoiceId)}/payment-attempts`,
      );
      attempts = result.paymentAttempts || result.items || [];
    } catch (error) {
      target.append(
        inlineNotice(
          `Chưa thể tra cứu các lần thanh toán: ${errorMessage(error)}`,
          true,
        ),
      );
      return;
    }
  }
  const inProgress = attempts.some((a) =>
    ["PENDING", "VERIFY_PENDING"].includes(a.status),
  );
  if (
    canPay &&
    invoice.status === "UNPAID" &&
    !invoice.needsReview &&
    !inProgress
  ) {
    const errorBox = h("div");
    target.append(
      button(
        "Thanh toán mô phỏng",
        async () => {
          try {
            await api(
              `/invoices/${encodeURIComponent(invoice.invoiceId)}/payment-attempts`,
              { method: "POST" },
            );
            await refreshSession();
          } catch (error) {
            showError(error, errorBox);
            if (error.code === "PAYMENT_IN_PROGRESS") await refreshSession();
          }
        },
        "primary",
      ),
      errorBox,
      h(
        "p",
        { class: "hint" },
        "Chỉ kết quả đã được xác minh từ nguồn mô phỏng mới cập nhật trạng thái đã thanh toán.",
      ),
    );
  }
  if (inProgress)
    target.append(
      inlineNotice(
        "Đã tiếp nhận thanh toán. Đang chờ kết quả xác minh từ nguồn thanh toán.",
      ),
    );
  if (attempts.length)
    target.append(
      h("h3", { class: "dialog-section" }, "Các lần thanh toán"),
      ...attempts.map((attempt) =>
        h(
          "div",
          { class: "attempt" },
          h(
            "span",
            {},
            attempt.attemptId,
            h("br"),
            `Tiếp nhận: ${time(attempt.createdAt)}`,
            h("br"),
            `Xác minh: ${time(attempt.verifiedAt)}`,
          ),
          badge(attempt.status),
        ),
      ),
    );
}
async function loadOperator() {
  const target = $("#operator-stations");
  loading(target);
  try {
    const result = await api("/operator/stations");
    target.replaceChildren();
    const select = $("#sales-filter").elements.stationId,
      previous = select.value;
    select.replaceChildren(
      h("option", { value: "" }, "Tất cả trạm được quản lý"),
    );
    for (const station of result.items || []) {
      select.append(h("option", { value: station.stationId }, station.name));
      target.append(
        h(
          "article",
          { class: "station-card tariff-card" },
          h(
            "div",
            { class: "station-card-body" },
            h(
              "div",
              { class: "station-heading" },
              h(
                "span",
                { class: "station-symbol" },
                h("img", {
                  src: "./assets/station-icon-3d.jpg",
                  alt: "",
                  class: "station-3d-thumb",
                  loading: "lazy",
                  width: "64",
                  height: "64",
                }),
              ),
              h(
                "div",
                { class: "station-title-wrap" },
                h("h3", {}, station.name),
                h(
                  "span",
                  { class: "station-live-pill" },
                  h("span", { class: "station-live-dot", "aria-hidden": "true" }),
                  `Hiệu lực: ${time(station.effectiveAt)}`,
                ),
              ),
            ),
          ),
          h(
            "footer",
            { class: "price-row" },
            h(
              "div",
              {},
              h("span", { class: "tariff-meta" }, "Giá hiện hành"),
              h(
                "div",
                { class: "operator-price" },
                money(station.priceVndPerKwh),
                h("small", {}, " / kWh"),
              ),
            ),
            h(
              "div",
              { class: "p2-actions", style: "margin-bottom:0" },
              button(
                [icon("clock"), "Xem lịch sử thay đổi giá"],
                () => showTariffHistory(station),
                "secondary small",
              ),
              button(
                [icon("receipt"), "Cập nhật đơn giá"],
                () => editTariff(station),
                "primary small",
              ),
            ),
          ),
        ),
      );
    }
    select.value = previous;
    if (!target.children.length)
      empty(
        target,
        "Chưa có trạm được cấp quyền",
        "Tài khoản hiện chưa được phân công quản lý trạm nào.",
        "station",
      );
  } catch (error) {
    empty(target, "Chưa thể tải trạm quản lý", errorMessage(error), "warning");
    showError(error);
  }
}
async function showTariffHistory(station) {
  openDialog(`Lịch sử thay đổi giá — ${station.name}`);
  const box = $("#dialog-content");
  loading(box, "Đang tải lịch sử thay đổi giá…");
  const statusMap = {
    ACTIVE: ["Đang áp dụng", "is-ok"],
    SCHEDULED: ["Sắp áp dụng", "is-warn"],
    PAST: ["Giá cũ", "is-off"],
  };
  try {
    const data = await api(
      `/operator/stations/${encodeURIComponent(station.stationId)}/tariffs`,
    );
    const items = data.items || [];
    const listEl = h("div", { class: "p2-list" });
    for (const item of items) {
      const [labelText, tone] = statusMap[item.status] || [
        item.status,
        "is-muted",
      ];
      const cardTone = tone.replace(/^is-/, "tone-");
      listEl.append(
        h(
          "article",
          { class: `p2-record ${cardTone}` },
          h(
            "div",
            { class: "p2-record-heading" },
            h(
              "div",
              {},
              h("h3", {}, `${money(item.priceVndPerKwh)} / kWh`),
              h("p", { class: "muted" }, `Hiệu lực từ ${time(item.effectiveAt)}`),
            ),
            h("span", { class: `p2-status-pill ${tone}` }, labelText),
          ),
          h(
            "p",
            { class: "muted", style: "margin:0;font-size:.82rem" },
            `Người cập nhật: ${item.changedBy || "Hệ thống"} · Mã phiên bản: ${item.tariffVersion.slice(0, 8)}`,
          ),
        ),
      );
    }
    if (!items.length) {
      listEl.append(h("p", { class: "info-box" }, "Chưa có lịch sử đơn giá."));
    }
    box.replaceChildren(
      h(
        "div",
        { class: "p2-actions" },
        button(
          [icon("receipt"), "Cập nhật đơn giá"],
          () => editTariff(station),
          "primary small",
        ),
        button(
          [icon("refresh"), "Làm mới"],
          () => showTariffHistory(station),
          "secondary small",
        ),
      ),
      listEl,
    );
  } catch (error) {
    box.replaceChildren();
    showError(error, box);
  }
}
function formatVndInput(raw) {
  const digits = String(raw || "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  return digits ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "";
}
function parseVndInput(raw) {
  return String(raw || "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
}
function vnDateTimeLocal(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}`;
}
function createVnDateTimePicker(onChange = () => {}) {
  let selected = null; // { y, m (0-11), d, hh, mm }
  const nowParts = vnDateTimeLocal(new Date());
  let viewYear = Number(nowParts.slice(0, 4));
  let viewMonth = Number(nowParts.slice(5, 7)) - 1;
  let open = false;

  const pad = (n) => String(n).padStart(2, "0");
  const getValue = () =>
    selected
      ? `${selected.y}-${pad(selected.m + 1)}-${pad(selected.d)}T${pad(selected.hh)}:${pad(selected.mm)}`
      : "";
  const formatDisplay = () =>
    selected
      ? `${pad(selected.d)}/${pad(selected.m + 1)}/${selected.y} · ${pad(selected.hh)}:${pad(selected.mm)} (giờ VN)`
      : "Áp dụng ngay (bấm để chọn ngày giờ)";

  const triggerText = h("span", { class: "p2-dt-label" }, formatDisplay());
  const clearBtn = h(
    "button",
    {
      type: "button",
      class: "p2-dt-clear",
      title: "Xóa thời điểm hiệu lực",
      onclick: (e) => {
        e.stopPropagation();
        selected = null;
        sync();
      },
    },
    "×",
  );
  const trigger = h(
    "button",
    {
      type: "button",
      class: "p2-dt-trigger",
      onclick: () => {
        open = !open;
        popover.hidden = !open;
        if (open) renderCalendar();
      },
    },
    icon("calendar"),
    triggerText,
    clearBtn,
  );

  const popover = h("div", { class: "p2-dt-popover", hidden: "" });
  const monthLabel = h("strong", { class: "p2-dt-month" });
  const grid = h("div", { class: "p2-dt-grid" });

  function makeStepper(max, unit, getNum, setNum) {
    const input = h("input", {
      type: "text",
      inputmode: "numeric",
      class: "p2-dt-num",
      maxlength: "2",
      value: pad(getNum()),
    });
    const commit = (val) => {
      ensureSelected();
      const n = ((Number(val) % (max + 1)) + (max + 1)) % (max + 1);
      setNum(Number.isFinite(n) ? n : 0);
      input.value = pad(getNum());
      sync();
    };
    input.addEventListener("change", () =>
      commit(input.value.replace(/\D/g, "") || 0),
    );
    const wrap = h(
      "div",
      { class: "p2-dt-stepper" },
      h(
        "button",
        {
          type: "button",
          class: "p2-dt-step",
          onclick: () => commit(getNum() - 1),
        },
        "−",
      ),
      input,
      h("span", { class: "p2-dt-unit" }, unit),
      h(
        "button",
        {
          type: "button",
          class: "p2-dt-step",
          onclick: () => commit(getNum() + 1),
        },
        "+",
      ),
    );
    return {
      wrap,
      refresh: () => {
        input.value = pad(getNum());
      },
    };
  }

  const getFallbackTime = () => {
    const cur = vnDateTimeLocal(new Date());
    return { hh: Number(cur.slice(11, 13)), mm: Number(cur.slice(14, 16)) };
  };
  const hourStepper = makeStepper(
    23,
    "giờ",
    () => (selected ? selected.hh : getFallbackTime().hh),
    (v) => {
      selected.hh = v;
    },
  );
  const minStepper = makeStepper(
    59,
    "phút",
    () => (selected ? selected.mm : getFallbackTime().mm),
    (v) => {
      selected.mm = v;
    },
  );

  function ensureSelected() {
    if (!selected) {
      const cur = vnDateTimeLocal(new Date());
      selected = {
        y: Number(cur.slice(0, 4)),
        m: Number(cur.slice(5, 7)) - 1,
        d: Number(cur.slice(8, 10)),
        hh: Number(cur.slice(11, 13)),
        mm: Number(cur.slice(14, 16)),
      };
    }
  }

  function renderCalendar() {
    monthLabel.textContent = `Tháng ${viewMonth + 1}, ${viewYear}`;
    grid.replaceChildren();
    for (const wd of ["T2", "T3", "T4", "T5", "T6", "T7", "CN"]) {
      grid.append(h("span", { class: "p2-dt-wd" }, wd));
    }
    const first = new Date(viewYear, viewMonth, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const todayStr = vnDateTimeLocal(new Date()).slice(0, 10);

    for (let i = 0; i < startOffset; i++) grid.append(h("span", {}));
    for (let day = 1; day <= daysInMonth; day++) {
      const dayStr = `${viewYear}-${pad(viewMonth + 1)}-${pad(day)}`;
      const isPast = dayStr < todayStr;
      const isSelected =
        selected &&
        selected.y === viewYear &&
        selected.m === viewMonth &&
        selected.d === day;
      const isToday = dayStr === todayStr;
      grid.append(
        h(
          "button",
          {
            type: "button",
            class: `p2-dt-day${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}`,
            disabled: isPast,
            onclick: () => {
              ensureSelected();
              selected.y = viewYear;
              selected.m = viewMonth;
              selected.d = day;
              sync();
              renderCalendar();
            },
          },
          String(day),
        ),
      );
    }
    hourStepper.refresh();
    minStepper.refresh();
  }

  function sync() {
    triggerText.textContent = formatDisplay();
    trigger.classList.toggle("has-value", Boolean(selected));
    clearBtn.hidden = !selected;
    onChange(getValue());
  }

  function setIsoLocal(val) {
    if (!val) {
      selected = null;
    } else {
      selected = {
        y: Number(val.slice(0, 4)),
        m: Number(val.slice(5, 7)) - 1,
        d: Number(val.slice(8, 10)),
        hh: Number(val.slice(11, 13)),
        mm: Number(val.slice(14, 16)),
      };
      viewYear = selected.y;
      viewMonth = selected.m;
    }
    sync();
    if (open) renderCalendar();
  }

  popover.append(
    h(
      "div",
      { class: "p2-dt-head" },
      h(
        "button",
        {
          type: "button",
          class: "p2-dt-nav",
          onclick: () => {
            viewMonth--;
            if (viewMonth < 0) {
              viewMonth = 11;
              viewYear--;
            }
            renderCalendar();
          },
        },
        "‹",
      ),
      monthLabel,
      h(
        "button",
        {
          type: "button",
          class: "p2-dt-nav",
          onclick: () => {
            viewMonth++;
            if (viewMonth > 11) {
              viewMonth = 0;
              viewYear++;
            }
            renderCalendar();
          },
        },
        "›",
      ),
    ),
    grid,
    h(
      "div",
      { class: "p2-dt-time" },
      h("span", { class: "p2-dt-time-label" }, "Giờ áp dụng:"),
      hourStepper.wrap,
      minStepper.wrap,
      h(
        "button",
        {
          type: "button",
          class: "button primary small",
          onclick: () => {
            ensureSelected();
            sync();
            open = false;
            popover.hidden = true;
          },
        },
        "Xong",
      ),
    ),
  );

  sync();
  const root = h("div", { class: "p2-dt-wrap" }, trigger, popover);
  return { root, getValue, setIsoLocal };
}
function editTariff(station) {
  openDialog("Cập nhật đơn giá");
  const form = h("form", { class: "tariff-form p2-tariff-editor" });
  const errorBox = h("div");
  const currentNum = Number(parseVndInput(station.priceVndPerKwh)) || 0;

  const deltaBadge = h("span", { class: "p2-status-pill is-muted" }, "Không đổi");
  const summaryCard = h(
    "div",
    { class: "p2-tariff-summary" },
    h(
      "div",
      {},
      h("span", { class: "p2-kind-tag" }, "Trạm quản lý"),
      h("h3", { style: "margin:2px 0 4px" }, station.name),
      h(
        "p",
        { class: "muted", style: "margin:0;font-size:.84rem" },
        `Giá hiện hành: ${money(station.priceVndPerKwh)} / kWh`,
      ),
    ),
    deltaBadge,
  );

  const price = h("input", {
    name: "price",
    type: "text",
    inputmode: "numeric",
    required: "",
    class: "p2-price-input",
    value: formatVndInput(station.priceVndPerKwh),
    maxlength: "17",
    placeholder: "VD: 3.500",
  });

  const previewBanner = h("div", { class: "p2-tariff-preview is-now" });

  function updateDelta() {
    const nextNum = Number(parseVndInput(price.value)) || 0;
    if (!nextNum) {
      deltaBadge.className = "p2-status-pill is-off";
      deltaBadge.textContent = "Chưa nhập giá";
      return;
    }
    const diff = nextNum - currentNum;
    if (diff === 0) {
      deltaBadge.className = "p2-status-pill is-muted";
      deltaBadge.textContent = "Giữ nguyên giá";
    } else if (diff > 0) {
      const pct = currentNum ? ` (+${((diff / currentNum) * 100).toFixed(1).replace(/\.0$/, "")}%)` : "";
      deltaBadge.className = "p2-status-pill is-warn";
      deltaBadge.textContent = `+${formatVndInput(diff)} ₫${pct}`;
    } else {
      const pct = currentNum ? ` (${((diff / currentNum) * 100).toFixed(1).replace(/\.0$/, "")}%)` : "";
      deltaBadge.className = "p2-status-pill is-ok";
      deltaBadge.textContent = `−${formatVndInput(Math.abs(diff))} ₫${pct}`;
    }
  }

  function setPriceNum(val) {
    const clamped = Math.max(100, Math.round(val));
    price.value = formatVndInput(clamped);
    updateDelta();
  }

  price.addEventListener("input", () => {
    price.value = formatVndInput(price.value);
    updateDelta();
  });

  const priceAdjustRow = h(
    "div",
    { class: "p2-quick-times" },
    ...[
      ["−500 ₫", -500],
      ["+500 ₫", 500],
      ["+1.000 ₫", 1000],
    ].map(([lbl, step]) =>
      h(
        "button",
        {
          type: "button",
          class: "p2-time-chip",
          onclick: () =>
            setPriceNum((Number(parseVndInput(price.value)) || currentNum) + step),
        },
        lbl,
      ),
    ),
  );

  let activeQuickKey = "now";
  const quickButtons = new Map();

  function refreshQuickState() {
    for (const [k, btn] of quickButtons.entries()) {
      btn.classList.toggle("is-active", k === activeQuickKey);
    }
  }

  function updateSchedulePreview(val) {
    errorBox.replaceChildren();
    if (!val) {
      previewBanner.className = "p2-tariff-preview is-now";
      previewBanner.replaceChildren(
        icon("bolt"),
        h(
          "span",
          {},
          "Áp dụng ngay sau khi lưu cho các lượt bắt đầu phiên mới. Các phiên đang sạc vẫn giữ nguyên đơn giá cũ.",
        ),
      );
      return;
    }
    const targetMs = Date.parse(`${val}+07:00`);
    const diffMin = Math.round((targetMs - Date.now()) / 60000);
    if (diffMin < 0) {
      previewBanner.className = "p2-tariff-preview is-error";
      previewBanner.replaceChildren(
        icon("warning"),
        h(
          "span",
          {},
          "Thời điểm đã chọn nằm trong quá khứ. Vui lòng chọn giờ từ hiện tại trở đi hoặc chọn Áp dụng ngay.",
        ),
      );
      return;
    }
    const d = val.slice(8, 10),
      mo = val.slice(5, 7),
      y = val.slice(0, 4),
      hm = val.slice(11, 16);
    const countdown =
      diffMin < 1
        ? "ngay bây giờ"
        : diffMin < 60
          ? `sau ${diffMin} phút`
          : `sau ${Math.floor(diffMin / 60)} giờ ${diffMin % 60 ? `${diffMin % 60} phút` : ""}`.trim();
    previewBanner.className = "p2-tariff-preview is-scheduled";
    previewBanner.replaceChildren(
      icon("clock"),
      h(
        "span",
        {},
        `Lên lịch áp dụng từ ${hm} ngày ${d}/${mo}/${y} (${countdown}). Giá hiện hành vẫn giữ nguyên cho đến đúng giờ này.`,
      ),
    );
  }

  const picker = createVnDateTimePicker((val) => {
    if (!val) activeQuickKey = "now";
    else if (activeQuickKey === "now") activeQuickKey = "custom";
    refreshQuickState();
    updateSchedulePreview(val);
  });

  const quickPick = (key, labelText, compute) => {
    const btn = h(
      "button",
      {
        type: "button",
        class: "p2-time-chip",
        onclick: () => {
          activeQuickKey = key;
          picker.setIsoLocal(compute());
          refreshQuickState();
        },
      },
      labelText,
    );
    quickButtons.set(key, btn);
    return btn;
  };

  const quickRow = h(
    "div",
    { class: "p2-quick-times" },
    quickPick("now", "Áp dụng ngay", () => ""),
    quickPick("15m", "+15 phút", () =>
      vnDateTimeLocal(new Date(Date.now() + 15 * 60000)),
    ),
    quickPick("1h", "+1 giờ", () =>
      vnDateTimeLocal(new Date(Date.now() + 60 * 60000)),
    ),
    quickPick("tomorrow", "00:00 ngày mai", () => {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60000);
      return `${vnDateTimeLocal(tomorrow).slice(0, 10)}T00:00`;
    }),
  );

  const submitBtn = h(
    "button",
    { type: "submit", class: "button primary" },
    icon("check"),
    "Lưu đơn giá",
  );
  const footerActions = h(
    "div",
    { class: "p2-tariff-footer" },
    button(
      [icon("clock"), "Xem lịch sử giá"],
      () => showTariffHistory(station),
      "secondary",
    ),
    submitBtn,
  );

  form.append(
    summaryCard,
    h(
      "div",
      { class: "p2-dt-field" },
      h("span", { class: "p2-dt-field-label" }, "Đơn giá mới"),
      h(
        "div",
        { class: "p2-price-input-wrap" },
        price,
        h("span", { class: "p2-price-unit" }, "₫ / kWh"),
      ),
      priceAdjustRow,
    ),
    h(
      "div",
      { class: "p2-dt-field" },
      h(
        "span",
        { class: "p2-dt-field-label" },
        "Thời điểm hiệu lực (giờ Việt Nam)",
      ),
      quickRow,
      picker.root,
    ),
    previewBanner,
    errorBox,
    footerActions,
  );

  updateDelta();
  refreshQuickState();
  updateSchedulePreview("");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.replaceChildren();
    const numericPrice = parseVndInput(price.value);
    if (!numericPrice || Number(numericPrice) < 1) {
      showError(new Error("Đơn giá phải lớn hơn 0 ₫/kWh."), errorBox);
      return;
    }
    const effectiveVal = picker.getValue();
    if (effectiveVal && Date.parse(`${effectiveVal}+07:00`) < Date.now() - 30000) {
      showError(
        new Error(
          "Thời điểm hiệu lực phải từ hiện tại trở đi. Hãy chọn lại giờ hoặc chọn Áp dụng ngay.",
        ),
        errorBox,
      );
      return;
    }
    await runButton(submitBtn, async () => {
      try {
        await api(
          `/operator/stations/${encodeURIComponent(station.stationId)}/tariffs`,
          {
            method: "POST",
            body: {
              priceVndPerKwh: numericPrice,
              expectedRevision: station.tariffRevision,
              ...(effectiveVal ? { effectiveAt: toIso(effectiveVal) } : {}),
            },
          },
        );
        closeDialog();
        await loadOperator();
        notify("Đã lưu phiên bản giá mới.", "success");
      } catch (error) {
        showError(error, errorBox);
        if (error.code === "TARIFF_CONFLICT")
          errorBox.append(
            button("Làm mới giá", async () => {
              closeDialog();
              await loadOperator();
            }),
          );
      }
    });
  });
  $("#dialog-content").replaceChildren(form);
}
async function loadSales(more = false) {
  const target = $("#sales");
  try {
    if (!more) {
      loading(target);
      state.salesCursor = null;
    }
    const params = searchParams($("#sales-filter"));
    if (more && state.salesCursor) params.set("cursor", state.salesCursor);
    const result = await api(`/operator/sales?${params}`);
    if (!more) target.replaceChildren();
    (result.items || []).forEach((booking) =>
      target.append(bookingCard(booking, true)),
    );
    if (!target.children.length)
      empty(
        target,
        "Không có giao dịch phù hợp",
        "Thử thay đổi trạm, khoảng ngày hoặc trạng thái lọc.",
        "receipt",
      );
    state.salesCursor = result.nextCursor;
    $("#more-sales").hidden = !result.nextCursor;
  } catch (error) {
    if (!more)
      empty(
        target,
        "Chưa thể tra cứu giao dịch",
        errorMessage(error),
        "warning",
      );
    showError(error);
  }
}
async function viewSale(id) {
  const version = openDialog("Chi tiết giao dịch");
  try {
    const data = await api(`/operator/sales/${encodeURIComponent(id)}`);
    if (version !== state.dialogVersion) return;
    const b = data.booking,
      s = data.session;
    const content = $("#dialog-content");
    content.replaceChildren(
      h(
        "div",
        { class: "card-top" },
        h("h3", {}, b.bookingCode || b.bookingId),
        badge(b.status),
      ),
      details([
        ["Khách hàng", b.customerId],
        [
          "Trạm / cổng",
          `${b.stationLabel || b.stationId} / ${b.portLabel || b.portId}`,
        ],
        ["Khung giờ đặt ban đầu", `${time(b.startAt)} → ${time(b.endAt)}`],
        ["Ngày tạo lượt đặt", time(b.createdAt)],
      ]),
    );
    if (s)
      content.append(
        h(
          "section",
          { class: "dialog-section" },
          h(
            "div",
            { class: "card-top" },
            h("h3", {}, "Phiên sạc"),
            badge(s.status),
          ),
          details([
            ["Mã phiên", s.sessionId],
            ["Điện năng", energy(s.energyWh)],
            ["Bắt đầu thực tế", time(s.startedAt)],
            ["Kết thúc thực tế", time(s.endedAt)],
            ["Giá đã chốt", `${money(s.priceVndPerKwh)} / kWh`],
            ["Phí tạm tính", money(s.estimatedFeeVnd)],
          ]),
          s.pendingReason
            ? inlineNotice(reasonText(s.pendingReason), true)
            : null,
        ),
      );
    else content.append(inlineNotice("Lượt đặt này chưa có phiên sạc."));
    const section = h(
      "section",
      { class: "dialog-section" },
      h("h3", {}, "Phiếu & thanh toán"),
    );
    content.append(section);
    await renderInvoice(section, data, false, data.paymentAttempts);
    if (data.canCancelBooking || (b.status === "CONFIRMED" && !s))
      content.append(
        button(
          "Hủy lịch không phục vụ được",
          () =>
            managementUI(managementContext(content)).confirm(
              "Hủy lượt đặt",
              "Lý do được lưu trong lịch sử để khách biết. Lượt đặt đã bắt đầu hoặc chưa rõ kết quả START sẽ được giữ.",
              async (reason) => {
                await api(
                  `/operator/bookings/${encodeURIComponent(id)}/cancel`,
                  {
                    method: "POST",
                    body: { expectedVersion: b.version, reason },
                  },
                );
                await viewSale(id);
              },
            ),
          "danger",
        ),
      );
    if (data.invoice && data.canVerifyPayment)
      for (const attempt of data.paymentAttempts || [])
        section.append(
          button("Đối soát lần thanh toán", () =>
            reconcileAttempt(
              managementContext(content),
              data.invoice,
              attempt,
              () => viewSale(id),
            ),
          ),
        );
    content.append(
      button("Làm mới giao dịch", () => viewSale(id), "secondary"),
    );
  } catch (error) {
    if (version === state.dialogVersion) showError(error, $("#dialog-content"));
  }
}
installManagement();
decorateWorkspace();
setupDock();
$("#hero-find").addEventListener("click", () => {
  $("#search-form").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center" });
  $("#search-form .date-trigger").focus({ preventScroll: true });
});
function setAuthMode(registering) {
  const loginForm = $("#login-form");
  const registerForm = $("#register-form");
  const toggle = $("#register-toggle");
  const card = $(".login-card");
  const heading = card?.querySelector("h2");
  const subtitle = card?.querySelector(":scope > .muted");
  const samples = card?.querySelector(".sample-accounts");
  loginForm.hidden = registering;
  registerForm.hidden = !registering;
  if (samples) samples.hidden = registering;
  if (heading) heading.textContent = registering ? "Tạo tài khoản," : "Chào bạn,";
  if (subtitle)
    subtitle.textContent = registering
      ? "Đăng ký khách hàng mới để đặt chỗ sạc."
      : "Đăng nhập để bắt đầu hành trình.";
  toggle.textContent = registering
    ? "Đã có tài khoản? Quay lại đăng nhập"
    : "Chưa có tài khoản? Đăng ký";
  const activeForm = registering ? registerForm : loginForm;
  activeForm.classList.remove("auth-anim");
  void activeForm.offsetWidth;
  activeForm.classList.add("auth-anim");
  if (registering) registerForm.elements.identifier.focus();
}
$("#register-toggle").addEventListener("click", () => {
  setAuthMode($("#register-form").hidden);
});
$("#register-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  await withBusyButton(
    form.querySelector("button[type=submit]"),
    async () => {
      $("#register-error").textContent = "";
      await api("/auth/register", {
        method: "POST",
        body: {
          identifier: form.elements.identifier.value,
          password: form.elements.password.value,
        },
      });
      $("#login-form").elements.identifier.value =
        form.elements.identifier.value;
      form.elements.password.value = "";
      setAuthMode(false);
      $("#login-error").textContent = "Đã tạo tài khoản. Bạn có thể đăng nhập.";
      $("#login-form").elements.password.focus();
    },
    (error) => {
      $("#register-error").textContent = errorMessage(error);
    },
  );
});
$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#login-error").textContent = "";
  await runButton(event.currentTarget.querySelector("button"), async () => {
    try {
      const form = $("#login-form");
      const loginName = form.elements.identifier.value.trim();
      const user = await api("/auth/login", {
        method: "POST",
        body: {
          identifier: loginName,
          password: form.elements.password.value,
        },
      });
      if (loginName) sessionStorage.setItem("tramsac_login_name", loginName);
      form.elements.password.value = "";
      await signInView(user);
    } catch (error) {
      $("#login-error").textContent = errorMessage(error);
    }
  });
});
document.querySelectorAll("[data-sample]").forEach((el) =>
  el.addEventListener("click", () => {
    const form = $("#login-form");
    form.elements.identifier.value = el.dataset.sample;
    form.elements.password.value = "Demo123!";
    form.elements.identifier.focus();
  }),
);
function confirmLogout() {
  let modal = $("#logout-confirm-dialog");
  if (!modal) {
    modal = h("dialog", {
      id: "logout-confirm-dialog",
      class: "confirm-dialog",
      "aria-labelledby": "logout-confirm-title",
    });
    document.body.append(modal);
  }
  const stayBtn = h(
    "button",
    { type: "button", class: "button secondary", onclick: () => modal.close() },
    "Ở lại",
  );
  const confirmBtn = button(
    [icon("logout"), h("span", {}, "Đăng xuất")],
    async () => {
      await api("/auth/logout", { method: "POST" });
      modal.close();
      signOutView();
    },
    "danger-solid",
  );
  modal.replaceChildren(
    h("span", { class: "confirm-icon-wrap", "aria-hidden": "true" }, icon("logout")),
    h("h2", { id: "logout-confirm-title" }, "Đăng xuất tài khoản?"),
    h(
      "p",
      { class: "muted" },
      "Bạn sẽ cần đăng nhập lại để tiếp tục đặt chỗ và theo dõi phiên sạc.",
    ),
    h("footer", { class: "confirm-actions" }, stayBtn, confirmBtn),
  );
  if (!modal.open) modal.showModal();
}
$("#logout").addEventListener("click", () => confirmLogout());
document
  .querySelectorAll("[data-tab]")
  .forEach((el) =>
    el.addEventListener("click", () => switchTab(el.dataset.tab)),
  );
$("#search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  runButton(event.currentTarget.querySelector("[type=submit]"), () =>
    searchStations(),
  );
});
function setSearchLocation(lat, lng, label) {
  state.showAllStations = false;
  const form = $("#search-form");
  form.elements.lat.value = String(lat);
  form.elements.lng.value = String(lng);
  if (label) $("#location-label").textContent = label;
}
async function reverseGeocodeLabel(lat, lng) {
  try {
    const res = await fetch(
      `/reverse-geocode?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
    );
    if (res.ok) {
      const data = await res.json();
      if (data?.label) return data.label;
    }
  } catch {}
  return `Vị trí của bạn (${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)})`;
}
function installLocationSearch() {
  const input = $("#location-input");
  if (!input) return;
  let menu = null;
  let timer = null;
  function closeSuggestions() {
    if (menu) {
      menu.remove();
      menu = null;
    }
  }
  document.addEventListener("pointerdown", (e) => {
    if (menu && !menu.contains(e.target) && e.target !== input) closeSuggestions();
  });
  window.addEventListener("scroll", closeSuggestions, true);
  async function lookup(query, autoPick = false) {
    const q = query.trim();
    if (q.length < 2) {
      closeSuggestions();
      return false;
    }
    try {
      const res = await fetch(`/geocode?q=${encodeURIComponent(q)}`);
      if (!res.ok) return false;
      const { items = [] } = await res.json();
      if (!items.length) {
        closeSuggestions();
        if (autoPick) notify("Không tìm thấy địa chỉ này. Hãy thử nhập tên đường hoặc quận/huyện.", "error");
        return false;
      }
      if (autoPick) {
        const first = items[0];
        setSearchLocation(first.lat, first.lng, first.label);
        input.value = first.label;
        closeSuggestions();
        return true;
      }
      closeSuggestions();
      const rect = input.closest(".location-input-box").getBoundingClientRect();
      menu = h("div", { class: "custom-select-menu location-suggestions", role: "listbox" });
      for (const item of items) {
        menu.append(
          h(
            "button",
            {
              type: "button",
              class: "custom-select-option location-suggestion-item",
              onclick: () => {
                setSearchLocation(item.lat, item.lng, item.label);
                input.value = item.label;
                closeSuggestions();
                searchStations();
              },
            },
            icon("pin"),
            h("span", {}, item.label),
          ),
        );
      }
      menu.style.left = `${Math.max(8, rect.left)}px`;
      menu.style.width = `${Math.max(rect.width, 280)}px`;
      menu.style.top = `${rect.bottom + 6}px`;
      document.body.append(menu);
      return true;
    } catch {
      return false;
    }
  }
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => lookup(input.value, false), 320);
  });
  input.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") closeSuggestions();
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(timer);
      const ok = await lookup(input.value, true);
      if (ok) await searchStations();
    }
  });
  $("#search-form").addEventListener(
    "submit",
    async (e) => {
      state.showAllStations = false;
      const q = input.value.trim();
      if (q && q !== $("#location-label").textContent.trim()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const ok = await lookup(q, true);
        if (ok) await searchStations();
      }
    },
    true,
  );
}
$("#show-all-stations").addEventListener("click", (event) =>
  runButton(event.currentTarget, async () => {
    $("#notice").hidden = true;
    state.showAllStations = true;
    const form = $("#search-form");
    if ($("#location-input")) $("#location-input").value = "";
    form.elements.connectorType.value = "";
    form.elements.connectorType.dispatchEvent(new Event("change", { bubbles: true }));
    $("#location-label").textContent = "Toàn quốc (tất cả trạm)";
    await searchStations();
  }),
);
$("#locate").addEventListener("click", (event) =>
  runButton(event.currentTarget, async () => {
    $("#notice").hidden = true;
    const applyLoc = async (lat, lng, presetLabel = "") => {
      const place = presetLabel || (await reverseGeocodeLabel(lat, lng));
      setSearchLocation(lat, lng, place);
      if ($("#location-input")) $("#location-input").value = "";
      await searchStations();
    };
    const tryIpLocate = async () => {
      try {
        const r = await fetch("/ip-locate");
        if (r.ok) {
          const d = await r.json();
          if (Number.isFinite(d.lat) && Number.isFinite(d.lng)) {
            await applyLoc(d.lat, d.lng, d.label || "");
            return true;
          }
        }
      } catch {}
      return false;
    };
    if (!navigator.geolocation) {
      if (!(await tryIpLocate())) {
        notify("Trình duyệt chưa hỗ trợ định vị. Bạn có thể nhập địa chỉ để tìm.", "error");
      }
      return;
    }
    await new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          await applyLoc(position.coords.latitude, position.coords.longitude);
          resolve();
        },
        async () => {
          if (!(await tryIpLocate())) {
            notify("Chưa lấy được vị trí từ thiết bị. Bạn có thể nhập địa chỉ để tìm.", "error");
          }
          resolve();
        },
        { enableHighAccuracy: false, timeout: 7000, maximumAge: 300000 },
      );
    });
  }),
);
$("#booking-filter").addEventListener("submit", (event) => {
  event.preventDefault();
  runButton(event.currentTarget.querySelector("button"), () => loadBookings());
});
$("#sales-filter").addEventListener("submit", (event) => {
  event.preventDefault();
  runButton(event.currentTarget.querySelector("button"), () => loadSales());
});
$("#refresh-bookings").addEventListener("click", (event) =>
  runButton(event.currentTarget, () => loadBookings()),
);
$("#refresh-operator").addEventListener("click", (event) =>
  runButton(event.currentTarget, () => loadOperator()),
);
$("#more-stations").addEventListener("click", (event) =>
  runButton(event.currentTarget, () => searchStations(true)),
);
$("#more-bookings").addEventListener("click", (event) =>
  runButton(event.currentTarget, () => loadBookings(true)),
);
$("#more-sales").addEventListener("click", (event) =>
  runButton(event.currentTarget, () => loadSales(true)),
);
$("#close-dialog").addEventListener("click", closeDialog);
$("#detail-dialog").addEventListener("cancel", () => {
  clearTimeout(state.timer);
  state.sessionId = null;
  state.dialogVersion++;
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.sessionId) {
    clearTimeout(state.timer);
    refreshSession();
  }
});
const start = Math.ceil((Date.now() + 60000) / 1800000) * 1800000;
$("#search-form").elements.startAt.value = localTime(start);
$("#search-form").elements.endAt.value = localTime(start + 1800000);
function installCustomSelects() {
  let activeMenu = null;
  let activeTrigger = null;
  function closeMenu() {
    if (activeMenu) {
      activeMenu.remove();
      activeMenu = null;
    }
    if (activeTrigger) {
      activeTrigger.setAttribute("aria-expanded", "false");
      activeTrigger.classList.remove("is-open");
      activeTrigger = null;
    }
  }
  document.addEventListener("pointerdown", (e) => {
    if (
      activeMenu &&
      !activeMenu.contains(e.target) &&
      !activeTrigger?.contains(e.target)
    ) {
      closeMenu();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
  });
  window.addEventListener("resize", closeMenu);
  window.addEventListener("scroll", closeMenu, true);

  function upgradeAll(root = document) {
    for (const select of root.querySelectorAll("select")) {
      if (select.dataset.upgraded) continue;
      select.dataset.upgraded = "1";
      const labelSpan = h("span", { class: "custom-select-value" });
      const trigger = h(
        "button",
        {
          type: "button",
          class: "custom-select-trigger",
          "aria-haspopup": "listbox",
          "aria-expanded": "false",
        },
        labelSpan,
        icon("chevron-down"),
      );
      function syncLabel() {
        const selected = select.options[select.selectedIndex];
        labelSpan.textContent = selected ? selected.textContent : "";
      }
      syncLabel();
      select.classList.add("native-select-hidden");
      select.after(trigger);
      select.addEventListener("change", syncLabel);
      new MutationObserver(syncLabel).observe(select, {
        childList: true,
        subtree: true,
      });
      trigger.addEventListener("click", (e) => {
        e.preventDefault();
        if (activeTrigger === trigger) {
          closeMenu();
          return;
        }
        closeMenu();
        const rect = trigger.getBoundingClientRect();
        const menu = h("div", { class: "custom-select-menu", role: "listbox" });
        for (const opt of select.options) {
          const isSelected = opt.value === select.value;
          const item = h(
            "button",
            {
              type: "button",
              role: "option",
              class: `custom-select-option${isSelected ? " is-selected" : ""}`,
              "aria-selected": String(isSelected),
              onclick: () => {
                select.value = opt.value;
                syncLabel();
                select.dispatchEvent(new Event("change", { bubbles: true }));
                closeMenu();
              },
            },
            h("span", {}, opt.textContent),
            isSelected ? icon("check") : null,
          );
          menu.append(item);
        }
        menu.style.left = `${Math.max(8, rect.left)}px`;
        menu.style.width = `${Math.max(rect.width, 190)}px`;
        const spaceBelow = window.innerHeight - rect.bottom - 12;
        if (spaceBelow < 220 && rect.top > spaceBelow) {
          menu.style.bottom = `${window.innerHeight - rect.top + 6}px`;
        } else {
          menu.style.top = `${rect.bottom + 6}px`;
        }
        document.body.append(menu);
        trigger.setAttribute("aria-expanded", "true");
        trigger.classList.add("is-open");
        activeMenu = menu;
        activeTrigger = trigger;
      });
    }
  }
  upgradeAll(document);
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof Element) {
          if (node.tagName === "SELECT") upgradeAll(node.parentElement || document);
          else if (node.querySelector("select")) upgradeAll(node);
        }
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}
function installPasswordToggles() {
  for (const input of document.querySelectorAll('input[type="password"]')) {
    if (input.dataset.pwToggle) continue;
    input.dataset.pwToggle = "1";
    const wrap = h("div", { class: "password-field" });
    const toggleBtn = h(
      "button",
      {
        type: "button",
        class: "password-toggle",
        "aria-label": "Hiện mật khẩu",
        "aria-pressed": "false",
      },
      icon("eye"),
    );
    toggleBtn.addEventListener("click", () => {
      const showing = input.type === "password";
      input.type = showing ? "text" : "password";
      toggleBtn.setAttribute("aria-pressed", String(showing));
      toggleBtn.setAttribute("aria-label", showing ? "Ẩn mật khẩu" : "Hiện mật khẩu");
      toggleBtn.replaceChildren(icon(showing ? "eye-off" : "eye"));
      input.focus();
    });
    input.before(wrap);
    wrap.append(input, toggleBtn);
  }
}
function installHeroVideoLoop() {
  const vids = [...document.querySelectorAll(".hero-video-stage .hero-vid")];
  if (vids.length < 2) return;
  let active = 0;
  let fading = false;
  const fadeLead = 0.85;
  function swap() {
    if (fading) return;
    fading = true;
    const next = 1 - active;
    vids[next].currentTime = 0;
    vids[next].play().catch(() => {});
    vids[next].classList.add("is-active");
    vids[active].classList.remove("is-active");
    const prev = active;
    active = next;
    setTimeout(() => {
      vids[prev].pause();
      vids[prev].currentTime = 0;
      fading = false;
    }, 850);
  }
  vids.forEach((v, idx) => {
    v.playbackRate = 0.85;
    v.addEventListener("timeupdate", () => {
      if (idx === active && v.duration && v.duration - v.currentTime <= fadeLead) {
        swap();
      }
    });
    v.addEventListener("ended", () => {
      if (idx === active) swap();
    });
  });
  vids[0].play().catch(() => {});
}
function installCustomDatePickers() {
  let activePopover = null;
  let activeTrigger = null;
  const pad2 = (n) => String(n).padStart(2, "0");
  const fmtDisplay = (val) =>
    val && /^\d{4}-\d{2}-\d{2}$/.test(val)
      ? val.split("-").reverse().join("/")
      : "";
  const todayStr = () => {
    const d = new Date(Date.now() + 7 * 3600000);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  };
  function closePopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
    if (activeTrigger) {
      activeTrigger.setAttribute("aria-expanded", "false");
      activeTrigger.classList.remove("is-open");
      activeTrigger = null;
    }
  }
  document.addEventListener("pointerdown", (e) => {
    if (
      activePopover &&
      !activePopover.contains(e.target) &&
      !activeTrigger?.contains(e.target)
    ) {
      closePopover();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePopover();
  });
  window.addEventListener("resize", closePopover);
  window.addEventListener("scroll", closePopover, true);

  function upgradeDates(root = document) {
    for (const input of root.querySelectorAll('input[type="date"]')) {
      if (input.dataset.dateUpgraded) continue;
      input.dataset.dateUpgraded = "1";
      const valSpan = h("span", { class: "custom-date-text" });
      const trigger = h(
        "button",
        {
          type: "button",
          class: "date-trigger custom-date-trigger",
          "aria-haspopup": "dialog",
          "aria-expanded": "false",
        },
        valSpan,
        icon("calendar"),
      );
      function syncText() {
        const text = fmtDisplay(input.value);
        valSpan.textContent = text || "Chọn ngày";
        valSpan.classList.toggle("is-placeholder", !text);
      }
      syncText();
      input.classList.add("native-select-hidden");
      input.after(trigger);
      input.addEventListener("change", syncText);

      trigger.addEventListener("click", (e) => {
        e.preventDefault();
        if (activeTrigger === trigger) {
          closePopover();
          return;
        }
        closePopover();
        const today = todayStr();
        const base =
          input.value && /^\d{4}-\d{2}-\d{2}$/.test(input.value)
            ? input.value
            : today;
        let [viewYear, viewMonth] = base.split("-").map(Number);
        const pop = h("div", { class: "custom-date-popover", role: "dialog" });

        function renderMonth() {
          const firstDow = (new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay() + 6) % 7;
          const daysInMonth = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
          const prevMonthDays = new Date(Date.UTC(viewYear, viewMonth - 1, 0)).getUTCDate();
          const grid = h("div", { class: "cdp-grid" });
          for (const wd of ["T2", "T3", "T4", "T5", "T6", "T7", "CN"]) {
            grid.append(h("span", { class: "cdp-wd" }, wd));
          }
          const cells = [];
          for (let i = firstDow - 1; i >= 0; i--) {
            const d = prevMonthDays - i;
            const m = viewMonth === 1 ? 12 : viewMonth - 1;
            const y = viewMonth === 1 ? viewYear - 1 : viewYear;
            cells.push({ y, m, d, outside: true });
          }
          for (let d = 1; d <= daysInMonth; d++) {
            cells.push({ y: viewYear, m: viewMonth, d, outside: false });
          }
          while (cells.length % 7 !== 0) {
            const idx = cells.length - (firstDow + daysInMonth) + 1;
            const m = viewMonth === 12 ? 1 : viewMonth + 1;
            const y = viewMonth === 12 ? viewYear + 1 : viewYear;
            cells.push({ y, m, d: idx, outside: true });
          }
          for (const cell of cells) {
            const iso = `${cell.y}-${pad2(cell.m)}-${pad2(cell.d)}`;
            const isSelected = input.value === iso;
            const isToday = today === iso;
            grid.append(
              h(
                "button",
                {
                  type: "button",
                  class: `cdp-day${cell.outside ? " is-out" : ""}${isToday ? " is-today" : ""}${isSelected ? " is-selected" : ""}`,
                  onclick: () => {
                    input.value = iso;
                    syncText();
                    input.dispatchEvent(new Event("change", { bubbles: true }));
                    closePopover();
                  },
                },
                String(cell.d),
              ),
            );
          }
          pop.replaceChildren(
            h(
              "div",
              { class: "cdp-head" },
              h(
                "button",
                {
                  type: "button",
                  class: "cdp-nav",
                  "aria-label": "Tháng trước",
                  onclick: () => {
                    viewMonth -= 1;
                    if (viewMonth < 1) {
                      viewMonth = 12;
                      viewYear -= 1;
                    }
                    renderMonth();
                  },
                },
                "‹",
              ),
              h("strong", { class: "cdp-title" }, `Tháng ${viewMonth}, ${viewYear}`),
              h(
                "button",
                {
                  type: "button",
                  class: "cdp-nav",
                  "aria-label": "Tháng sau",
                  onclick: () => {
                    viewMonth += 1;
                    if (viewMonth > 12) {
                      viewMonth = 1;
                      viewYear += 1;
                    }
                    renderMonth();
                  },
                },
                "›",
              ),
            ),
            grid,
            h(
              "div",
              { class: "cdp-foot" },
              h(
                "button",
                {
                  type: "button",
                  class: "cdp-foot-btn",
                  onclick: () => {
                    input.value = "";
                    syncText();
                    input.dispatchEvent(new Event("change", { bubbles: true }));
                    closePopover();
                  },
                },
                "Xóa",
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "cdp-foot-btn is-accent",
                  onclick: () => {
                    input.value = today;
                    syncText();
                    input.dispatchEvent(new Event("change", { bubbles: true }));
                    closePopover();
                  },
                },
                "Hôm nay",
              ),
            ),
          );
        }
        renderMonth();
        const rect = trigger.getBoundingClientRect();
        pop.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 310))}px`;
        const spaceBelow = window.innerHeight - rect.bottom - 12;
        if (spaceBelow < 330 && rect.top > spaceBelow) {
          pop.style.bottom = `${window.innerHeight - rect.top + 6}px`;
        } else {
          pop.style.top = `${rect.bottom + 6}px`;
        }
        document.body.append(pop);
        trigger.setAttribute("aria-expanded", "true");
        trigger.classList.add("is-open");
        activePopover = pop;
        activeTrigger = trigger;
      });
    }
  }
  upgradeDates(document);
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node instanceof Element) {
          if (node.matches?.('input[type="date"]')) upgradeDates(node.parentElement || document);
          else if (node.querySelector?.('input[type="date"]')) upgradeDates(node);
        }
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}
const mainSearchPicker = installBookingPicker($("#search-form"), { h, icon, localTime, toIso });
installCustomSelects();
installCustomDatePickers();
installPasswordToggles();
installHeroVideoLoop();
installLocationSearch();
(async () => {
  try {
    await signInView(await api("/auth/me"));
  } catch (error) {
    if (error.status !== 401)
      $("#login-error").textContent = errorMessage(error);
  }
})();
