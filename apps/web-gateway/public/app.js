"use strict";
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
      h("span", { class: "empty-symbol" }, icon(iconName)),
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
  el.textContent = message;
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
  closeDialog();
  $("#app-view").hidden = true;
  $("#login-view").hidden = false;
  $("#account").hidden = true;
  $("#login-form").elements.password.value = "";
  $("#login-form").elements.identifier.focus();
}
async function signInView(user) {
  state.user = user;
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  $("#account").hidden = false;
  const manager = user.role === "MANAGER",
    admin = user.role === "ADMIN";
  $("#account-name").textContent =
    `${admin ? "Quản trị viên" : manager ? "Quản lý" : "Khách hàng"} · ${user.accountId}`;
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
async function switchTab(name) {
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
function openDialog(title) {
  clearTimeout(state.timer);
  state.sessionId = null;
  state.dialogVersion++;
  $("#dialog-title").textContent = title;
  loading($("#dialog-content"));
  if (!$("#detail-dialog").open) $("#detail-dialog").showModal();
  return state.dialogVersion;
}
function closeDialog() {
  clearTimeout(state.timer);
  state.sessionId = null;
  state.dialogVersion++;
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
                h("span", { class: "station-symbol" }, icon("station")),
                h("h3", {}, station.name),
              ),
              h("span", { class: "distance" }, `${station.distanceKm} km`),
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
              "Chọn cổng",
              () => viewStation(station.stationId),
              "primary small",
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
async function viewStation(id) {
  const version = openDialog("Chọn cổng sạc");
  try {
    const times = state.search?.times || searchTimes();
    const station = await api(
      `/stations/${encodeURIComponent(id)}?${new URLSearchParams(times)}`,
    );
    if (version !== state.dialogVersion) return;
    $("#dialog-title").textContent = station.name;
    const content = $("#dialog-content");
    content.replaceChildren(
      h("p", { class: "detail-intro" }, station.address),
      details([
        ["Giá hiện tại", `${money(station.priceVndPerKwh)} / kWh`],
        ["Khung giờ đặt", `${time(times.startAt)} → ${time(times.endAt)}`],
        ["Giờ mở cửa", station.openingHours],
      ]),
      inlineNotice(
        "Giá được chốt khi bạn xác nhận bắt đầu sạc. Một cổng còn lịch trống có thể vẫn cần chờ thiết bị bàn giao trước khi bắt đầu.",
      ),
    );
    for (const port of station.ports || []) {
      const available = (port.bookableIntervals || []).some(
        (i) =>
          Date.parse(i.startAt) <= Date.parse(times.startAt) &&
          Date.parse(i.endAt) >= Date.parse(times.endAt),
      );
      content.append(
        h(
          "div",
          { class: "port-card" },
          h(
            "div",
            { class: "card-top" },
            h("h3", {}, port.label || port.portId),
            badge(port.disconnected ? "OFFLINE" : port.serviceStatus),
          ),
          h(
            "p",
            {},
            `${port.connectorType} · ${energy(port.ratedPowerW).replace("kWh", "kW")} · ${port.readyToStart ? "Thiết bị sẵn sàng" : "Chưa sẵn sàng bắt đầu"}`,
          ),
          h(
            "p",
            {},
            available
              ? "Có lịch trống trong khung giờ đã chọn."
              : "Không có khung giờ đặt phù hợp.",
          ),
          button(
            "Đặt cổng này",
            async () => {
              const receipt = await api("/bookings", {
                method: "POST",
                body: { portId: port.portId, ...times },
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
            "primary",
            { disabled: !available },
          ),
        ),
      );
    }
    if (!station.ports?.length)
      content.append(inlineNotice("Trạm chưa có cổng phù hợp."));
  } catch (error) {
    if (version === state.dialogVersion) showError(error, $("#dialog-content"));
  }
}
function bookingCard(booking, operator = false) {
  return h(
    "article",
    { class: "booking-card" },
    h(
      "span",
      { class: "booking-symbol" },
      icon(operator ? "receipt" : "calendar"),
    ),
    h(
      "div",
      { class: "booking-main" },
      h("span", { class: "code" }, booking.bookingCode || booking.bookingId),
      h("h3", {}, booking.stationLabel || booking.stationId || "Trạm sạc"),
      h(
        "p",
        { class: "booking-meta" },
        booking.portLabel || booking.portId || "Cổng sạc",
      ),
      h(
        "p",
        { class: "booking-meta" },
        `${time(booking.startAt)} → ${time(booking.endAt)}`,
      ),
      booking.cancellationReason
        ? h(
            "p",
            { class: "booking-meta" },
            `Lý do: ${reasonText(booking.cancellationReason)}`,
          )
        : null,
    ),
    badge(booking.status),
    h(
      "div",
      { class: "actions" },
      button(
        operator ? "Xem giao dịch" : "Xem chi tiết",
        () =>
          operator
            ? viewSale(booking.bookingId)
            : viewBooking(booking.bookingId),
        "secondary small",
      ),
      !operator && booking.sessionId
        ? button(
            "Theo dõi sạc",
            () => viewSession(booking.sessionId),
            "primary small",
          )
        : null,
    ),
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
              h("span", { class: "station-symbol" }, icon("station")),
              h("h3", {}, station.name),
            ),
            h(
              "p",
              { class: "tariff-meta" },
              `Hiệu lực: ${time(station.effectiveAt)}`,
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
            button(
              "Cập nhật đơn giá",
              () => editTariff(station),
              "primary small",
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
function editTariff(station) {
  openDialog("Cập nhật đơn giá");
  const form = h("form", { class: "tariff-form" });
  const errorBox = h("div");
  const price = h("input", {
    name: "price",
    type: "text",
    inputmode: "numeric",
    pattern: "(0|[1-9][0-9]*)",
    required: "",
    value: station.priceVndPerKwh,
    maxlength: "13",
  });
  const effective = h("input", { name: "effective", type: "datetime-local" });
  form.append(
    h("h3", {}, station.name),
    h(
      "p",
      { class: "detail-intro" },
      `Giá hiện hành: ${money(station.priceVndPerKwh)} / kWh`,
    ),
    h("label", {}, "Đơn giá mới (VND/kWh)", price),
    h(
      "label",
      {},
      "Thời điểm hiệu lực (không bắt buộc, giờ Việt Nam)",
      effective,
    ),
    h(
      "p",
      { class: "hint" },
      "Để trống để áp dụng ngay. Giá mới chỉ áp dụng khi tiếp nhận bắt đầu phiên; các phiên đã bắt đầu giữ nguyên giá.",
    ),
    errorBox,
    h("button", { type: "submit", class: "button primary" }, "Lưu đơn giá"),
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await runButton(form.querySelector("button"), async () => {
      try {
        await api(
          `/operator/stations/${encodeURIComponent(station.stationId)}/tariffs`,
          {
            method: "POST",
            body: {
              priceVndPerKwh: price.value,
              expectedRevision: station.tariffRevision,
              ...(effective.value
                ? { effectiveAt: toIso(effective.value) }
                : {}),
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
$("#register-toggle").addEventListener("click", () => {
  const form = $("#register-form");
  form.hidden = !form.hidden;
  if (!form.hidden) form.elements.identifier.focus();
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
      form.hidden = true;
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
      const user = await api("/auth/login", {
        method: "POST",
        body: {
          identifier: form.elements.identifier.value,
          password: form.elements.password.value,
        },
      });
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
$("#logout").addEventListener("click", (event) =>
  runButton(event.currentTarget, async () => {
    await api("/auth/logout", { method: "POST" });
    signOutView();
  }),
);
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
$("#locate").addEventListener("click", (event) =>
  runButton(
    event.currentTarget,
    () =>
      new Promise((resolve) => {
        if (!navigator.geolocation) {
          notify(
            "Trình duyệt chưa hỗ trợ định vị. Bạn có thể nhập tọa độ.",
            "error",
          );
          return resolve();
        }
        navigator.geolocation.getCurrentPosition(
          (position) => {
            $("#search-form").elements.lat.value = position.coords.latitude;
            $("#search-form").elements.lng.value = position.coords.longitude;
            resolve();
          },
          () => {
            notify(
              "Chưa lấy được vị trí. Hãy cho phép định vị hoặc nhập tọa độ của bạn.",
              "error",
            );
            resolve();
          },
          { timeout: 10000 },
        );
      }),
  ),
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
(async () => {
  try {
    await signInView(await api("/auth/me"));
  } catch (error) {
    if (error.status !== 401)
      $("#login-error").textContent = errorMessage(error);
  }
})();
