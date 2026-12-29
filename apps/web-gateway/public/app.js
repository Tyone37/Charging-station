import {
  requestDevicePosition,
  reviewPosition,
  formatAccuracy,
} from "./location.js";
"use strict";
import { installBookingPicker } from "./booking-picker.js";
import { createApiClient, withBusyButton } from "./client.js?v=wallet3";
import {walletUI,walletAdmin} from "./wallet.js?v=11";
import { sessionControls } from "./session-controls.js";
import { ui as managementUI } from "./p2/common.js";
import { accounts } from "./p2/accounts.js";
import { rfidCards } from "./p2/rfid.js?v=8";
import { updateReadout } from "./live-readout.js";
import { myCard,cardFace,leaveCardPage } from "./my-card.js?v=8";
import { stations as configureStations } from "./p2/stations.js?v=map11";
import { stationStatusMap } from "./p2/station-map.js?v=12";
import { maintenance } from "./p2/maintenance.js?v=5";
import { collections } from "./p2/collections.js";
import { audit } from "./p2/audit.js";
import { reconcileAttempt } from "./p2/reconciliation.js";
import { analytics } from "./p2/analytics.js?v=18";
import { ratings, ratingForm, ratingSummary } from "./p2/ratings.js?v=4";
import { renderStationsMap, focusStationOnMap, stationPhotoUrl, directionsUrl, formatDistance, showNearestRoute, clearDrivingRoute } from "./map-view.js?v=status7";
import { renderPagination } from "./pagination.js";
const $ = (selector) => document.querySelector(selector);
const state = {
  user: null,
  tab: "explore",
  stationCursor: null,
  bookingCursor: null,
  bookingPage: 1,
  bookingExpanded: false,
  salesCursor: null,
  salesExpanded: false,
  search: null,
  sessionId: null,
  timer: null,
  dialogVersion: 0,
  maintenanceInitialSection: null,
};
function setTabBadge(tabName, count) {
  const n = Math.max(0, Number(count) || 0);
  document.querySelectorAll(`[data-tab="${tabName}"]`).forEach((btn) => {
    let badgeEl = btn.querySelector(".tab-badge");
    if (!badgeEl) {
      badgeEl = h("span", { class: "tab-badge", hidden: "" }, "0");
      btn.append(badgeEl);
    }
    badgeEl.textContent = n > 99 ? "99+" : String(n);
    badgeEl.hidden = n <= 0;
  });
}
async function refreshNavBadges() {
  const user = state.user;
  if (!user) return;
  try {
    if (user.role === "MANAGER") {
      const [mData, iData, rData] = await Promise.all([
        api("/operator/maintenance").catch(() => ({ items: [] })),
        api("/operator/incidents").catch(() => ({ items: [] })),
        api("/operator/reports").catch(() => ({ items: [] })),
      ]);
      if (state.user !== user) return;
      const openMaint = (mData.items || []).filter((j) => j.state !== "RESTORED").length;
      const openInc = (iData.items || []).filter((i) => i.status !== "RESOLVED").length;
      const openRep = (rData.items || []).filter((r) => r.status !== "RESOLVED").length;
      setTabBadge("maintenance", openMaint + openInc + openRep);
    } else if (user.role === "ADMIN") {
      const requests=await api("/admin/rfid/requests");
      if(state.user===user)setTabBadge("rfid",requests.items.length);
    } else if (user.role === "CUSTOMER") {
      const card=await api("/my-card").catch(()=>null);
      if(card && state.user===user)setTabBadge("mycard",card.status==="PENDING_ACTIVATION"?1:0);
      const bData = await api("/bookings").catch(() => ({ items: [] }));
      if (state.user !== user) return;
      const activeBookings = (bData.items || []).filter((b) =>
        ["CONFIRMED", "IN_USE"].includes(b.status),
      ).length;
      setTabBadge("bookings", activeBookings);
      const wallet=await api("/wallet").catch(()=>null);
      if(wallet && state.user===user)setTabBadge("wallet",wallet.debts.length);
    }
  } catch {}
}
const managementScreens = {
  wallets:["Quản lý ví","Đối soát số dư, công nợ và giao dịch.",walletAdmin],
  ratings:["Đánh giá","Chất lượng dịch vụ và góp ý sau mỗi lần thanh toán.",ratings],
  stationMap: [
    "Bản đồ trạm",
    "Theo dõi vị trí và trạng thái trụ sạc toàn hệ thống, cảnh báo sự cố cháy hoặc ngắn mạch.",
    stationStatusMap,
  ],
  configuration: [
    "Cấu hình trạm",
    "Khai báo trạm, trụ, cổng và giờ phục vụ.",
    configureStations,
  ],
  maintenance: [
    "Bảo trì & Sự cố",
    "Quản lý bảo trì, vô hiệu hóa thiết bị và xử lý sự cố vận hành.",
    maintenance,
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
  rfid: [
    "Thẻ RFID",
    "Quản lý trạng thái, vô hiệu hóa, đổi thẻ và cấp thẻ mới trực tiếp tại trụ ESP32-S3.",
    rfidCards,
  ],
  audit: [
    "Nhật ký quản trị",
    "Tra cứu thay đổi từ các dịch vụ trong hệ thống.",
    audit,
  ],
  analytics: [
    "Thống kê tải trạm",
    "Theo dõi mức sử dụng cổng sạc và số lượt đang chờ tại từng trạm.",
    analytics,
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
  CUSTOMER_SLOT_CONFLICT:
    "Bạn đã có lượt đặt trong khung giờ này. Vui lòng chọn khung giờ khác.",
  SLOT_CONFLICT:
    "Khung giờ này vừa có người đặt. Hãy chọn cổng hoặc khung giờ khác.",
  ACTIVE_SESSION:
    "Bạn còn một phiên sạc chưa kết thúc. Hãy theo dõi phiên đó trước khi đặt tiếp.",
  PRICE_CHANGED: "Giá sạc vừa thay đổi. Vui lòng xem và xác nhận lại giá mới.",
  CODE_EXISTS: "Mã đã được sử dụng. Hãy chọn mã khác. Nếu đang thêm cổng, kiểm tra cả mã thiết bị trong nguồn đã chọn.",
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
  RFID_DISABLED:
    "Thẻ chưa hoạt động. Mở Thẻ của tôi để kiểm tra trạng thái hoặc kích hoạt.",
  PORT_BUSY:
    "Cổng đang có phiên sạc, không thể ghép thẻ lúc này.",
  READER_ALARM:
    "Cảm biến an toàn đang kích hoạt, chưa thể ghép thẻ.",
  READER_NOT_FOUND:
    "Không tìm thấy đầu đọc RFID ESP32-S3.",
  CARD_NOT_FOUND:
    "Tài khoản này chưa có thẻ RFID.",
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
    if (child !== null && child !== undefined && child !== false)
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
  use.setAttribute("href", `./assets/icons.svg?v=rfid1#${name}`);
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
const clockTime = (value) => {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  const nowDay = localTime(Date.now()).slice(0, 10);
  const valDay = localTime(Date.parse(value)).slice(0, 10);
  if (nowDay === valDay) {
    return new Intl.DateTimeFormat("vi-VN", {
      timeZone: "Asia/Ho_Chi_Minh",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(value));
  }
  return time(value);
};
const localTime = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 16);
const toIso = (value) => new Date(`${value}:00+07:00`).toISOString();
const label = (status) => names[status] || status || "Chưa có dữ liệu";
const statusToneOf = (status) => {
  if (["CHARGING", "IN_USE"].includes(status)) return "charging";
  if (status === "COMPLETED") return "completed";
  if (
    ["PAID", "SUCCEEDED", "CONFIRMED", "NO_PAYMENT_REQUIRED", "AVAILABLE", "READY", "ONLINE"].includes(
      status,
    )
  )
    return "good";
  if (
    ["CANCELLED", "EXPIRED", "FAILED", "START_FAILED", "INTERRUPTED", "OFFLINE", "OUT_OF_SERVICE"].includes(
      status,
    )
  )
    return "bad";
  return "pending";
};
const badge = (status) =>
  h(
    "span",
    {
      class: `badge ${statusToneOf(status)}`,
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
let successDialog;
function showSuccess(title, message, invoiceId) {
  successDialog?.close();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const dialog = h("dialog", {class:"result-popup","aria-labelledby":"result-title","aria-describedby":"result-message"},
    h("img",{src:still?"assets/success-check.png":"assets/success-check.gif",width:104,height:104,alt:""}),
    h("h2",{id:"result-title"},title),
    h("p",{id:"result-message"},message),
    h("button",{type:"button",class:"button secondary",onclick:dismiss},"Đóng"));
  let timer, closing = false;
  function dismiss() {
    if (closing || !dialog.open) return;
    closing = true;
    clearTimeout(timer);
    if (still) return dialog.close();
    dialog.classList.add("result-leaving");
    dialog.animate([{opacity:1,transform:"none"},{opacity:0,transform:"translateY(10px) scale(.97)"}],
      {duration:180,easing:"ease-in",fill:"forwards"}).finished.then(()=>dialog.close(),()=>dialog.close());
  }
  function countdown() {
    if (!dialog.open || closing) return;
    dialog.classList.add("result-complete");
    const duration = 5000;
    const seconds = h("span",{role:"timer"});
    const fill = h("span");
    dialog.lastElementChild.before(h("div",{class:"result-countdown"},seconds,
      h("div",{class:"result-track","aria-hidden":"true"},fill)));
    if (!still) fill.animate([{transform:"scaleX(1)"},{transform:"scaleX(0)"}],
      {duration,fill:"forwards"});
    const deadline = performance.now()+duration;
    function tick() {
      const left = deadline-performance.now();
      if (left <= 0) return dismiss();
      seconds.textContent = `Tự đóng sau ${Math.ceil(left/1000)} giây`;
      timer = setTimeout(tick, left % 1000 || 1000);
    }
    tick();
  }
  dialog.addEventListener("cancel",event=>{event.preventDefault();dismiss();});
  successDialog = dialog;
  if (invoiceId) {
    dialog.classList.add("rating-popup");
    dialog.lastElementChild.replaceWith(ratingForm({h, api, dialog, invoiceId, errorMessage, dismiss, countdown,
      onSaved(score, ratedId) {
        for (const b of state.bookingItems || []) {
          if (b.rating?.invoiceId === ratedId) b.rating.score = score;
        }
        for (const el of document.querySelectorAll("[data-rate-invoice]")) {
          if (el.dataset.rateInvoice === ratedId) el.replaceWith(ratingSummary(h,score,!!el.closest(".booking-card-right")));
        }
        if (state.tab === "bookings") void loadBookings(false,true);
      },
    }));
  }
  document.body.append(dialog);
  dialog.showModal();
  if (!invoiceId) countdown();
  dialog.addEventListener("close",()=>{
    clearTimeout(timer);
    dialog.remove();
    if (successDialog === dialog) successDialog = null;
  },{once:true});
}

async function checkStripeResult(params, user) {
  const id = params.get("attempt");
  const wallet = params.has("wallet");
  const invoice = params.get("invoice");
  if (params.get("stripe") !== "return" || !id || (!wallet && !invoice)) return;
  const path = wallet ? "/wallet" : "/invoices/"+encodeURIComponent(invoice)+"/payment-attempts";
  for (let i=0; i<16 && state.user===user; i++) {
    const data = await api(path).catch(()=>null);
    if (state.user !== user) return;
    const item = wallet ? data?.items?.find(x=>x.id===id && x.amount>0)
      : data?.paymentAttempts?.find(x=>x.attemptId===id);
    if (item?.status === "SUCCEEDED") {
      if (wallet && state.tab==="wallet") void loadWallet();
      showSuccess(wallet?"Nạp tiền thành công":"Thanh toán thành công",
        wallet ? "Đã cộng "+money(item.amount)+" vào ví của bạn." : "Phiếu sạc đã được thanh toán qua Stripe.", wallet ? null : invoice);
      return;
    }
    if (item?.status === "FAILED") return;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  if (state.user===user) notify("Chưa xác minh được giao dịch. Vui lòng kiểm tra lại lịch sử trước khi thanh toán tiếp.");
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
    if(error.code==="PAYMENT_REQUIRED" && !target.closest("#confirm-dialog"))
      target.append(button("Xem hóa đơn",async()=>{closeDialog();await switchTab("wallet")}));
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
let allowedTabs = new Set();
function signOutView() {
  const wasSignedIn = Boolean(state.user) || !$("#app-view").hidden;
  successDialog?.close();
  walletReturnTo=null;
  document.querySelectorAll(".fund-dialog").forEach(d=>d.close());
  clearTimeout(walletTimer);
  $("#wallet-panel").replaceChildren();
  $("#mycard-panel").replaceChildren();
  document.querySelector(".rfid-scenery")?.remove();
  for (const key of Object.keys(managementScreens)) {
    $(`#${key}-body`)?.replaceChildren();
  }
  allowedTabs.clear();
  state.user = null;
  clearDrivingRoute();
  stationRequest++;
  stopNotifications();
  notifItemsCache = [];
  notifVisibleCount = 5;
  $("#notif-list").replaceChildren();
  $("#notif-badge").hidden = true;
  document.querySelectorAll(".tab-badge").forEach((el) => {
    el.hidden = true;
  });
  $("#notif-toggle").setAttribute("aria-expanded", "false");
  sessionStorage.removeItem("tramsac_login_name");
  closeDialog();
  $("#app-view").hidden = true;
  $("#login-view").hidden = false;
  $("#account").hidden = true;
  $("#notif-wrap").hidden = true;
  $("#notif-drawer").hidden = true;
  $(".tabs").hidden = true;
  if (wasSignedIn) {
    $("#login-form").elements.password.value = "";
    setAuthMode(false);
    $("#login-form").elements.identifier.focus();
  }
}
async function signInView(user) {
  state.user = user;
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  $("#account").hidden = false;
  $("#notif-wrap").hidden = false;
  $(".tabs").hidden = false;
  startNotifications();
  const manager = user.role === "MANAGER",
    admin = user.role === "ADMIN";
  const roleLabel = admin ? "Quản trị viên" : manager ? "Quản lý" : "Khách hàng";
  $("#account-name").replaceChildren(
    h("span", { class: "account-role" }, roleLabel),
  );
  allowedTabs = new Set(
    admin
      ? ["accounts", "stationMap", "wallets", "rfid", "analytics", "ratings", ...(user.flags?.auditRead ? ["audit"] : [])]
      : manager
        ? [
            "operator",
            "sales",
            "stationMap",
            "analytics",
            "ratings",
            "configuration",
            "maintenance",
            "collections",
          ]
        : ["explore", "bookings", "wallet", "mycard"],
  );
  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.hidden = !allowedTabs.has(el.dataset.tab);
  });
  if (manager) {
    await switchTab("operator");
  } else if (!admin && new URLSearchParams(location.search).has("stripe")) {
    // Never use redirect parameters as payment evidence.
    const params = new URLSearchParams(location.search);
    const walletReturn = params.has("wallet");
    history.replaceState(null,"",location.pathname);
    void checkStripeResult(params,user);
    if (walletReturn) {
      await switchTab("wallet");
      void refreshNavBadges();
      return;
    }
    await switchTab("bookings");
    if (params.get("stripe") !== "return" || !params.has("attempt"))
      notify("Mở phiếu trong lượt đặt để xem kết quả hoặc tiếp tục thanh toán thử.");
  } else await switchTab(admin ? "accounts" : "explore");
  void refreshNavBadges();
}
const destinations = {
  wallet: "Ví", mycard:"Thẻ", wallets:"Quản lý ví",
  explore: "Tìm trạm", bookings: "Lượt đặt", operator: "Giá", sales: "Tra cứu",
  configuration: "Trạm", maintenance: "Bảo trì & Sự cố",
  collections: "Tổng thu", accounts: "Tài khoản", rfid: "Thẻ RFID", audit: "Nhật ký",
  analytics: "Thống kê", ratings: "Đánh giá", stationMap: "Bản đồ",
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

let walletTimer, walletVersion = 0, walletReturnTo=null;
const funds=walletUI({h,button,api,time,money,notify,showError,loadWallet,viewSession,showSuccess});
async function loadWallet() {
  const panel = $("#wallet-panel"), user = state.user, version = ++walletVersion;
  clearTimeout(walletTimer);
  if (!panel.children.length) loading(panel, "Đang tải ví…");
  const active = () => user === state.user && version === walletVersion && state.tab === "wallet";
  let data;
  try {
    data = await api("/wallet");
  } catch {
    if (active()) panel.replaceChildren(inlineNotice("Chưa tải được ví.",true),
      button("Thử lại", () => loadWallet()));
    return;
  }
  if (!active()) return;
  setTabBadge("wallet",data.debts.length);
  const pending = data.items.filter(item => ["PENDING","PROCESSING"].includes(item.status));
  if(walletReturnTo?.id) {
    const entry=data.items.find(x=>x.id===walletReturnTo.id);
    if(entry?.status==="SUCCEEDED") {
      const {session,batch}=walletReturnTo;
      walletReturnTo=null;
      if(batch) {
        funds.payAll(data);
      } else {
        funds.render(panel,data,deposit);
        await viewSession(session);
        return;
      }
    }
    if(entry?.status==="FAILED")walletReturnTo=null;
  }
  async function deposit(amount,options={}) {
    const ok = await confirmAction({title:"Nạp " + money(amount) + " vào ví?",
      message:(options.batch?"Còn thiếu "+money(options.missing)+". Sau khi nạp, bạn cần xác nhận bằng PIN để thanh toán. Tiền dư được giữ trong ví. ":"")+
        "Stripe Test sẽ mở trong tab mới. Chỉ sử dụng thẻ thử nghiệm.",
      confirmLabel:"Tiếp tục",cancelLabel:"Hủy"});
    if (!ok || state.user !== user || state.tab !== "wallet") return;
    // Open during the confirmation click, before awaiting the Stripe URL.
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      notify("Trình duyệt đã chặn tab mới. Hãy cho phép cửa sổ bật lên rồi thử lại.", "error");
      return;
    }
    tab.opener = null;
    tab.document.title = "TrạmSạc · Nạp tiền";
    tab.document.body.textContent = "Đang mở Stripe Test…";
    let redirected = false;
    try {
      const {id} = await api("/wallet/topups",{method:"POST",body:{amount}});
      if(state.user===user) {
        if(options.batch)walletReturnTo={batch:true,id};
        else if(walletReturnTo && !walletReturnTo.id)walletReturnTo.id=id;
      }
      for (let i = 0; i < 12 && !tab.closed && state.user === user; i++) {
        const wallet = await api("/wallet");
        const item = wallet.items.find(entry => entry.id === id);
        if (state.user !== user || tab.closed || item?.status !== "PENDING") return;
        if (item.url?.startsWith("https://checkout.stripe.com/")) {
          tab.location.replace(item.url);
          redirected = true;
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (!tab.closed && state.user === user)
        notify("Stripe chưa sẵn sàng. Chọn “Tiếp tục nạp” trong lịch sử khi có liên kết.");
    } finally {
      if (!redirected && !tab.closed) tab.close();
      if (state.user === user && state.tab === "wallet") void loadWallet();
    }
  }
  const quick=walletReturnTo?.prefill;
  if(walletReturnTo && data.state==="ACTIVE") walletReturnTo.prefill=0;
  funds.render(panel,data,deposit,quick);
  if ((pending.length && data.ready) || data.state==="LOCKED")
    walletTimer = setTimeout(() => {
      if (active()) void loadWallet();
    }, 8000);
}

async function switchTab(name) {
  if (!allowedTabs.has(name)) return;
  const previousTab = state.tab;
  document.querySelector(".card-flight")?.remove();
  const leavingCard=previousTab==="mycard" && name!=="mycard";
  if(leavingCard) leaveCardPage($("#mycard-panel"),$('.tabs [data-tab="mycard"] .nav-art'));
  if (previousTab && previousTab !== name && managementScreens[previousTab]) {
    $(`#${previousTab}-body`)?.replaceChildren();
  }
  if (state.tab !== name) window.scrollTo({ top: 0, behavior: "instant" });
  if(state.tab==="explore" && name!=="explore"){
    stationRequest++;
    clearDrivingRoute();
  }
  state.tab = name;
  if(name==="wallet")document.querySelectorAll(".notif-toast[data-wallet-debt]").forEach(el=>el.remove());
  $("#notice").hidden = true;
  document.querySelectorAll("[data-tab]").forEach((el) => {
    el.classList.toggle("active", el.dataset.tab === name);
    el.setAttribute("aria-current", el.dataset.tab === name ? "page" : "false");
  });
  document.querySelectorAll(".panel").forEach((el) => {
    el.hidden = el.id !== `${name}-panel`;
  });
  if(leavingCard && !matchMedia("(prefers-reduced-motion: reduce)").matches){
    document.getElementById(name+"-panel")?.animate([
      {opacity:0,transform:"translateY(28px) scale(.97)",transformOrigin:"top center"},
      {opacity:1,transform:"none",transformOrigin:"top center"}
    ],{duration:480,easing:"cubic-bezier(.2,.8,.24,1)"});
  }
  if (name === "explore") await searchStations();
  else if (name === "bookings") await loadBookings();
  else if (name === "wallet") await loadWallet();
  else if (name === "mycard") {
    const target=h("div",{},"Đang tải thẻ…");
    $("#mycard-panel").replaceChildren(target);
    await myCard({...managementContext(target), icon, confirmAction, showSuccess});
  }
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
    badge,
    energy,
    money,
    time,
    withBusyButton,
    setTabBadge,
    consumeInitialSection: () => {
      const next = state.maintenanceInitialSection;
      state.maintenanceInitialSection = null;
      return next;
    },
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
            : name === "stationMap"
              ? "pin"
              : name === "rfid"
                ? "plug"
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
  $("#dialog-content").replaceChildren();
  if (state.user) {
    if (state.tab === "bookings") void loadBookings(false, true);
    else if (state.tab === "sales") void loadSales(false, true);
  }
}

function confirmAction({
  title = "Xác nhận thao tác",
  message = "",
  entries = [],
  confirmLabel = "Xác nhận",
  cancelLabel = "Quay lại",
  tone = "primary",
  onConfirm,
} = {}) {
  const dlg = $("#confirm-dialog");
  if (!dlg || dlg.open) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    let pending = false;
    const finish = (value) => {
      if (settled || pending) return;
      settled = true;
      dlg.removeEventListener("cancel", onCancel);
      dlg.removeEventListener("click", onBackdrop);
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancelBtn);
      if (dlg.open) dlg.close();
      resolve(value);
    };
    const onOk = async () => {
      if (pending || settled) return;
      if (!onConfirm) return finish(true);
      pending = true;
      okBtn.disabled = cancelBtn.disabled = true;
      okBtn.textContent = "Đang gửi…";
      errorBox.replaceChildren();
      let result;
      try {
        result = await onConfirm();
      } catch (error) {
        showError(error, errorBox);
        if(error.code==="PAYMENT_REQUIRED")errorBox.append(button("Xem hóa đơn",async()=>{
          finish(false);
          closeDialog();
          await switchTab("wallet");
        }));
        errorBox.scrollIntoView({ block: "nearest" });
        return;
      } finally {
        pending = false;
        okBtn.disabled = cancelBtn.disabled = false;
        okBtn.textContent = confirmLabel;
      }
      finish(result);
    };
    const onCancelBtn = () => finish(false);
    const onCancel = (e) => {
      e.preventDefault();
      finish(false);
    };
    const onBackdrop = (e) => {
      if (e.target === dlg) finish(false);
    };

    const iconWrap = $("#confirm-icon");
    const titleEl = $("#confirm-title");
    const msgEl = $("#confirm-message");
    const detailsWrap = $("#confirm-details");
    const errorBox = h("div");
    const cancelBtn = $("#confirm-cancel");
    const okBtn = $("#confirm-ok");

    iconWrap.className = `confirm-dialog-icon is-${tone === "danger" ? "danger" : "primary"}`;
    iconWrap.replaceChildren(icon(tone === "danger" ? "warning" : "check"));
    titleEl.textContent = title;
    msgEl.textContent = message;
    msgEl.hidden = !message;
    detailsWrap.replaceChildren(
      ...(entries.length ? [details(entries)] : []),
      errorBox,
    );
    cancelBtn.textContent = cancelLabel;
    okBtn.textContent = confirmLabel;
    okBtn.className = `button ${tone === "danger" ? "danger" : "primary"}`;

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancelBtn);
    dlg.addEventListener("cancel", onCancel);
    dlg.addEventListener("click", onBackdrop);
    if (!dlg.open) dlg.showModal();
  });
}

function openReportIncidentDialog(session) {
  const dlg = h("dialog", { class: "action-confirm-dialog", "aria-label": "Báo sự cố khi sạc" });
  const catSelect = h(
    "select",
    { name: "category" },
    h("option", { value: "CONNECTOR_FAULT" }, "Đầu sạc lỏng / hỏng"),
    h("option", { value: "POWER_ISSUE" }, "Mất điện / sạc chập chờn"),
    h("option", { value: "OVERHEAT_SPARK" }, "Nóng bất thường / mùi khét / tia lửa"),
    h("option", { value: "DISPLAY_RFID" }, "Lỗi màn hình LCD / thẻ RFID"),
    h("option", { value: "OTHER" }, "Sự cố khác"),
  );
  const descInput = h("textarea", {
    name: "description",
    rows: "3",
    maxlength: "500",
    required: "true",
    placeholder: "Mô tả ngắn tình trạng bạn gặp phải (ví dụ: đầu sạc không khớp, trụ ngắt đột ngột...)",
  });
  const errorBox = h("div");
  const cleanup = () => {
    if (dlg.open) dlg.close();
    dlg.remove();
  };
  const submitBtn = button(
    "Gửi báo cáo sự cố",
    async () => {
      const description = descInput.value.trim();
      if (description.length < 3) {
        errorBox.replaceChildren(inlineNotice("Vui lòng nhập mô tả ít nhất 3 ký tự.", true));
        return;
      }
      errorBox.replaceChildren();
      try {
        await api(`/sessions/${encodeURIComponent(session.sessionId)}/report`, {
          method: "POST",
          body: { category: catSelect.value, description },
        });
        cleanup();
        notify("Đã gửi báo cáo sự cố tới quản lý trạm. Bạn sẽ nhận thông báo khi quản lý tiếp nhận.", "success");
        void loadNotifications();
        await refreshSession();
      } catch (err) {
        showError(err, errorBox);
      }
    },
    "danger",
  );
  const cancelBtn = h(
    "button",
    { type: "button", class: "button secondary", onclick: cleanup },
    "Đóng",
  );
  dlg.append(
    h(
      "div",
      { class: "confirm-dialog-body" },
      h(
        "div",
        { class: "confirm-dialog-head" },
        h("span", { class: "confirm-dialog-icon is-danger", "aria-hidden": "true" }, icon("warning")),
        h("h3", {}, "Báo sự cố tới quản lý trạm"),
      ),
      h(
        "p",
        { class: "confirm-dialog-msg" },
        `Báo cáo cho ${session.pillarLabel || "Trụ sạc"} / ${session.portLabel || session.portId}. Quản lý trạm sẽ nhận cảnh báo ngay lập tức và phản hồi cho bạn.`,
      ),
      h(
        "div",
        { class: "report-form-dialog" },
        h("label", {}, "Loại sự cố", catSelect),
        h("label", {}, "Mô tả chi tiết", descInput),
      ),
      errorBox,
      h("div", { class: "confirm-dialog-actions" }, cancelBtn, submitBtn),
    ),
  );
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    cleanup();
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) cleanup();
  });
  document.body.append(dlg);
  dlg.showModal();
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
let stationRequest = 0;
let orderByRoad = false;
async function searchStations(more = false) {
  const request = ++stationRequest;
  clearDrivingRoute();
  const target = $("#stations");
  try {
    if (!more) {
      state.stationCursor = null;
      $("#distance-order").hidden = true;
      $("#nearest-station").hidden = true;
      $("#nearest-card").replaceChildren();
      $("#other-heading").hidden = true;
      $("#stations-pager").hidden = $("#more-stations").hidden = true;
      target.replaceChildren(
        h("div", { class: "skeleton station-loading", role: "status" },
          h("img", { src: "assets/station-drive.gif", alt: "", width: 160, height: 60 }),
          "Đang tìm các trạm phù hợp…",
        ),
      );
    }
    const params = searchParams($("#search-form"));
    if (state.showAllStations) {
      params.set("radiusKm", "20000");
      params.delete("connectorType");
    }
    const times = searchTimes();
    if ($("#search-form").elements.searchMode?.value === "NOW") {
      params.delete("startAt"); params.delete("endAt"); params.set("mode", "NOW");
    } else {
      params.set("startAt", times.startAt);
      params.set("endAt", times.endAt);
    }
    if (more && state.stationCursor) params.set("cursor", state.stationCursor);
    params.set("includeUnavailable", "1");
    state.search = { times };
    const result = await api(`/stations?${params}`);
    if (request !== stationRequest) return;
    if (!more) {
      target.replaceChildren();
      state.mapStations = [];
    }
    const items = result.items || [];
    const latNum = Number(params.get("lat"));
    const lngNum = Number(params.get("lng"));
    const origin = [latNum, lngNum];
    state.mapStations = [...(state.mapStations || []), ...items.map(s => ({ ...s, origin }))];
    const mapCenter =
      !state.showAllStations && Number.isFinite(latNum) && Number.isFinite(lngNum)
        ? [latNum, lngNum]
        : undefined;
    await renderStationsMap(state.mapStations, {
      onSelectStation: (stationId) => viewStation(stationId),
      center: mapCenter,
    });
    if(request!==stationRequest)return;
    const renderResults = () => {
      const distance = s => orderByRoad ? s.distanceKm : (s.straightLineKm ?? s.distanceKm);
      const sorted = [...state.mapStations].sort((a,b)=>distance(a)-distance(b) || a.distanceKm-b.distanceKm);
      const nearest = sorted.find(s => s.availablePorts > 0);
      const others = sorted.filter(s => s !== nearest);
      const offset = sorted[0]?.originOffsetM;
      $("#distance-order").hidden = !sorted.length;
      $("#distance-note").textContent = (orderByRoad ? "Xếp theo đường lái xe" : "Xếp theo đường thẳng") +
        (offset > 50 ? " · Điểm bắt đầu lái xe cách vị trí đã chọn khoảng "+offset+" m." : "");
      $("#distance-toggle").textContent = orderByRoad ? "Xếp theo đường thẳng" : "Xếp theo đường lái xe";
      const routeButton = $("#resume-route");
      routeButton.hidden = !nearest?.origin;
      routeButton.onclick = () => {
        $("#stations-map-wrap").scrollIntoView({block:"center"});
        void showNearestRoute(nearest);
      };
      const renderStationCard = (station) => {
        const hasDemo = Boolean(station.hasHardwareDemo);
        const pillSummary = station.pillarsSummary;
        let statusClass = "is-ok";
        let statusText = "";
        if (
          station.serviceStatus === "FIRE" ||
          station.serviceStatus === "SHORT_CIRCUIT" ||
          station.serviceStatus === "OUT_OF_SERVICE" ||
          station.faultKind === "FIRE" ||
          station.faultKind === "SHORT_CIRCUIT"
        ) {
          statusClass = "is-off";
          statusText = "Tạm ngừng phục vụ";
        } else if (station.serviceStatus === "MAINTENANCE") {
          statusClass = "is-off";
          statusText = "Đang bảo trì";
        } else if (station.availablePorts === 0 && station.totalPorts > 0) {
          statusClass = "is-warn";
          statusText = "Đang kín cổng";
        } else {
          statusText = station.totalPorts
            ? `${station.availablePorts}/${station.totalPorts} cổng khả dụng`
            : `${station.availablePorts} cổng khả dụng`;
          if (pillSummary?.maintenance > 0) {
            statusText += ` · ${pillSummary.maintenance} trụ bảo trì`;
          } else if ((pillSummary?.outOfService || 0) + (pillSummary?.fault || 0) > 0) {
            statusText += ` · ${(pillSummary?.outOfService || 0) + (pillSummary?.fault || 0)} trụ tạm ngừng`;
          }
        }
        return h(
          "article",
          { class: `station-card has-station-photo${hasDemo ? " is-hardware-demo-station" : ""}` },
          h(
            "div",
            { class: "station-card-cover" },
            h("img", {
              src: stationPhotoUrl(station.stationId, station.imageUrl),
              alt: station.name,
              loading: "lazy",
            }),
            hasDemo
              ? h(
                  "span",
                  { class: "station-demo-badge" },
                  h("span", { class: "port-demo-dot", "aria-hidden": "true" }),
                  "Trụ demo thiết bị thật",
                )
              : null,
            h(
              "span",
              { class: "station-cover-dist" },
              icon("route"),
              "Lái xe " + formatDistance(station.distanceKm) + " · " + Math.max(1, Math.round(station.drivingMinutes)) + " phút",
            ),
          ),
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
                    { class: `station-live-pill ${statusClass}` },
                    h("span", { class: "station-live-dot", "aria-hidden": "true" }),
                    statusText,
                  ),
                ),
              ),
              h("a", { class: "distance", href: directionsUrl(station), target: "_blank", rel: "noopener noreferrer" }, icon("route"), "Chỉ đường"),
            ),
            Number.isFinite(station.straightLineKm) && h("p",{class:"station-address"},
              icon("pin"),"Đường thẳng · "+formatDistance(station.straightLineKm)),
            hasDemo
              ? h(
                  "p",
                  { class: "station-demo-note" },
                  "Trạm này có trụ sạc demo kết nối thiết bị thật (ESP32-S3 · RFID).",
                )
              : null,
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
            h(
              "div",
              { class: "actions", style: "gap:6px" },
              button(
                [icon("pin"), h("span", {}, "Bản đồ")],
                () => focusStationOnMap(station.stationId),
                "secondary small",
              ),
              button(
                [h("span", {}, "Chọn cổng"), icon("arrow-right")],
                () => viewStation(station.stationId),
                "primary small station-cta",
              ),
            ),
          ),
        );
      };
      $("#nearest-station").hidden = !nearest;
      if (nearest) {
        $("#nearest-origin").textContent = "Từ " + (state.locationName || "điểm mặc định VF988 Quy Nhơn Nam");
        $("#nearest-card").replaceChildren(renderStationCard(nearest));
      }
      $("#other-heading").hidden = !others.length;
      if (!state.mapStations.length) {
        $("#stations-pager").hidden = true;
        $("#stations-pager").replaceChildren();
        empty(
          target,
          "Chưa có trạm phù hợp",
          "Thử mở rộng bán kính, đổi chuẩn cổng hoặc chọn một khung giờ khác.",
        );
      } else if (others.length) {
        renderPagination({
          items: others,
          page: 1,
          pageSize: 6,
          target,
          pagerContainer: $("#stations-pager"),
          renderItem: renderStationCard,
          unitLabel: "trạm sạc",
          scrollAnchor: $("#stations"),
        });
      }
      state.stationCursor = result.nextCursor;
      $("#more-stations").hidden = !result.nextCursor;
      $("#station-count").textContent = others.length;
    };
    $("#distance-toggle").onclick = () => {
      if(request!==stationRequest)return;
      orderByRoad = !orderByRoad;
      clearDrivingRoute();
      renderResults();
    };
    renderResults();
  } catch (error) {
    if (request !== stationRequest) return;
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
    const instantMode = $("#search-form").elements.searchMode.value === "NOW";
    let times = state.search?.times || searchTimes();
    const fetchStation = (t) =>
      api(`/stations/${encodeURIComponent(id)}?${new URLSearchParams(instantMode ? {} : t)}`);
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
      const sortedPorts = [...(st.ports || [])].sort(
        (a, b) => Number(b.sourceId === "esp-demo") - Number(a.sourceId === "esp-demo"),
      );
      const pillarList = st.pillars && st.pillars.length
        ? st.pillars
        : (() => {
            const byId = new Map();
            for (const p of sortedPorts) {
              const pid = p.pillarId || "default";
              if (!byId.has(pid)) {
                byId.set(pid, {
                  pillarId: pid,
                  label: p.pillarLabel || "Trụ sạc",
                  effectiveStatus: p.pillarServiceStatus || "AVAILABLE",
                  hasHardwareDemo: false,
                });
              }
              if (p.sourceId === "esp-demo") byId.get(pid).hasHardwareDemo = true;
            }
            return [...byId.values()];
          })();
      const portList = h("div", { class: "modal-pillar-list" });
      for (const pillar of pillarList) {
        const pPorts = sortedPorts.filter(
          (p) => (p.pillarId || "default") === pillar.pillarId,
        );
        if (!pPorts.length) continue;
        const pillarOff = pillar.effectiveStatus && pillar.effectiveStatus !== "AVAILABLE";
        const pillarCards = h("div", { class: "modal-port-list" });
        for (const port of pPorts) {
          const isDemo = port.sourceId === "esp-demo";
          const available = !instantMode && (port.bookableIntervals || []).some(
            (i) =>
              Date.parse(i.startAt) <= Date.parse(currentTimes.startAt) &&
              Date.parse(i.endAt) >= Date.parse(currentTimes.endAt),
          );
          const cardReady = !pillarOff && (instantMode ? Boolean(port.readyToStart) : available);
          pillarCards.append(
            h(
              "div",
              {
                class: `port-card port-card-v2${cardReady ? " is-available" : " is-unavailable"}${isDemo ? " is-hardware-demo" : ""}`,
              },
              isDemo
                ? h(
                    "div",
                    { class: "port-demo-ribbon" },
                    h("span", { class: "port-demo-dot", "aria-hidden": "true" }),
                    h("span", {}, "Cổng sạc demo trên thiết bị thật"),
                  )
                : null,
              h(
                "div",
                { class: "port-card-head" },
                h(
                  "div",
                  { class: "port-title-group" },
                  h("span", { class: "port-icon-box", "aria-hidden": "true" }, icon("plug")),
                  h("h4", {}, port.label || port.portId),
                ),
                badge(port.serviceStatus === "MAINTENANCE" ? "MAINTENANCE" : port.disconnected ? "OFFLINE" : port.serviceStatus),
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
              isDemo
                ? h(
                    "p",
                    { class: "port-demo-rfid-note" },
                    "Dùng thẻ RFID đã cấp cho tài khoản để xác nhận tại trụ trong 30 giây.",
                  )
                : null,
              h(
                "div",
                { class: "port-card-foot" },
                h(
                  "span",
                  { class: `port-avail-text${cardReady ? " good" : " bad"}` },
                  icon(cardReady ? "check" : "clock"),
                  pillarOff
                    ? "Trụ đang tạm ngừng hoặc bảo trì"
                    : instantMode
                      ? port.readyToStart
                        ? "Xem giá và chọn thời gian sạc ngay"
                        : port.busyUntil
                          ? `Đang sạc · dự kiến trống lúc ${clockTime(port.busyUntil)}`
                          : "Cổng chưa sẵn sàng sạc ngay"
                      : available
                        ? "Có lịch trống trong khung giờ đã chọn"
                        : port.busyUntil
                          ? `Đang sạc đến ${clockTime(port.busyUntil)} · chọn khung giờ sau mốc này`
                          : "Không có khung giờ đặt phù hợp",
                ),
                button("Sạc ngay", () => viewWalkInQuote(port.portId, port.sourceId==="esp-demo"), "primary small",
                  { disabled: pillarOff || !port.readyToStart, ...(instantMode ? {} : { hidden: "" }) }),
                button(
                  [h("span", {}, "Đặt trước"), icon("arrow-right")],
                  async () => {
                    const durMin = Math.round(
                      (Date.parse(currentTimes.endAt) - Date.parse(currentTimes.startAt)) / 60000,
                    );
                    const booking = { portId: port.portId, ...currentTimes };
                    const receipt = await confirmAction({
                      title: "Xác nhận đặt trước cổng sạc",
                      message: "Kiểm tra lại thông tin khung giờ trước khi giữ chỗ.",
                      entries: [
                        ["Trạm sạc", st.name || st.stationId],
                        ["Trụ sạc", pillar.label || "Trụ sạc"],
                        ["Cổng sạc", `${port.label || port.portId} (${port.connectorType} · ${formatPowerKw(port.ratedPowerW)})`],
                        ["Khung giờ", `${time(currentTimes.startAt)} → ${time(currentTimes.endAt)}`],
                        ["Thời lượng", `${durMin} phút`],
                        ["Đơn giá hiện hành", `${money(st.priceVndPerKwh ?? st.currentPriceVndPerKwh)} / kWh`],
                      ],
                      confirmLabel: "Xác nhận đặt trước",
                      cancelLabel: "Quay lại",
                      onConfirm: () => api("/bookings", { method: "POST", body: booking }),
                    });
                    if (!receipt) return;
                    closeDialog();
                    showSuccess("Đặt chỗ thành công", `Mã lượt đặt ${receipt.bookingCode}. Hãy đến đúng khung giờ đã đặt.`);
                    await switchTab("bookings");
                  },
                  "secondary small station-cta",
                  { disabled: pillarOff || !available, ...(instantMode ? { hidden: "" } : {}) },
                ),
              ),
            ),
          );
        }
        const availCount = pPorts.filter((p) => !pillarOff && (instantMode ? p.readyToStart : (p.bookableIntervals || []).length > 0)).length;
        portList.append(
          h(
            "section",
            { class: `pillar-group${pillarOff ? " is-blocked" : ""}${pillar.hasHardwareDemo ? " is-demo-pillar" : ""}` },
            h(
              "header",
              { class: "pillar-group-head" },
              h(
                "div",
                { class: "pillar-group-title" },
                h("span", { class: "pillar-group-icon", "aria-hidden": "true" }, icon("bolt")),
                h(
                  "div",
                  {},
                  h("h4", {}, pillar.label || "Trụ sạc"),
                  h(
                    "span",
                    { class: "pillar-group-meta" },
                    `${pPorts.length} cổng · ${availCount} khả dụng`,
                  ),
                ),
              ),
              badge(pillarOff ? pillar.effectiveStatus : "AVAILABLE"),
            ),
            pillarOff
              ? inlineNotice(
                  "Trụ sạc đang bị vô hiệu hóa / bảo trì do sự cố hoặc kiểm tra kỹ thuật. Toàn bộ cổng trên trụ này tạm không sử dụng được.",
                  true,
                )
              : null,
            pillarCards,
          ),
        );
      }
      const ports = sortedPorts;
      const queueBox = content.querySelector(".waitlist-box");
      queueBox.hidden = instantMode || !ports.length || !!portList.querySelector(".is-available");
      queueBox.querySelector(".queue-message").replaceChildren();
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
      content.querySelector(".waitlist-box").hidden = true;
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
        { class: "station-modal-hero" },
        h("img", {
          src: stationPhotoUrl(station.stationId, station.imageUrl),
          alt: station.name,
          loading: "lazy",
        }),
      ),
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
      h(
        "div",
        { class: "waitlist-box" },
        h("strong", {}, "Hàng chờ ưu tiên"),
        h(
          "p",
          { class: "muted", style: "margin:4px 0 0;font-size:.82rem" },
          "Khi hết cổng trống, bạn có thể vào hàng chờ. Xe có mức pin thấp được ưu tiên.",
        ),
        (() => {
          const pctInput = h("input", {
            type: "number",
            min: "1",
            max: "100",
            value: "30",
          });
          const queueMessage = h("div", { class: "queue-message", style: "margin-top:8px" });
          return h(
            "div",
            {},
            h(
              "div",
              { class: "waitlist-row" },
              h("label", {}, "% Pin hiện tại của xe", pctInput),
              button(
                "Vào hàng chờ",
                async () => {
                  const res = await api("/waitlist", {
                    method: "POST",
                    body: {
                      stationId: id,
                      ...times,
                      batteryPercent: Number(pctInput.value || 30),
                    },
                  });
                  const alts = res.suggestedAlternatives || [];
                  queueMessage.replaceChildren(
                    ...[
                      inlineNotice(
                        `Trạm đang kín cổng! Bạn đã vào hàng chờ ưu tiên vị trí #${res.queuePosition}/${res.totalInQueue} (Điểm ưu tiên: ${res.priorityScore} · Pin ${res.batteryPercent}%).`,
                        true,
                      ),
                      alts.length
                        ? h(
                            "div",
                            { class: "actions", style: "margin-top:8px;flex-wrap:wrap" },
                            h("span", { class: "muted", style: "font-size:.82rem" }, "Trạm lân cận còn trống: "),
                            ...alts.map((a) =>
                              button(
                                `${a.name} (${a.freePorts} cổng trống)`,
                                () => viewStation(a.stationId),
                                "secondary small",
                              ),
                            ),
                          )
                        : null,
                    ].filter(Boolean),
                  );
                  void loadNotifications();
                },
                "primary small",
              ),
            ),
            queueMessage,
          );
        })(),
      ),
    );
    content.querySelector(".modal-time-card").hidden = instantMode;
    content.querySelector(".station-modal-note").hidden = instantMode;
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
let bookingClockOffset = 0;
function updateRemaining(timer) {
  const seconds = Math.max(0,Math.ceil((Date.parse(timer.dateTime)-Date.now()-bookingClockOffset)/1000));
  timer.textContent = [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60]
    .map(n=>String(n).padStart(2,"0")).join(":");
  const extend = timer.closest(".booking-extension")?.querySelector("button");
  if (!seconds && extend) extend.disabled = true;
}
setInterval(()=>{
  if (!document.hidden && state.tab==="bookings")
    document.querySelectorAll(".booking-extension time").forEach(updateRemaining);
},1000);

function requestMinutes() {
  return new Promise(resolve=>{
    const input=h("input",{type:"number",min:1,max:120,step:1,required:"",value:15});
    const form=h("form",{class:"confirm-dialog-body"},
      h("h3",{id:"extension-title"},"Gia hạn thời gian sạc"),
      h("label",{},"Số phút muốn thêm",input),
      h("div",{class:"extension-options"},[5,10,15,30].map(n=>
        h("button",{type:"button",class:"button secondary small",onclick:()=>{input.value=n;}}, "+"+n+"′"))),
      h("p",{class:"confirm-dialog-msg"},"Tổng thời gian mỗi lượt tối đa 120 phút. Đơn giá sạc giữ nguyên."),
      h("div",{class:"confirm-dialog-actions"},
        h("button",{type:"button",class:"button secondary",onclick:()=>dlg.close()},"Hủy"),
        h("button",{type:"submit",class:"button primary"},"Kiểm tra lịch")));
    const dlg=h("dialog",{class:"action-confirm-dialog","aria-labelledby":"extension-title"},form);
    form.onsubmit=e=>{e.preventDefault();dlg.close(input.value);};
    dlg.onclose=()=>{dlg.remove();resolve(Number(dlg.returnValue));};
    document.body.append(dlg);
    dlg.showModal();
  });
}

async function extendBooking(booking) {
  const user = state.user;
  const requested = await requestMinutes();
  if (!requested || state.user!==user) return;
  const path = "/bookings/"+encodeURIComponent(booking.bookingId);
  let changed = false;
  while (state.user===user) {
    const quote = await api(path+"/extension-quote");
    if (state.user!==user) return;
    if (!quote.maxMinutes) {
      notify(quote.reason+" không cho phép gia hạn thêm. Giờ kết thúc giữ nguyên.", "error");
      return;
    }
    const minutes = Math.min(requested, quote.maxMinutes);
    const end = Date.parse(quote.endAt)+minutes*60000;
    const limited = minutes < requested;
    const ok = await confirmAction({
      title:limited?"Chỉ có thể gia hạn thêm "+minutes+" phút":"Xác nhận gia hạn",
      message:(changed?"Lịch vừa thay đổi. ":"")+(limited
        ? quote.reason+" chỉ cho phép thêm tối đa "+minutes+" phút thay vì "+requested+" phút. Bạn có muốn gia hạn thêm "+minutes+" phút không?"
        : "Bạn có muốn gia hạn thêm "+minutes+" phút với đơn giá hiện tại không?"),
      entries:[["Kết thúc hiện tại",time(quote.endAt)],["Kết thúc mới",time(new Date(end).toISOString())]],
      confirmLabel:"Gia hạn "+minutes+" phút",cancelLabel:"Giữ giờ cũ",
    });
    if (!ok || user!==state.user) return;
    try {
      const result=await api(path+"/extend",{method:"POST",body:{minutes,expectedEndAt:quote.endAt}});
      if (user!==state.user) return;
      showSuccess("Gia hạn thành công","Đã thêm "+minutes+" phút. Giờ kết thúc mới là "+time(result.endAt)+".");
      await loadBookings();
      return;
    } catch(error) {
      if (error.code!=="EXTENSION_CHANGED") throw error;
      changed=true;
    }
  }
}

function extensionRow(booking) {
  const timer=h("time",{datetime:booking.endAt,role:"timer"});
  const row=h("div",{class:"booking-extension"},
    h("span",{},icon("clock"),"Còn lại ",timer),
    button("Gia hạn thời gian",()=>extendBooking(booking),"secondary small"));
  updateRemaining(timer);
  return row;
}

function bookingCard(booking, operator = false) {
  const code = booking.bookingCode || booking.bookingId;
  const statusTone = statusToneOf(booking.status);
  const isDone = booking.status === "COMPLETED";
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
      h("span", { class: "booking-box-label" }, icon("clock"), booking.mode === "NOW" ? "Sạc ngay · thời hạn" : "Đặt trước · khung giờ"),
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
    booking.status === "IN_USE" && h("div", {class:"charge-bubbles", "aria-hidden":"true"},
      Array.from({length:24}, () => h("span"))),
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
        !operator && isDone && booking.rating && (booking.rating.score
          ? ratingSummary(h,booking.rating.score,true)
          : button("Chưa đánh giá",()=>showSuccess("Đánh giá dịch vụ",booking.stationLabel || code,booking.rating.invoiceId),
            "secondary small rv-pending",{"data-rate-invoice":booking.rating.invoiceId,title:"Đánh giá dịch vụ"})),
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
                [icon(isDone ? "receipt" : "bolt"), h("span", {}, isDone ? "Xem phiên" : "Theo dõi sạc")],
                () => viewSession(booking.sessionId),
                isDone ? "secondary small station-cta" : "primary small station-cta",
              )
            : null,
        ),
      ),
    ),
    h("div", { class: "booking-info-boxes" }, ...infoBoxes),
    !operator && booking.status==="IN_USE" && booking.sessionId && extensionRow(booking),
  );
}
let lastBookingsDigest = "";
let lastSalesDigest = "";
let liveListTimer = null;
let liveListInFlight = false;

async function loadBookings(more = false, silent = false) {
  const target = $("#bookings");
  if (silent && state.bookingExpanded) return;
  try {
    if (!more && !silent) {
      loading(target);
      state.bookingCursor = null;
      state.bookingPage = 1;
      state.bookingExpanded = false;
      lastBookingsDigest = "";
      void loadWaitlist();
    } else if (more) {
      state.bookingExpanded = true;
    }
    const params = searchParams($("#booking-filter"));
    if (more && state.bookingCursor) params.set("cursor", state.bookingCursor);
    const data = await api(`/bookings?${params}`);
    if (data.serverTime) bookingClockOffset = Date.parse(data.serverTime)-Date.now();
    const items = data.items || [];
    if (silent) {
      const digest = JSON.stringify(
        items.map((b) => [b.bookingId, b.status, b.sessionId, b.endAt, b.cancellationReason,b.rating]),
      );
      if (digest === lastBookingsDigest) return;
      lastBookingsDigest = digest;
      state.bookingItems = items;
      void loadWaitlist();
    } else if (!more) {
      target.replaceChildren();
      state.bookingItems = items;
      lastBookingsDigest = JSON.stringify(
        items.map((b) => [b.bookingId, b.status, b.sessionId, b.endAt, b.cancellationReason,b.rating]),
      );
    } else {
      state.bookingItems = [...(state.bookingItems || []), ...items];
    }
    if (!state.bookingItems.length) {
      $("#bookings-pager").hidden = true;
      $("#bookings-pager").replaceChildren();
      empty(
        target,
        "Chưa có lượt đặt",
        "Chọn “Tìm trạm sạc” để đặt cổng đầu tiên cho hành trình của bạn.",
        "calendar",
      );
    } else {
      renderPagination({
        items: state.bookingItems,
        page: silent ? (state.bookingPage || 1) : 1,
        pageSize: 6,
        target,
        pagerContainer: $("#bookings-pager"),
        renderItem: (booking) => bookingCard(booking),
        unitLabel: "lượt đặt",
        scrollAnchor: $("#bookings"),
        onPageChange: (p) => {
          state.bookingPage = p;
        },
      });
    }
    state.bookingCursor = data.nextCursor;
    $("#more-bookings").hidden = !data.nextCursor;
  } catch (error) {
    if (silent) return;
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
      AWAITING_RFID: "Chờ quét thẻ RFID tại trụ",
      RFID_TIMEOUT: "Hết thời gian quét thẻ. Chưa bắt đầu sạc và không phát sinh phí.",
      RFID_BLOCKED: "Cổng tạm dừng vì trạng thái an toàn. Chưa bắt đầu sạc và không phát sinh phí.",
      RFID_CANCELLED: "Bạn đã hủy yêu cầu chờ quét thẻ. Cổng đã được nhả và không phát sinh phí.",
      RFID_BLOCKED: "Cổng không sẵn sàng. Đã dừng yêu cầu xác nhận thẻ.",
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
    if (booking.status === "CONFIRMED" && booking.sessionStatus!=="START_PENDING") {
      const beforeStart = Date.now() < new Date(booking.startAt).getTime();
      const canEarly = beforeStart && booking.earlyStartAvailable;
      content.append(
        inlineNotice(
          canEarly
            ? `Trụ hiện đang trống và chưa có lịch trước giờ đặt. Bạn có thể sạc ngay từ bây giờ (giờ kết thúc dồn lên ${time(booking.earlyStartEndAt)}).`
            : beforeStart
              ? `Chưa đến giờ đặt (${time(booking.startAt)}). Cổng hiện chưa trống để sạc sớm.`
              : "Khi có mặt tại cổng, xem đơn giá hiện hành và xác nhận để bắt đầu. Thiết bị chỉ bắt đầu trong khung giờ được phép.",
        ),
      );
      const actions = h(
        "div",
        { class: "actions" },
        button(
          canEarly ? "Sạc ngay" : "Xem giá & bắt đầu sạc",
          () => viewQuote(id),
          "primary",
          beforeStart && !canEarly ? { disabled: "" } : {},
        ),
        button(
          "Hủy lượt đặt",
          async () => {
            const ok = await confirmAction({
              title: "Xác nhận hủy lượt đặt?",
              message: `Bạn sẽ trả lại khung giờ ${time(booking.startAt)} → ${time(booking.endAt)}. Thao tác hủy được áp dụng ngay và không thể hoàn tác.`,
              entries: [
                ["Mã lượt đặt", booking.bookingCode || booking.bookingId],
                ["Trạm / cổng", `${booking.stationLabel || booking.stationId} / ${booking.portLabel || booking.portId}`],
              ],
              confirmLabel: "Xác nhận hủy",
              cancelLabel: "Giữ lượt đặt",
              tone: "danger",
            });
            if (!ok) return;
            await api(`/bookings/${encodeURIComponent(id)}/cancel`, {
              method: "POST",
            });
            closeDialog();
            await loadBookings();
            showSuccess("Đã hủy lượt đặt", "Cổng sạc đã được trả lại cho trạm.");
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
      details([
        ["Thời điểm tra giá", time(quote.capturedAt)],
        ...(quote.earlyStart
          ? [
              [
                "Khung giờ mới (dồn lịch)",
                `${time(quote.shiftedStartAt)} → ${time(quote.shiftedEndAt)}`,
              ],
            ]
          : []),
      ]),
      inlineNotice(
        quote.requiresCard ? "Quét đúng thẻ RFID tại trụ trong 30 giây sau khi xác nhận giá để bắt đầu phiên sạc." : "Phí tạm tính dựa trên số điện đo được. Phiếu chính thức chỉ xuất hiện khi thiết bị xác nhận kết thúc và số đo cuối.",
      ),
      errorBox,
      button(
        quote.requiresCard
          ? "Đồng ý giá & chờ quét thẻ"
          : quote.earlyStart
            ? "Đồng ý giá & sạc ngay"
            : "Đồng ý giá & bắt đầu sạc",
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
function outputPanel(data) {
  const live=data?.online;
  return h("section",{class:"dialog-section"},
    h("h3",{},"Trạng thái đầu ra sạc"),
    h("div",{class:"metrics"},
      metric("Nguồn sạc",live?(data.enabled?"Đang cấp điện":"Ngắt"):"—"),
      metric("Công suất",live?(data.enabled?"7 kW":"0 kW"):"—"),
      metric("Trạng thái",!live?"Chưa có dữ liệu mới":data.fault?"Lỗi":data.full?"Đầy":data.enabled?"Đang sạc":"Sẵn sàng")),
    h("p",{class:"hint"},data?.updatedAt?"Cập nhật lúc "+new Date(data.updatedAt).toLocaleString("vi-VN",{timeZone:"Asia/Ho_Chi_Minh"}):"Đang chờ tín hiệu từ trụ sạc"));
}
async function viewSession(id) {
  openDialog("Theo dõi phiên sạc");
  state.sessionId = id;
  await refreshSession();
}
function showCardWait(content,session) {
  let timer=content.querySelector(".card-countdown");
  if(!timer){
    timer=h("strong",{class:"card-countdown",role:"timer"});
    const errorBox = h("div");
    const cancelBtn = button(
      "Hủy yêu cầu",
      async () => {
        const ok = await confirmAction({
          title: "Hủy chờ quét thẻ RFID?",
          message: "Yêu cầu sạc sẽ bị hủy ngay và cổng sạc được nhả cho khách khác. Không phát sinh phí.",
          confirmLabel: "Xác nhận hủy",
          cancelLabel: "Tiếp tục chờ",
          tone: "danger",
        });
        if (!ok) return;
        errorBox.replaceChildren();
        try {
          await api(`/sessions/${encodeURIComponent(session.sessionId)}/stop`, {
            method: "POST",
          });
          closeDialog();
          showSuccess("Đã hủy yêu cầu", "Đã dừng chờ quét thẻ RFID và nhả cổng sạc.");
          if (state.tab === "bookings") void loadBookings();
          else if (state.tab === "explore") void searchStations();
        } catch (error) {
          showError(error, errorBox);
        }
      },
      "danger card-wait-cancel",
    );
    const preview=h("div",{class:"scan-preview"});
    void api("/my-card").then(card=>{
      if(preview.isConnected)preview.replaceChildren(cardFace(h,card.design,card.cardMask));
    }).catch(()=>{});
    content.replaceChildren(h("section",{class:"card-wait"},
      preview,
      h("div",{class:"scan-info"},
        h("h3",{},"Quét thẻ RFID tại trụ"),timer,
        h("p",{},"Đưa thẻ đến đầu đọc tại cổng ",h("strong",{},session.portId),"."),
        h("p",{class:"hint"},"Cổng chỉ bật khi nhận đúng thẻ. Hủy yêu cầu để nhả cổng ngay."),
        errorBox,
        h("div",{class:"card-wait-actions"}, cancelBtn))));
    const tick=()=>{
      if(!timer.isConnected)return;
      const left=Math.max(0,Math.ceil((Number(timer.dataset.until)-performance.now())/1000));
      if(timer.textContent!==left+" giây")timer.textContent=left+" giây";
      if(left)setTimeout(tick,200);
    };
    setTimeout(tick,0);
  }
  const until=performance.now()+Date.parse(session.cardDeadline)-Date.parse(session.serverTime);
  timer.dataset.until=String(Math.min(Number(timer.dataset.until||Infinity),until));
}
let sessionRefresh = 0;
async function refreshSession(background = false, failures = 0) {
  let refreshMs=3000;
  const id = state.sessionId,
    version = state.dialogVersion;
  if (!id || !$("#detail-dialog").open) return;
  const request = ++sessionRefresh;
  const current = () => request === sessionRefresh && state.sessionId === id &&
    state.dialogVersion === version && $("#detail-dialog").open;
  try {
    const session = await api(`/sessions/${encodeURIComponent(id)}`);
    if (!current()) return;
    if(session.cardDeadline){
      refreshMs=850;
      failures=0;
      $("#dialog-content .session-refresh-error")?.remove();
      showCardWait($("#dialog-content"),session);
      return;
    }
    if(["RFID_TIMEOUT","RFID_BLOCKED","RFID_CANCELLED"].includes(session.pendingReason)){
      refreshMs=0;
      $("#dialog-content").replaceChildren(inlineNotice(reasonText(session.pendingReason),true),
        button("Xem lượt đặt",()=>viewBooking(session.bookingId),"secondary"));
      return;
    }
    const view = session.demo ? null : await api(`/sessions/${encodeURIComponent(id)}/invoice`);
    if (!current()) return;
    // Keep the live dialog intact while invoice, checkout and wallet requests finish.
    const content = h("div");
    const seconds = Number(session.durationSeconds || 0),
      duration = `${Math.floor(seconds / 60)} phút ${seconds % 60} giây`;
    const socPct = session.demo || session.estimated ? null : session.currentSocPct ?? session.initialSocPct;
    const powerKw = session.lastPowerW
      ? `${(Number(session.lastPowerW) / 1000).toFixed(1)} kW`
      : session.ratedPowerW
        ? `${(Number(session.ratedPowerW) / 1000).toFixed(1)} kW (định mức)`
        : "—";
    const batteryBox =
      socPct !== null && socPct !== undefined
        ? h(
            "div",
            { class: "battery-widget" },
            h(
              "div",
              { class: "battery-head" },
              h("span", { class: "battery-pct" }, `${socPct}%`),
              h(
                "div",
                { class: "battery-meta" },
                h("span", {}, `Công suất: ${powerKw}`),
                h("span", {}, `Mục tiêu: ${session.targetSocPct ?? 100}%`),
              ),
            ),
            h(
              "div",
              { class: "battery-bar-track" },
              h("div", {
                class: `battery-bar-fill${Number(socPct) <= 20 ? " is-low" : ""}`,
                style: `width:${Math.max(2, Math.min(100, Number(socPct)))}%`,
              }),
            ),
          )
        : null;
    content.replaceChildren(
      ...[
        h(
          "div",
          { class: "card-top" },
          h("h3", {}, "Phiên sạc của bạn"),
          badge(session.status),
        ),
        h("p", { class: "hint" }, session.sessionId),
        batteryBox,
        session.status === "START_FAILED"
          ? h("p", { class: "inline-error", role: "status" },
              session.stopReason === "VEHICLE_FULL"
                ? "Trụ báo pin đã đầy. Phiên sạc không bắt đầu và bạn không bị tính phí."
                : "Phiên sạc chưa bắt đầu. Vui lòng kiểm tra thông báo trên trụ trước khi thử lại.")
          : !session.endedAt && (session.estimated || session.demo)
            ? outputPanel(session.output)
            : null,
        session.demo ? (session.endedAt ? metric("Thời lượng",duration) : null) : h(
          "div",
          { class: "metrics" },
          metric("Điện năng đã đo", energy(session.energyWh)),
          metric("Thời lượng", duration),
          metric("Phí tạm tính", money(session.estimatedFeeVnd)),
        ),
        details([
          ...(session.pillarLabel || session.portLabel
            ? [["Trụ / cổng", `${session.pillarLabel || "Trụ sạc"} / ${session.portLabel || session.portId}`]]
            : []),
          ["Bắt đầu thực tế", time(session.startedAt)],
          ["Kết thúc thực tế", time(session.endedAt)],
          ...(session.demo?[]:[["Đơn giá đã chốt", `${money(session.priceVndPerKwh)} / kWh`],
          ["Số đo cập nhật", time(session.lastMeterAt)]]),
        ]),
      ].filter(Boolean),
    );
    if (session.pendingReason)
      content.append(inlineNotice(reasonText(session.pendingReason), true));
    if (!session.demo && !session.estimated && (session.staleData || session.disconnected))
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
    const errorBox = h("div",{class:"session-action-errors"});
    const controls = sessionControls(session);
    const openOrRecentForReport =
      ["START_PENDING", "CHARGING", "STOP_PENDING", "VERIFY_PENDING"].includes(session.status) ||
      (session.endedAt && Date.now() - Date.parse(session.endedAt) <= 30 * 60000);
    const sessionActionRow = h("div", { class: "actions session-action-row" });
    if (controls.canRequestStop)
      sessionActionRow.append(
        button(
          "Yêu cầu dừng sạc",
          async () => {
            const ok = await confirmAction({
              title: "Xác nhận dừng phiên sạc?",
              message: "Thiết bị sẽ nhận lệnh ngắt sạc, chốt số đo điện năng hiện tại để lập phiếu và nhả cổng cho khách sau.",
              entries: [
                ["Mã phiên", session.sessionId],
                ["Điện năng hiện tại", energy(session.energyWh)],
                ["Phí tạm tính", money(session.estimatedFeeVnd)],
              ],
              confirmLabel: "Xác nhận dừng sạc",
              cancelLabel: "Tiếp tục sạc",
              tone: "danger",
            });
            if (!ok) return;
            try {
              await api(`/sessions/${encodeURIComponent(id)}/stop`, {
                method: "POST",
              });
              showSuccess("Đã gửi yêu cầu dừng sạc", "Chờ trụ xác nhận dừng và chốt số đo điện năng.");
              await refreshSession();
            } catch (error) {
              showError(error, errorBox);
            }
          },
          "danger",
        ),
      );
    if (openOrRecentForReport)
      sessionActionRow.append(
        button(
          [icon("warning"), h("span", {}, "Báo sự cố")],
          () => openReportIncidentDialog(session),
          "secondary report-incident-btn",
        ),
      );
    if (sessionActionRow.childElementCount) content.append(sessionActionRow);
    if (session.reports?.length) {
      const catNames = {
        CONNECTOR_FAULT: "Đầu sạc lỏng / hỏng",
        POWER_ISSUE: "Mất điện / sạc chập chờn",
        OVERHEAT_SPARK: "Nóng bất thường / mùi khét",
        DISPLAY_RFID: "Lỗi màn hình / thẻ RFID",
        OTHER: "Sự cố khác",
      };
      const repStatusLabel = (st) =>
        st === "RESOLVED"
          ? "Đã phản hồi"
          : st === "ACKNOWLEDGED"
            ? "Quản lý đã tiếp nhận"
            : "Đã gửi · Chờ xác nhận";
      const actionLabel = (act) =>
        ({
          STOP_SESSION: "Đã dừng phiên sạc",
          DISABLE_PILLAR: "Đã vô hiệu hóa trụ để kiểm tra an toàn",
          MAINTENANCE_PILLAR: "Đã đưa trụ vào bảo trì",
        })[act] || "";
      content.append(
        h(
          "section",
          { class: "dialog-section session-reports-box" },
          h("h3", {}, "Báo cáo sự cố & phản hồi của quản lý"),
          ...session.reports.map((rep) =>
            h(
              "div",
              { class: `session-report-item is-${String(rep.status || "OPEN").toLowerCase()}` },
              h(
                "div",
                { class: "session-report-head" },
                h("strong", {}, catNames[rep.category] || rep.category),
                h(
                  "span",
                  { class: `badge ${rep.status === "RESOLVED" ? "good" : rep.status === "ACKNOWLEDGED" ? "charging" : "pending"}` },
                  repStatusLabel(rep.status),
                ),
              ),
              h("p", { class: "session-report-desc" }, rep.description),
              rep.acknowledgedAt && !rep.managerReply
                ? h("p", { class: "session-report-ack" }, `Quản lý trạm đã xác nhận tiếp nhận lúc ${time(rep.acknowledgedAt)}.`)
                : null,
              rep.managerReply
                ? h(
                    "div",
                    { class: "session-report-reply" },
                    h("strong", {}, "Phản hồi từ quản lý trạm:"),
                    h("p", {}, rep.managerReply),
                    actionLabel(rep.actionTaken)
                      ? h("span", { class: "session-report-action" }, actionLabel(rep.actionTaken))
                      : null,
                  )
                : null,
              h("time", { class: "hint" }, `Gửi lúc ${time(rep.createdAt)}`),
            ),
          ),
        ),
      );
    }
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
    invoiceSection.classList.add("session-invoice");
    if(session.demo) invoiceSection.textContent="Phiên sạc không phát sinh cước phí.";
    else await renderInvoice(invoiceSection, view, true, undefined,session.estimated);
    content.append(
      h(
        "p",
        { class: "session-refresh-foot" },
        h("span", { class: "session-refresh-dot", "aria-hidden": "true" }),
        "Tự động cập nhật mỗi 3 giây · Giờ Việt Nam",
      ),
    );
    if (!current()) return;
    failures=0;
    const live = $("#dialog-content");
    if (background && live.querySelector('button[aria-busy="true"]')) return;
    const nodes = Array.from(content.children);
    if (nodes.length === live.children.length &&
        nodes.every((node, index) => node.isEqualNode(live.children[index]))) return;
    const dialog = $("#detail-dialog");
    const scroll = dialog.scrollTop;
    if (background && live.querySelector(".session-action-errors")) {
      updateReadout(live, ...nodes);
    } else live.replaceChildren(...nodes);
    dialog.scrollTop = scroll;
  } catch (error) {
    if (current()) {
      const content = $("#dialog-content");
      const waiting=content.querySelector(".card-wait");
      const transient=error.code==="NETWORK_ERROR" || error.status>=500;
      if(waiting)refreshMs=850;
      failures=transient ? failures+1 : 0;
      const message=transient
        ? "Chưa cập nhật được phiên sạc từ máy chủ. Đang thử lại…"
        : errorMessage(error);
      if (!background || !content.children.length) {
        showError(transient ? new Error(message) : error, content);
      } else if (!transient || failures>=2) {
        let warning=content.querySelector(".session-refresh-error");
        if(!warning){
          warning=h("div",{class:"inline-error session-refresh-error",role:"status"});
          (content.querySelector(".scan-info") || content).append(warning);
        }
        warning.textContent=message;
      }
    }
  } finally {
    if (current()) {
      clearTimeout(state.timer);
      if (refreshMs) state.timer = setTimeout(() => refreshSession(true, failures), refreshMs);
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
async function renderInvoice(target, view, canPay = false, suppliedAttempts, estimated = false) {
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
  const currentSession = state.sessionId;
  let attempts = suppliedAttempts || [];
  let checkout, stripeReady;
  let attemptError = null;
  if (canPay) {
    try {
      const result = await api(
        `/invoices/${encodeURIComponent(invoice.invoiceId)}/payment-attempts`,
      );
      attempts = result.paymentAttempts || result.items || [];
      ({ checkout, stripeReady } = result);
    } catch (error) {
      attemptError = error;
    }
  }
  const inProgress = attempts.some((a) =>
    ["PENDING", "VERIFY_PENDING"].includes(a.status),
  );
  const amountTooSmall = canPay && invoice.status === "UNPAID" &&
    (Number(invoice.totalVnd) < 20000 || checkout?.reason === "AMOUNT_TOO_SMALL");
  const showPayBtn =
    !amountTooSmall &&
    !attemptError &&
    canPay &&
    stripeReady !== false &&
    invoice.status === "UNPAID" &&
    !invoice.needsReview &&
    !inProgress;
  const invTone =
    invoice.needsReview
      ? "is-review"
      : invoice.status === "PAID" || invoice.status === "NO_PAYMENT_REQUIRED"
        ? "is-paid"
        : "is-unpaid";
  const shortId = (raw) => {
    const str = String(raw || "");
    return str.length > 14 ? `${str.slice(0, 8)}…${str.slice(-4)}` : str;
  };
  const invMetaTile = (label, val) =>
    h(
      "div",
      { class: "inv-meta-tile" },
      h("span", { class: "inv-meta-k" }, label),
      h("strong", {}, val),
    );

  const card = h(
    "div",
    { class: `inv-card ${invTone}` },
    h(
      "div",
      { class: "inv-card-head" },
      h(
        "div",
        { class: "inv-card-title" },
        h("span", { class: "inv-kicker" }, "Phiếu thanh toán"),
        h(
          "span",
          { class: "inv-code-pill", title: invoice.invoiceId },
          shortId(invoice.invoiceId),
        ),
      ),
      badge(invoice.status),
    ),
    h(
      "div",
      { class: "inv-total-hero" },
      h(
        "div",
        { class: "inv-total-copy" },
        h("span", { class: "inv-total-label" }, "Tổng tiền trên phiếu"),
        h(
          "span",
          { class: "inv-total-sub" },
          `${energy(invoice.energyWh)} · ${money(invoice.priceVndPerKwh)} / kWh`,
        ),
      ),
      h("strong", { class: "inv-total-value" }, money(invoice.totalVnd)),
    ),
    h(
      "div",
      { class: "inv-meta-grid" },
      invMetaTile(
        "TRẠM / CỔNG",
        `${invoice.stationLabel || invoice.stationId} / ${invoice.portLabel || invoice.portId}`,
      ),
      invMetaTile(
        estimated ? "ĐIỆN NĂNG ƯỚC TÍNH" : "ĐIỆN NĂNG CHÍNH THỨC",
        energy(invoice.energyWh),
      ),
      invMetaTile("THỜI GIAN BẮT ĐẦU", time(invoice.startedAt)),
      invMetaTile("THỜI GIAN KẾT THÚC", time(invoice.endedAt)),
      invMetaTile("ĐƠN GIÁ", `${money(invoice.priceVndPerKwh)} / kWh`),
      invMetaTile("THỜI GIAN CHỐT", time(invoice.finalizedAt)),
    ),
  );

  if (invoice.needsReview)
    card.append(
      inlineNotice(
        "Kết quả đang được đối chiếu. Tạm thời không mở thêm lần thanh toán.",
        true,
      ),
    );
  if (attemptError) {
    card.append(
      inlineNotice(
        `Chưa thể tra cứu các lần thanh toán: ${errorMessage(attemptError)}`,
        true,
      ),
    );
  }
  if (canPay && invoice.status === "UNPAID" && !invoice.needsReview && !inProgress && !attemptError) {
    const wallet = await api("/wallet").catch(() => null);
    if (wallet) {
      const amount=Number(invoice.totalVnd),missing=amount-wallet.balance;
      const quick=Math.max(20000,Math.ceil(missing/1000)*1000);
      const goWallet=(prefill=0)=>{
        walletReturnTo={session:currentSession,prefill};
        closeDialog();
        return switchTab("wallet");
      };
      const block=h("div",{class:"inv-pay-block"});
      if(wallet.state!=="ACTIVE") {
        block.append(button(wallet.state==="NOT_ACTIVATED"?"Kích hoạt ví":wallet.state==="CLOSED"?"Kích hoạt lại ví":"Kiểm tra trạng thái ví",()=>goWallet()));
      } else {
        block.append(h("strong",{},"Số dư ví · "+money(wallet.balance)));
        if(missing>0 && quick>(wallet.topupRemaining ?? 10000000)) {
          block.append(inlineNotice("Hạn mức nạp còn lại không đủ để bù "+money(missing)+"."+
            (showPayBtn?" Trả toàn bộ "+money(amount)+" qua Stripe Test bên dưới. Số dư ví giữ nguyên.":""),false));
        } else if(missing>0) {
          block.append(inlineNotice("Số dư không đủ. Còn thiếu "+money(missing)+". Nạp tối thiểu 20.000 ₫. Phần dư được giữ trong ví.",true),
            quick<=5000000?button("Nạp nhanh "+money(quick),()=>goWallet(quick),"primary"):h("small",{},"Nạp tối đa 5 triệu mỗi lần."),
            button("Nạp số tiền khác",()=>goWallet()));
        } else block.append(button("Thanh toán bằng ví",()=>funds.authorize("pay",amount,
          "Hóa đơn "+invoice.invoiceId+" · Số dư sau thanh toán "+money(wallet.balance-amount),
          pin=>api("/wallet/pay/"+encodeURIComponent(invoice.invoiceId),{method:"POST",body:{pin}}),
          async()=>{
            if(state.sessionId===currentSession && $("#detail-dialog").open)await refreshSession();
            if(state.tab==="wallet")await loadWallet();
            else void refreshNavBadges();
            showSuccess("Thanh toán thành công","Đã thanh toán "+money(amount)+" bằng ví.",invoice.invoiceId);
          }),"primary"));
      }
      card.append(block);
    }
  }
  if (amountTooSmall && !inProgress) {
    card.append(
      inlineNotice(
        "Vui lòng dùng ví cho khoản nhỏ này. Thanh toán trực tiếp qua Stripe áp dụng từ 20.000 ₫ và tùy mức tối thiểu của Stripe.",
        false,
      ),
    );
  }
  if (canPay && invoice.status === "UNPAID" && stripeReady === false) {
    card.append(
      inlineNotice(
        "Stripe Test chưa sẵn sàng. Vui lòng kiểm tra cấu hình thanh toán thử.",
        true,
      ),
    );
  }

  if (showPayBtn) {
    card.append(
      h(
        "div",
        { class: "inv-pay-block" },
        button(
          [icon("bolt"), h("span", {}, "Thanh toán qua Stripe Test")],
          async () => {
            const ok = await confirmAction({
              title: "Thanh toán thử với Stripe",
              message:
                "Chỉ dùng thẻ thử nghiệm. Không phát sinh giao dịch tiền thật. " +
                (estimated
                  ? "Điện năng trên phiếu này được ước tính theo công suất mô phỏng 7 kW."
                  : "Hãy kiểm tra số tiền trên phiếu."),
              entries: [
                ["Mã phiếu", invoice.invoiceId],
                ["Số tiền thanh toán", money(invoice.totalVnd)],
              ],
              confirmLabel: "Tiếp tục đến Stripe",
              cancelLabel: "Để sau",
            });
            if (!ok) return;
            const version = state.dialogVersion;
            const endpoint = `/invoices/${encodeURIComponent(invoice.invoiceId)}/payment-attempts`;
            const active = () =>
              state.dialogVersion === version && $("#detail-dialog").open;
            try {
              const { attemptId } = await api(endpoint, { method: "POST" });
              if (!active()) return;
              clearTimeout(state.timer);
              target.replaceChildren(
                inlineNotice("Đang mở trang thanh toán Stripe…"),
              );
              const deadline = Date.now() + 15000;
              while (active() && Date.now() < deadline) {
                const result = await api(endpoint);
                if (!active()) return;
                const attempt = result.paymentAttempts?.find(a => a.attemptId === attemptId);
                if (attempt?.status === "FAILED") {
                  const message = result.checkout?.reason === "AMOUNT_TOO_SMALL"
                    ? `Stripe không thể mở trang thanh toán cho phiếu ${money(invoice.totalVnd)} vì số tiền quá nhỏ.`
                    : "Stripe chưa tạo được trang thanh toán. Phiếu vẫn chưa thanh toán.";
                  await refreshSession();
                  if (active()) notify(message, "error");
                  return;
                }
                const pending = result.paymentAttempts?.find((a) =>
                  ["PENDING", "VERIFY_PENDING"].includes(a.status),
                );
                if (pending?.attemptId !== attemptId || !result.stripeReady)
                  break;
                const link = result.checkout?.checkoutUrl;
                if (
                  result.checkout?.state === "PENDING" &&
                  link?.startsWith("https://checkout.stripe.com/")
                ) {
                  location.assign(link);
                  return;
                }
                await new Promise((resolve) => setTimeout(resolve, 800));
              }
              if (!active()) return;
              await refreshSession();
            } catch (error) {
              if (!active()) return;
              await refreshSession();
              if (error.code !== "PAYMENT_IN_PROGRESS")
                notify(errorMessage(error));
            }
          },
          "primary inv-pay-cta",
        ),
        h(
          "p",
          { class: "inv-pay-note" },
          "Chỉ kết quả đã được xác minh từ cổng thanh toán mới cập nhật trạng thái đã thanh toán.",
        ),
      ),
    );
  }

  if (
    !attemptError &&
    inProgress &&
    invoice.status === "UNPAID" &&
    !invoice.needsReview &&
    stripeReady !== false
  ) {
    if (checkout?.state === "PENDING" && checkout.checkoutUrl) {
      card.append(
        h(
          "section",
          { class: "stripe-checkout" },
          h("h3", {}, "Stripe Checkout · Chế độ thử nghiệm"),
          h("strong", {}, money(invoice.totalVnd)),
          h(
            "a",
            { class: "button primary", href: checkout.checkoutUrl, rel: "noreferrer" },
            "Tiếp tục thanh toán trên Stripe",
          ),
          h(
            "p",
            { class: "hint" },
            "Đơn " +
              checkout.orderCode +
              " · Hạn thanh toán " +
              time(new Date(checkout.expires * 1000).toISOString()),
          ),
          h("p", {}, "Chỉ dùng thẻ thử nghiệm, không nhập thông tin thẻ thật."),
        ),
      );
    } else {
      card.append(
        inlineNotice(
          checkout?.state === "MISMATCH"
            ? "Số liệu giao dịch chưa khớp. Vui lòng liên hệ quản lý để đối soát."
            : checkout?.state === "CREATING"
              ? "Đang mở trang thanh toán Stripe…"
              : "Đang xác minh với Stripe Test. Vui lòng đợi kết quả.",
        ),
      );
    }
  }

  const pdfPrimary = !showPayBtn || amountTooSmall;
  card.append(
    h(
      "div",
      { class: "inv-doc-row" },
      h(
        "a",
        {
          class: `button ${pdfPrimary ? "primary" : "secondary"} small inv-doc-btn`,
          href: canPay
            ? `/api/v1/sessions/${encodeURIComponent(invoice.sessionId)}/invoice/pdf`
            : `/api/v1/operator/sales/${encodeURIComponent(invoice.bookingId)}/invoice/pdf`,
          download: `hoa-don-${invoice.invoiceId}.pdf`,
        },
        icon("receipt"),
        h("span", {}, "Tải hóa đơn (PDF)"),
      ),
      button(
        [icon("eye"), h("span", {}, "Xem hóa đơn điện tử")],
        () => showEInvoicePreview(invoice),
        "secondary small inv-doc-btn",
      ),
    ),
  );

  if (canPay && invoice.status === "PAID" && !invoice.needsReview) {
    card.append(invoice.serviceScore
      ? ratingSummary(h,invoice.serviceScore)
      : button("Đánh giá dịch vụ", () => showSuccess("Đánh giá dịch vụ", "Hóa đơn " + invoice.invoiceId, invoice.invoiceId),
          "secondary", {"data-rate-invoice":invoice.invoiceId}));
  }
  target.append(card);

  if (!attemptError && attempts.length) {
    target.append(
      h(
        "section",
        { class: "inv-attempts" },
        h(
          "div",
          { class: "inv-attempts-head" },
          h("h3", {}, "Các lần thanh toán"),
          h("span", { class: "inv-count-pill" }, String(attempts.length)),
        ),
        ...attempts.map((attempt, idx) => {
          const stTone =
            attempt.status === "SUCCEEDED"
              ? "is-ok"
              : ["PENDING", "VERIFY_PENDING"].includes(attempt.status)
                ? "is-warn"
                : "is-off";
          return h(
            "article",
            { class: `inv-attempt-card ${stTone}` },
            h(
              "div",
              { class: "inv-attempt-top" },
              h(
                "div",
                { class: "inv-attempt-label" },
                h("strong", {}, `Lần thanh toán #${attempts.length - idx}`),
                h(
                  "span",
                  { class: "inv-code-pill", title: attempt.attemptId },
                  shortId(attempt.attemptId),
                ),
              ),
              badge(attempt.status),
            ),
            h(
              "div",
              { class: "inv-attempt-times" },
              h("span", {}, `Tiếp nhận: ${time(attempt.createdAt)}`),
              h(
                "span",
                {},
                `Xác minh: ${attempt.verifiedAt ? time(attempt.verifiedAt) : "Chờ xác minh"}`,
              ),
            ),
          );
        }),
      ),
    );
  }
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
    const opItems = result.items || [];
    for (const station of opItems) {
      select.append(h("option", { value: station.stationId }, station.name));
    }
    select.value = previous;
    if (!opItems.length) {
      $("#operator-pager").hidden = true;
      $("#operator-pager").replaceChildren();
      empty(
        target,
        "Chưa có trạm được cấp quyền",
        "Tài khoản hiện chưa được phân công quản lý trạm nào.",
        "station",
      );
    } else {
      renderPagination({
        items: opItems,
        page: 1,
        pageSize: 6,
        target,
        pagerContainer: $("#operator-pager"),
        unitLabel: "trạm",
        scrollAnchor: $("#operator-stations"),
        renderItem: (station) =>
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
      });
    }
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
async function loadSales(more = false, silent = false) {
  const target = $("#sales");
  if (silent && state.salesExpanded) return;
  try {
    if (!more && !silent) {
      loading(target);
      state.salesCursor = null;
      state.salesExpanded = false;
      lastSalesDigest = "";
    } else if (more) {
      state.salesExpanded = true;
    }
    const params = searchParams($("#sales-filter"));
    if (more && state.salesCursor) params.set("cursor", state.salesCursor);
    const result = await api(`/operator/sales?${params}`);
    const items = result.items || [];
    if (silent) {
      const digest = JSON.stringify(
        items.map((b) => [b.bookingId, b.status, b.sessionId, b.endAt, b.cancellationReason]),
      );
      if (digest === lastSalesDigest) return;
      lastSalesDigest = digest;
      target.replaceChildren();
    } else if (!more) {
      target.replaceChildren();
      lastSalesDigest = JSON.stringify(
        items.map((b) => [b.bookingId, b.status, b.sessionId, b.endAt, b.cancellationReason]),
      );
    }
    items.forEach((booking) => target.append(bookingCard(booking, true)));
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
    if (silent) return;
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
    const saleActions = h("div", {class:"sale-actions"});
    if (data.invoice && data.canVerifyPayment)
      for (const attempt of data.paymentAttempts || [])
        saleActions.append(
          button("Đối soát lần thanh toán", () =>
            reconcileAttempt(
              managementContext(content),
              data.invoice,
              attempt,
              () => viewSale(id),
            ),
          ),
        );
    saleActions.append(
      button("Làm mới giao dịch", () => viewSale(id), "secondary"),
    );
    content.append(saleActions);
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
  loginForm.hidden = registering;
  registerForm.hidden = !registering;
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
(() => {
  const toggleBtn = $("#quick-login-toggle");
  const menu = $("#quick-login-menu");
  if (!toggleBtn || !menu) return;
  const wrap = toggleBtn.closest(".quick-login-wrap");
  const setOpen = (open) => {
    menu.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", String(open));
  };
  toggleBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    setOpen(menu.hidden);
  });
  menu.addEventListener("click", (event) => {
    const item = event.target.closest("[data-quick-user]");
    if (!item) return;
    if (!$("#register-form").hidden) setAuthMode(false);
    const form = $("#login-form");
    $("#login-error").textContent = "";
    form.elements.identifier.value = item.dataset.quickUser || "";
    form.elements.password.value = item.dataset.quickPass || "";
    setOpen(false);
    form.querySelector('button[type="submit"]')?.focus();
  });
  document.addEventListener("click", (event) => {
    if (!menu.hidden && !wrap?.contains(event.target)) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      setOpen(false);
      toggleBtn.focus();
    }
  });
})();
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
let locationRevision = 0;
function setSearchLocation(lat, lng, label) {
  locationRevision++;
  state.showAllStations = false;
  const form = $("#search-form");
  form.elements.lat.value = String(lat);
  form.elements.lng.value = String(lng);
  if (label) {
    state.locationName = label;
    $("#location-label").textContent = label;
  }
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
  const clearBtn = $("#location-clear");
  if (!input) return;
  const RECENT_KEY = "tramsac:recent-searches:v1";
  let menu = null;
  let timer = null;
  let activeController = null;
  let activeIndex = -1;
  let currentEntries = [];

  const foldVi = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .toLowerCase();

  function readRecent() {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      return Array.isArray(raw) ? raw.slice(0, 4) : [];
    } catch {
      return [];
    }
  }
  function saveRecent(item) {
    try {
      const prev = readRecent().filter(
        (x) => !(x.label === item.label && x.stationId === item.stationId),
      );
      prev.unshift({
        kind: item.kind || "place",
        stationId: item.stationId || null,
        label: item.label,
        sublabel: item.sublabel || "",
        lat: item.lat,
        lng: item.lng,
      });
      localStorage.setItem(RECENT_KEY, JSON.stringify(prev.slice(0, 4)));
    } catch {}
  }

  function highlightMatch(text, query) {
    const str = String(text || "");
    const q = foldVi(query).trim();
    if (!q) return [str];
    const folded = foldVi(str);
    const tokens = q.split(/\s+/).filter((t) => t.length >= 1);
    const ranges = [];
    for (const tk of tokens) {
      const idx = folded.indexOf(tk);
      if (idx >= 0) ranges.push([idx, idx + tk.length]);
    }
    if (!ranges.length) return [str];
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of ranges) {
      if (!merged.length || r[0] > merged[merged.length - 1][1]) merged.push([...r]);
      else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], r[1]);
    }
    const out = [];
    let pos = 0;
    for (const [start, end] of merged) {
      if (start > pos) out.push(str.slice(pos, start));
      out.push(h("mark", { class: "suggest-mark" }, str.slice(start, end)));
      pos = end;
    }
    if (pos < str.length) out.push(str.slice(pos));
    return out;
  }

  function syncClearBtn() {
    if (clearBtn) clearBtn.hidden = !input.value.trim();
  }

  function closeSuggestions() {
    if (menu) {
      menu.remove();
      menu = null;
    }
    activeIndex = -1;
    currentEntries = [];
  }

  function setActiveIndex(next) {
    if (!menu || !currentEntries.length) return;
    const opts = [...menu.querySelectorAll(".location-suggestion-item")];
    if (!opts.length) return;
    activeIndex = ((next % opts.length) + opts.length) % opts.length;
    opts.forEach((el, i) => {
      el.classList.toggle("is-highlighted", i === activeIndex);
      el.setAttribute("aria-selected", String(i === activeIndex));
      if (i === activeIndex) el.scrollIntoView({ block: "nearest" });
    });
  }

  async function pickItem(item) {
    saveRecent(item);
    state.showAllStations = false;
    setSearchLocation(item.lat, item.lng, item.label);
    window.dispatchEvent(
      new CustomEvent("search-location-changed", {
        detail: { mode: "search", latitude: item.lat, longitude: item.lng },
      }),
    );
    input.value = item.label;
    syncClearBtn();
    closeSuggestions();
    await searchStations();
    if (item.kind === "station" && item.stationId) {
      focusStationOnMap(item.stationId);
    }
  }

  function positionMenu() {
    if (!menu) return;
    const box = input.closest(".location-input-box");
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 320), window.innerWidth - 20);
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.width = `${Math.round(width)}px`;
    menu.style.top = `${Math.round(rect.bottom + 8)}px`;
  }

  function renderSuggestions(items, query, showRecent = false) {
    closeSuggestions();
    const recent = showRecent ? readRecent() : [];
    const stations = items.filter((i) => i.kind === "station");
    const places = items.filter((i) => i.kind !== "station");

    menu = h("div", { class: "custom-select-menu location-suggestions", role: "listbox" });

    const appendGroup = (titleText, groupItems, groupKind, rightAction = null) => {
      if (!groupItems.length) return;
      menu.append(
        h(
          "div",
          { class: "suggest-group-head" },
          h("span", { class: "suggest-group-title" }, titleText),
          rightAction,
        ),
      );
      for (const item of groupItems) {
        const idx = currentEntries.length;
        currentEntries.push(item);
        const iconName =
          groupKind === "recent" ? "clock" : item.kind === "station" ? "bolt" : "pin";
        const metaChips = [];
        if (item.kind === "station") {
          if (item.hasHardwareDemo) {
            metaChips.push(h("span", { class: "suggest-chip is-demo" }, "Trụ demo thật"));
          }
          if (item.availablePorts !== undefined) {
            metaChips.push(
              h(
                "span",
                { class: `suggest-chip${item.availablePorts > 0 ? " is-ok" : ""}` },
                `${item.availablePorts}/${item.totalPorts || item.availablePorts} cổng trống`,
              ),
            );
          }
          if (item.priceVndPerKwh) {
            metaChips.push(
              h("span", { class: "suggest-chip" }, `${money(item.priceVndPerKwh)}/kWh`),
            );
          }
        }
        menu.append(
          h(
            "button",
            {
              type: "button",
              role: "option",
              "aria-selected": "false",
              class: `custom-select-option location-suggestion-item is-${groupKind === "recent" ? "recent" : item.kind || "place"}`,
              onmouseenter: () => setActiveIndex(idx),
              onclick: () => void pickItem(item),
            },
            h("span", { class: "suggest-icon-wrap", "aria-hidden": "true" }, icon(iconName)),
            h(
              "span",
              { class: "suggest-copy" },
              h("span", { class: "suggest-main" }, ...highlightMatch(item.label, query)),
              item.sublabel
                ? h("span", { class: "suggest-sub" }, ...highlightMatch(item.sublabel, query))
                : null,
              metaChips.length ? h("span", { class: "suggest-chips" }, ...metaChips) : null,
            ),
          ),
        );
      }
    };

    if (recent.length) {
      appendGroup(
        "Tìm kiếm gần đây",
        recent,
        "recent",
        h(
          "button",
          {
            type: "button",
            class: "suggest-clear-history",
            onclick: (e) => {
              e.stopPropagation();
              try { localStorage.removeItem(RECENT_KEY); } catch {}
              void lookup(input.value, false);
            },
          },
          "Xóa",
        ),
      );
    }
    appendGroup(query ? "Trạm sạc phù hợp" : "Trạm sạc gợi ý", stations, "station");
    appendGroup(query ? "Địa điểm & khu vực" : "Khu vực phổ biến", places, "place");

    if (!currentEntries.length) {
      menu.append(
        h(
          "div",
          { class: "suggest-empty" },
          h("strong", {}, "Chưa tìm thấy kết quả khớp"),
          h("span", {}, "Thử gõ tên trạm (VF988, GO!, Đại học), viết tắt (QN, Q1, TD, HN, DN) hoặc tên đường."),
        ),
      );
    }
    positionMenu();
    document.body.append(menu);
  }

  document.addEventListener("pointerdown", (e) => {
    if (menu && !menu.contains(e.target) && e.target !== input && e.target !== clearBtn) {
      closeSuggestions();
    }
  });
  window.addEventListener("resize", positionMenu);
  window.addEventListener("scroll", (e) => {
    if (menu && !menu.contains(e.target)) closeSuggestions();
  }, true);

  async function lookup(query, autoPick = false) {
    const q = query.trim();
    if (activeController) activeController.abort();
    activeController = new AbortController();
    const { signal } = activeController;
    try {
      const res = await fetch(`/geocode?q=${encodeURIComponent(q)}`, { signal });
      if (!res.ok) return false;
      const { items = [] } = await res.json();
      if (signal.aborted) return false;
      if (autoPick) {
        const picked = items[0];
        if (!picked) {
          closeSuggestions();
          notify("Không tìm thấy trạm hoặc địa điểm này. Hãy thử tên đường, quận hoặc tên trạm.", "error");
          return false;
        }
        await pickItem(picked);
        return true;
      }
      renderSuggestions(items, q, q.length === 0);
      return true;
    } catch (err) {
      if (err?.name === "AbortError") return false;
      return false;
    }
  }

  input.addEventListener("focus", () => {
    syncClearBtn();
    clearTimeout(timer);
    void lookup(input.value, false);
  });
  input.addEventListener("input", () => {
    closeSuggestions();
    syncClearBtn();
    clearTimeout(timer);
    timer = setTimeout(() => void lookup(input.value, false), 150);
  });
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      input.value = "";
      syncClearBtn();
      input.focus();
      void lookup("", false);
    });
  }
  input.addEventListener("keydown", async (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!menu) await lookup(input.value, false);
      setActiveIndex(activeIndex + 1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (menu) setActiveIndex(activeIndex - 1);
      return;
    }
    if (e.key === "Escape") {
      closeSuggestions();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(timer);
      if (activeIndex >= 0 && currentEntries[activeIndex]) {
        await pickItem(currentEntries[activeIndex]);
      } else if (input.value.trim()) {
        await lookup(input.value, true);
      } else {
        closeSuggestions();
        await searchStations();
      }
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
        await lookup(q, true);
      }
    },
    true,
  );

  // Quick radius chip buttons
  const radiusInput = $("#search-form").elements.radiusKm;
  const radiusChips = [...document.querySelectorAll(".radius-chip")];
  const syncRadiusChips = () => {
    const cur = Number(radiusInput?.value);
    radiusChips.forEach((chip) => {
      const active = Number(chip.dataset.radius) === cur;
      chip.classList.toggle("is-active", active);
      chip.setAttribute("aria-pressed", String(active));
    });
  };
  radiusChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      if (!radiusInput) return;
      radiusInput.value = chip.dataset.radius;
      syncRadiusChips();
      void searchStations();
    });
  });
  radiusInput?.addEventListener("input", syncRadiusChips);
  syncRadiusChips();
}
$("#show-all-stations").addEventListener("click", (event) =>
  runButton(event.currentTarget, async () => {
    $("#notice").hidden = true;
    locationRevision++;
    state.showAllStations = true;
    window.dispatchEvent(
      new CustomEvent("search-location-changed", { detail: { mode: "all" } }),
    );
    const form = $("#search-form");
    if ($("#location-input")) $("#location-input").value = "";
    form.elements.connectorType.value = "";
    form.elements.connectorType.dispatchEvent(new Event("change", { bubbles: true }));
    $("#location-label").textContent = "Toàn quốc (tất cả trạm)";
    await searchStations();
  }),
);
window.addEventListener("map-pick-mode", ({ detail }) => {
  if (detail?.active) {
    notify("Nhấn vào vị trí chính xác của bạn trên bản đồ để đặt ghim.", "info");
  }
});
window.addEventListener("manual-location", async ({ detail }) => {
  const { latitude, longitude } = detail || {};
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
  const revision = ++locationRevision;
  const place = await reverseGeocodeLabel(latitude, longitude);
  if (revision !== locationRevision) return;
  setSearchLocation(latitude, longitude, place);
  if ($("#location-input")) $("#location-input").value = "";
  notify(`Đã cập nhật vị trí chính xác: ${place}`, "ok");
  await searchStations();
});
$("#gps-qr").addEventListener("click", async () => {
  const revision = ++locationRevision;
  const version = openDialog("Quét QR để nhận GPS");
  const current = () => version === state.dialogVersion && $("#detail-dialog").open;
  let path;
  try {
    const { id, qr } = await api("/gps", { method: "POST" });
    path = "/gps/" + id;
    if (!current()) return;
    $("#dialog-content").replaceChildren(h("div", { class: "gps-pair" },
      h("img", { src: qr, alt: "Mã QR nhận vị trí một lần", width: 240, height: 240 }),
      h("strong", {}, "Dùng camera điện thoại quét mã trong 2 phút"),
      h("p", {}, "Mở trang, cho phép định vị rồi chọn “Gửi vị trí một lần”. Giữ cửa sổ này mở khi gửi."),
      h("small", {}, "Tọa độ được chuyển qua Cloudflare. Chỉ quét mã trên máy của bạn.")));
    while (current()) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (!current()) return;
      const { coords } = await api(path, { method: "POST" });
      if (!coords) continue;
      path = null;
      if (!current()) return;
      closeDialog();
      await applyDeviceFix({ coords }, revision, "Điện thoại · ");
      return;
    }
  } catch (error) {
    if (current()) showError(error, $("#dialog-content"));
  } finally {
    if (path) void api(path, { method: "POST", body: { cancel: true } }).catch(() => {});
  }
});
let locateHideTimer;
function setMapLocating(active) {
  const overlay = $("#map-locating-overlay");
  if (overlay) overlay.hidden = !active;
  document.querySelectorAll(".map-locate-btn:not(.map-pick-btn)").forEach((btn) => {
    btn.classList.toggle("is-locating", Boolean(active));
  });
}
$("#locate").addEventListener("click", (event) =>
  runButton(event.currentTarget, async () => {
    $("#notice").hidden = true;
    const revision = ++locationRevision;
    if (!window.isSecureContext) throw new Error("Định vị cần HTTPS hoặc localhost. Hãy mở app bằng kết nối bảo mật.");
    if (!navigator.geolocation) throw new Error("Trình duyệt này chưa hỗ trợ định vị.");
    if (document.permissionsPolicy?.allowsFeature("geolocation") === false ||
        document.featurePolicy?.allowsFeature("geolocation") === false)
      throw new Error("Trang đang bị chặn định vị bởi cấu hình nhúng. Hãy mở app trực tiếp trong trình duyệt.");

    clearTimeout(locateHideTimer);
    const startedAt = performance.now();
    setMapLocating(true);
    try {
      let position;
      try {
        position = await requestDevicePosition();
      } catch (error) {
        if (revision !== locationRevision) return;
        let permission;
        try { permission = (await navigator.permissions.query({ name: "geolocation" })).state; } catch {}
        if (error.code === 1) {
          throw new Error(permission === "granted"
            ? "Quyền vị trí đã được cấp, nhưng dịch vụ định vị trả về lỗi: " + (error.message || "Không có chi tiết") + ""
            : "Yêu cầu vị trí bị từ chối. Kiểm tra quyền vị trí của trang và Dịch vụ định vị trong cài đặt thiết bị.");
        }
        throw new Error(error.code === 3
          ? "Thiết bị chưa trả về vị trí kịp thời. Hãy kiểm tra Dịch vụ định vị, hoặc chọn trực tiếp trên bản đồ."
          : "Thiết bị chưa cung cấp được tọa độ. Hãy bật Dịch vụ định vị, hoặc chọn trực tiếp trên bản đồ.");
      }
      await applyDeviceFix(position, revision);
    } finally {
      const remaining = Math.max(0, 1500 - (performance.now() - startedAt));
      locateHideTimer = setTimeout(() => setMapLocating(false), remaining);
    }
  }),
);
async function applyDeviceFix(position, revision, source = "") {
    const { latitude, longitude, accuracy } = position.coords;
    const current = () => revision === locationRevision;
    if (!current()) return;
    const place = await reviewPosition(position, current);
    if (!place || !current()) return;
    setSearchLocation(latitude, longitude, source + place + " (±" + formatAccuracy(accuracy) + ")");
    $("#location-input").value = "";
    window.dispatchEvent(
      new CustomEvent("device-location", {
        detail: { latitude, longitude, accuracy, manual: false },
      }),
    );
    await searchStations();
}
$("#booking-filter").addEventListener("submit", (event) => {
  event.preventDefault();
  void loadBookings();
});
document.querySelectorAll("[data-booking-status]").forEach((pill) => {
  pill.addEventListener("click", () => {
    const form = $("#booking-filter");
    const statusInput = form?.elements?.status;
    if (!statusInput) return;
    statusInput.value = pill.dataset.bookingStatus || "";
    document.querySelectorAll("[data-booking-status]").forEach((btn) => {
      const active = btn === pill;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    void loadBookings();
  });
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
$("#detail-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeDialog();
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
    if (e.key === "Escape" && activeMenu) {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
    }
  }, true);
  window.addEventListener("resize", closeMenu);
  window.addEventListener("scroll", (event) => {
    if (activeMenu && !activeMenu.contains(event.target)) closeMenu();
  }, true);

  function upgradeAll(root = document) {
    for (const select of root.querySelectorAll("select")) {
      // Keep native pickers only for coarse touch pointers and compact fund-actions bars.
      if (select.dataset.upgraded || select.closest(".fund-actions") ||
          window.matchMedia("(pointer: coarse)").matches) continue;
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
      const hostDialog = trigger.closest("dialog");
      if (hostDialog && !hostDialog.dataset.selectCloseHook) {
        hostDialog.dataset.selectCloseHook = "1";
        hostDialog.addEventListener("close", closeMenu);
      }
      trigger.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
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
        // Render inside dialog top-layer when triggered from a modal <dialog>
        const mountParent = trigger.closest("dialog") || document.body;
        menu.style.left = "0px";
        menu.style.top = "0px";
        menu.style.width = `${Math.max(rect.width, 190)}px`;
        mountParent.append(menu);
        // Compensate if the dialog creates a containing block (e.g. via transform/filter)
        const refRect = menu.getBoundingClientRect();
        const offsetX = refRect.left;
        const offsetY = refRect.top;
        menu.style.left = `${Math.max(8, rect.left) - offsetX}px`;
        const spaceBelow = window.innerHeight - rect.bottom - 12;
        if (spaceBelow < 220 && rect.top > spaceBelow) {
          menu.style.top = "auto";
          const bottomGap = window.innerHeight - rect.top + 6;
          menu.style.bottom = `${bottomGap - (window.innerHeight - refRect.bottom)}px`;
        } else {
          menu.style.top = `${rect.bottom + 6 - offsetY}px`;
        }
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
  window.addEventListener("scroll", (event) => {
    if (activePopover && !activePopover.contains(event.target)) closePopover();
  }, true);

  function upgradeDates(root = document) {
    for (const input of root.querySelectorAll('input[type="date"]')) {
      if (input.dataset.dateUpgraded || input.closest("dialog,.fund-actions")) continue;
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

installLocationSearch();

function showEInvoicePreview(invoice) {
  const totalBig = BigInt(invoice.totalVnd ?? "0");
  const subtotalBig = (totalBig * 100n + 55n) / 110n;
  const vatBig = totalBig - subtotalBig;
  openDialog("Hóa đơn điện tử GTGT");
  $("#dialog-content").replaceChildren(
    h(
      "div",
      { class: "einvoice-sheet" },
      h(
        "div",
        { class: "einvoice-banner" },
        h(
          "div",
          {},
          h("h3", {}, "HÓA ĐƠN GIÁ TRỊ GIA TĂNG (BẢN ĐIỆN TỬ)"),
          h("small", {}, "MST: 0318889999 · Ký hiệu: 1C26TTS · TrạmSạc Việt Nam"),
        ),
        badge(invoice.status),
      ),
      h(
        "div",
        { class: "einvoice-body" },
        details([
          ["Số hóa đơn", invoice.invoiceId],
          ["Mã phiên sạc", invoice.sessionId],
          ["Trạm / cổng", `${invoice.stationLabel || invoice.stationId} / ${invoice.portLabel || invoice.portId}`],
          ["Thời gian sạc", `${time(invoice.startedAt)} → ${time(invoice.endedAt)}`],
          ["Điện năng chính thức", energy(invoice.energyWh)],
          ["Đơn giá", `${money(invoice.priceVndPerKwh)} / kWh`],
          ["Tiền dịch vụ (chưa VAT)", money(subtotalBig.toString())],
          ["Thuế GTGT (10%)", money(vatBig.toString())],
          ["Tổng tiền thanh toán", money(invoice.totalVnd)],
        ]),
        h(
          "div",
          { class: "actions", style: "margin-top:14px" },
          h(
            "a",
            {
              class: "button primary",
              href: state.user?.role === "CUSTOMER"
                ? `/api/v1/sessions/${encodeURIComponent(invoice.sessionId)}/invoice/pdf`
                : `/api/v1/operator/sales/${encodeURIComponent(invoice.bookingId)}/invoice/pdf`,
              download: `hoa-don-${invoice.invoiceId}.pdf`,
            },
            icon("receipt"),
            h("span", {}, "Tải file PDF chính thức"),
          ),
        ),
      ),
    ),
  );
}

async function loadWaitlist() {
  const wrap = $("#waitlist-section");
  if (!wrap || state.user?.role !== "CUSTOMER") return;
  try {
    const data = await api("/waitlist");
    const active = (data.items || []).filter((w) => w.status === "WAITING");
    if (!active.length) {
      wrap.replaceChildren();
      return;
    }
    wrap.replaceChildren(
      h(
        "div",
        { class: "waitlist-box", style: "margin-bottom:16px" },
        h("strong", {}, `Hàng chờ ưu tiên đang hoạt động (${active.length})`),
        ...active.map((w) =>
          h(
            "div",
            {
              style:
                "display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap",
            },
            h(
              "span",
              { style: "font-size:.86rem" },
              `${w.stationName} · ${time(w.startAt)} → ${time(w.endAt)} · Vị trí #${w.queuePosition} (Điểm ${w.priorityScore} · Pin ${w.batteryPercent}%)`,
            ),
            button(
              "Rời hàng chờ",
              async () => {
                const ok = await confirmAction({
                  title: "Rời hàng chờ ưu tiên?",
                  message: `Bạn sẽ hủy vị trí #${w.queuePosition} tại ${w.stationName}.`,
                  confirmLabel: "Rời hàng chờ",
                  cancelLabel: "Giữ vị trí",
                  tone: "danger",
                });
                if (!ok) return;
                await api(`/waitlist/${encodeURIComponent(w.waitlistId)}/cancel`, {
                  method: "POST",
                });
                showSuccess("Đã rời hàng chờ", "Bạn đã rời hàng chờ ưu tiên tại "+w.stationName+".");
                await loadWaitlist();
              },
              "secondary small",
            ),
          ),
        ),
      ),
    );
  } catch {
    wrap.replaceChildren();
  }
}

let notifTimer = null;
let notifInitializedUserId = null;
let notifSeenIds = new Set();

function clearFloatingNotifs() {
  const stack = $("#notif-toast-stack");
  if (stack) stack.replaceChildren();
}
function stopLiveListSync() {
  if (liveListTimer) {
    clearInterval(liveListTimer);
    liveListTimer = null;
  }
  liveListInFlight = false;
  lastBookingsDigest = "";
  lastSalesDigest = "";
  state.bookingExpanded = false;
  state.salesExpanded = false;
}
async function tickLiveLists() {
  if (
    !state.user ||
    document.hidden ||
    $("#detail-dialog")?.open ||
    $("#confirm-dialog")?.open ||
    liveListInFlight
  )
    return;
  if (state.tab !== "bookings" && state.tab !== "sales") return;
  liveListInFlight = true;
  try {
    if (state.tab === "bookings") await loadBookings(false, true);
    else if (state.tab === "sales") await loadSales(false, true);
  } finally {
    liveListInFlight = false;
  }
}
function startLiveListSync() {
  stopLiveListSync();
  liveListTimer = setInterval(() => {
    void tickLiveLists();
  }, 4000);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.user) {
    void loadNotifications();
    void refreshNavBadges();
    void tickLiveLists();
  }
});
function stopNotifications() {
  if (notifTimer) {
    clearInterval(notifTimer);
    notifTimer = null;
  }
  stopLiveListSync();
  notifInitializedUserId = null;
  notifSeenIds.clear();
  clearFloatingNotifs();
}
function startNotifications() {
  stopNotifications();
  startLiveListSync();
  void loadNotifications();
  notifTimer = setInterval(() => {
    if (state.user) {
      void loadNotifications();
      void refreshNavBadges();
    }
  }, 5000);
}
let notifVisibleCount = 6;
let notifItemsCache = [];

function positionNotifDrawer() {
  const drawer = $("#notif-drawer");
  const toggle = $("#notif-toggle");
  if (!drawer || !toggle || drawer.hidden) return;
  const rect = toggle.getBoundingClientRect();
  const drawerWidth = Math.min(440, window.innerWidth - 24);
  const left = Math.max(12, Math.min(rect.right - drawerWidth, window.innerWidth - drawerWidth - 12));
  const top = Math.max(12, Math.min(rect.bottom + 10, window.innerHeight - 220));
  drawer.style.top = `${Math.round(top)}px`;
  drawer.style.left = `${Math.round(left)}px`;
  drawer.style.right = "auto";
}

function positionNotifToastStack() {
  const stack = $("#notif-toast-stack");
  const toggle = $("#notif-toggle");
  if (!stack) return;
  if (window.innerWidth <= 640) {
    stack.style.top = "";
    stack.style.left = "";
    stack.style.right = "";
    stack.style.removeProperty("--bell-arrow-x");
    return;
  }
  const rect = toggle?.getBoundingClientRect();
  if (!rect || rect.width === 0) return;
  const stackWidth = Math.min(390, window.innerWidth - 24);
  const bellCenter = rect.left + rect.width / 2;
  const preferredLeft = bellCenter - 58;
  const left = Math.max(12, Math.min(preferredLeft, window.innerWidth - stackWidth - 12));
  const arrowX = Math.max(24, Math.min(stackWidth - 24, bellCenter - left));
  const dockBottom = $(".top-dock")?.getBoundingClientRect().bottom || rect.bottom;
  stack.style.top = `${Math.round(Math.max(rect.bottom, dockBottom) + 12)}px`;
  stack.style.left = `${Math.round(left)}px`;
  stack.style.right = "auto";
  stack.style.setProperty("--bell-arrow-x", `${Math.round(arrowX)}px`);
}

function ringNotifBell() {
  const toggle = $("#notif-toggle");
  if (!toggle) return;
  toggle.classList.remove("is-ringing");
  void toggle.offsetWidth;
  toggle.classList.add("is-ringing");
  setTimeout(() => toggle.classList.remove("is-ringing"), 950);
}

function showFloatingNotif(n) {
  if(["WALLET_DEBT","WALLET_PAYMENT"].includes(n.kind) && state.tab==="wallet")return;
  const stack = $("#notif-toast-stack");
  if (!stack) return;
  const existing = stack.querySelector(`[data-notif-id="${CSS.escape(String(n.notificationId))}"]`);
  if (existing) return;

  positionNotifToastStack();
  ringNotifBell();

  while (stack.childElementCount >= 3) {
    stack.firstElementChild?.remove();
  }

  const dest = resolveNotifDestination(n, state.user);
  const durationMs = n.severity === "ERROR" || n.severity === "WARNING" ? 14000 : 8000;
  let dismissTimer = null;
  let remainingMs = durationMs;
  let startedAt = Date.now();

  const dismiss = () => {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
    if (!toast.isConnected) return;
    toast.classList.add("is-leaving");
    setTimeout(() => toast.remove(), 260);
  };

  const openFromToast = async () => {
    dismiss();
    if (!n.isRead) {
      try {
        await api(`/notifications/${encodeURIComponent(n.notificationId)}/read`, {
          method: "POST",
        });
      } catch {}
      void loadNotifications();
    }
    $("#notif-drawer").hidden = true;
    $("#notif-toggle")?.setAttribute("aria-expanded", "false");
    if (dest?.go) await dest.go();
  };

  const closeBtn = h(
    "button",
    {
      type: "button",
      class: "notif-toast-close",
      "aria-label": "Đóng thông báo",
      onclick: (ev) => {
        ev.stopPropagation();
        dismiss();
      },
    },
    "×",
  );

  const actionBtn = h(
    "button",
    {
      type: "button",
      class: "notif-view-btn",
      onclick: (ev) => {
        ev.stopPropagation();
        void openFromToast();
      },
    },
    dest?.label || "Xem →",
  );

  const progressBar = h("span", {
    class: "notif-toast-progress",
    style: `--toast-duration:${durationMs}ms`,
    "aria-hidden": "true",
  });

  const toast = h(
    "div",
    {
      class: `notif-toast sev-${n.severity || "INFO"}`,
      role: n.severity === "ERROR" || n.severity === "WARNING" ? "alert" : "status",
      onclick: () => void openFromToast(),
    },
    h(
      "div",
      { class: "notif-toast-head" },
      h("span", { class: "notif-toast-title" }, notificationIcon(n), n.title || "Thông báo mới"),
      closeBtn,
    ),
    n.message ? h("p", { class: "notif-toast-msg" }, String(n.message)) : null,
    h(
      "div",
      { class: "notif-toast-foot" },
      h("time", {}, time(n.createdAt)),
      actionBtn,
    ),
    progressBar,
  );
  if(n.kind==="WALLET_DEBT")toast.dataset.walletDebt="";
  toast.dataset.notifId = String(n.notificationId);

  const startTimer = () => {
    if (dismissTimer) clearTimeout(dismissTimer);
    startedAt = Date.now();
    dismissTimer = setTimeout(dismiss, Math.max(400, remainingMs));
  };
  toast.addEventListener("mouseenter", () => {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
      remainingMs = Math.max(400, remainingMs - (Date.now() - startedAt));
    }
    toast.classList.add("is-paused");
  });
  toast.addEventListener("mouseleave", () => {
    toast.classList.remove("is-paused");
    startTimer();
  });

  stack.append(toast);
  startTimer();
}

// Existing RFID events share one kind, including scans without a reservation.
const cardNotices = new Map([
  ["Đã cấp thẻ RFID mới", "rfid-new"],
  ["Thẻ RFID đã được thay đổi", "rfid-replace"],
  ["Đã hủy liên kết thẻ RFID", "rfid-unlink"],
  ["Thẻ RFID đã bị vô hiệu hóa", "rfid-disabled"],
  ["Thẻ RFID đã được kích hoạt lại", "rfid-enabled"],
  ["Chưa có lịch đang hiệu lực", "rfid-schedule"],
]);
function notificationIcon({kind = "", severity, title}) {
  let name = "bell";
  if (kind === "RFID") name = cardNotices.get(title) || "rfid-scan";
  else if (["ERROR", "WARNING"].includes(severity) || /FAILED|FAULT|INCIDENT|FIRE|SHORT_CIRCUIT|ALERT/.test(kind))
    name = "warning";
  else if (kind === "WALLET_TOPUP") name = "wallet-in";
  else if (kind.startsWith("WALLET_")) name = "wallet";
  else if (/INVOICE|PAYMENT/.test(kind)) name = "receipt";
  else if (/CHARG|SESSION/.test(kind)) name = "bolt";
  else if (/WAITLIST|REMINDER|EXPIRED/.test(kind)) name = "clock";
  else if (/BOOKING|RESERVATION/.test(kind)) name = "calendar";
  else if (/PORT|RFID/.test(kind) && !kind.includes("REPORT")) name = "plug";
  else if (/STATION|MAINTENANCE/.test(kind)) name = "station";
  else if (severity === "SUCCESS") name = "check";
  return h("span", {class:"notif-symbol", "data-card-icon":kind==="RFID"?name:undefined, "aria-hidden":"true"}, icon(name));
}

function resolveNotifDestination(n, user) {
  const role = user?.role;
  const kind = String(n.kind || "");
  if (kind === "RFID" && cardNotices.has(n.title) && cardNotices.get(n.title) !== "rfid-schedule" && allowedTabs.has("mycard"))
    return {label:"Xem thẻ →",go:() => switchTab("mycard")};
  if (kind.startsWith("WALLET_") && allowedTabs.has("wallet"))
    return {label:"Xem ví →",go:() => switchTab("wallet")};
  if (role === "MANAGER") {
    if (/CUSTOMER_REPORT/i.test(kind)) {
      return {
        label: "Xem báo cáo khách →",
        go: async () => {
          state.maintenanceInitialSection = "reports";
          await switchTab("maintenance");
        },
      };
    }
    if (
      /INCIDENT|CONFLICT|HANDOVER/i.test(kind) ||
      n.incidentId
    ) {
      return {
        label: "Xem sự cố →",
        go: async () => {
          state.maintenanceInitialSection = "incidents";
          await switchTab("maintenance");
        },
      };
    }
    if (
      /FIRE|SHORT_CIRCUIT|MAINTENANCE|OUT_OF_SERVICE|FAULT/i.test(kind)
    ) {
      return {
        label: "Xem bảo trì →",
        go: async () => {
          state.maintenanceInitialSection = "maintenance";
          await switchTab("maintenance");
        },
      };
    }
    if (n.sessionId || n.bookingId) {
      return {
        label: "Xem tra cứu →",
        go: async () => {
          await switchTab("sales");
        },
      };
    }
    return {
      label: "Xem bảo trì →",
      go: async () => {
        state.maintenanceInitialSection = "maintenance";
        await switchTab("maintenance");
      },
    };
  }
  if (role === "ADMIN") {
    return {
      label: allowedTabs.has("audit") ? "Xem nhật ký →" : "Xem thống kê →",
      go: async () => {
        await switchTab(allowedTabs.has("audit") ? "audit" : "analytics");
      },
    };
  }
  if (n.sessionId) {
    return {
      label: "Xem phiên sạc →",
      go: async () => {
        await switchTab("bookings");
        await viewSession(n.sessionId);
      },
    };
  }
  if (n.bookingId) {
    return {
      label: "Xem lượt đặt →",
      go: async () => {
        await switchTab("bookings");
        await viewBooking(n.bookingId);
      },
    };
  }
  return {
    label: "Xem lượt đặt →",
    go: async () => {
      await switchTab("bookings");
    },
  };
}

function renderNotifList() {
  const listEl = $("#notif-list");
  if (!listEl) return;
  if (!notifItemsCache.length) {
    listEl.replaceChildren(
      h(
        "div",
        { class: "notif-empty" },
        h("span", { class: "notif-empty-icon", "aria-hidden": "true" }, "🔔"),
        h("strong", {}, "Không có thông báo"),
        h("p", {}, "Các thông báo về sạc đầy pin, sự cố trụ sạc hoặc hóa đơn sẽ xuất hiện tại đây."),
      ),
    );
    return;
  }

  const slice = notifItemsCache.slice(0, notifVisibleCount);
  const nodes = slice.map((n) => {
    const fullText = String(n.message || "");
    const isLong = fullText.length > 150;
    let expanded = false;
    const msgEl = h("p", { class: isLong ? "notif-msg is-clamped" : "notif-msg" }, fullText);
    const readMoreBtn = isLong
      ? h(
          "button",
          {
            type: "button",
            class: "notif-more-inline",
            onclick: (ev) => {
              ev.stopPropagation();
              expanded = !expanded;
              msgEl.classList.toggle("is-clamped", !expanded);
              readMoreBtn.textContent = expanded ? "Thu gọn" : "Đọc tiếp";
            },
          },
          "Đọc tiếp",
        )
      : null;

    const dest = resolveNotifDestination(n, state.user);
    const openNotif = async () => {
      if (!n.isRead) {
        try {
          await api(`/notifications/${encodeURIComponent(n.notificationId)}/read`, {
            method: "POST",
          });
        } catch {}
        void loadNotifications();
      }
      $("#notif-drawer").hidden = true;
      $("#notif-toggle")?.setAttribute("aria-expanded", "false");
      if (dest?.go) await dest.go();
    };

    const viewBtn = h(
      "button",
      {
        type: "button",
        class: "notif-view-btn",
        onclick: (ev) => {
          ev.stopPropagation();
          void openNotif();
        },
      },
      dest?.label || "Xem →",
    );

    const delBtn = h(
      "button",
      {
        type: "button",
        class: "notif-del-btn",
        title: "Xóa thông báo",
        "aria-label": "Xóa thông báo",
        onclick: async (ev) => {
          ev.stopPropagation();
          delBtn.disabled = true;
          try {
            await api(`/notifications/${encodeURIComponent(n.notificationId)}/delete`, {
              method: "POST",
            });
            notifItemsCache = notifItemsCache.filter((x) => x.notificationId !== n.notificationId);
            const badgeEl = $("#notif-badge");
            if (!n.isRead && badgeEl) {
              const nextUnread = Math.max(0, notifItemsCache.filter((x) => !x.isRead).length);
              badgeEl.textContent = nextUnread > 99 ? "99+" : String(nextUnread);
              badgeEl.hidden = nextUnread === 0;
            }
            renderNotifList();
            void loadNotifications();
          } catch (err) {
            delBtn.disabled = false;
            showError(err);
          }
        },
      },
      "×",
    );

    return h(
      "div",
      {
        class: `notif-item sev-${n.severity || "INFO"}${n.isRead ? "" : " is-unread"}`,
        onclick: openNotif,
      },
      h(
        "div",
        { class: "notif-item-title" },
        notificationIcon(n),
        h("span", { class: "notif-title-text" }, n.title),
        delBtn,
      ),
      msgEl,
      readMoreBtn,
      h("div", { class: "notif-item-foot" }, h("time", {}, time(n.createdAt)), viewBtn),
    );
  });

  if (notifItemsCache.length > notifVisibleCount) {
    const remaining = notifItemsCache.length - notifVisibleCount;
    nodes.push(
      h(
        "button",
        {
          type: "button",
          class: "button secondary small notif-load-more",
          onclick: (ev) => {
            ev.stopPropagation();
            notifVisibleCount += 5;
            renderNotifList();
          },
        },
        `Đọc tiếp (${remaining} thông báo nữa)`,
      ),
    );
  }

  listEl.replaceChildren(...nodes);
}

async function loadNotifications() {
  const user = state.user;
  if (!user) return;
  const listEl = $("#notif-list");
  if (listEl && !listEl.childElementCount) {
    listEl.replaceChildren(
      h("div", { class: "notif-empty" }, h("p", {}, "Đang tải thông báo…")),
    );
  }
  try {
    const data = await api("/notifications?limit=40");
    if (state.user !== user) return;
    const badgeEl = $("#notif-badge");
    const unread = Number(data.unreadCount || 0);
    badgeEl.textContent = unread > 99 ? "99+" : String(unread);
    badgeEl.hidden = unread === 0;
    notifItemsCache = data.items || [];
    const currentUserId = user.id || user.username || user.role;
    if (notifInitializedUserId !== currentUserId) {
      notifInitializedUserId = currentUserId;
      notifSeenIds = new Set(notifItemsCache.map((n) => n.notificationId));
      const nowMs = Date.now();
      const urgentRecent = notifItemsCache
        .filter((n) => {
          if (n.isRead) return false;
          const ageMs = nowMs - Date.parse(n.createdAt || 0);
          if (!Number.isFinite(ageMs) || ageMs < -60000) return false;
          const urgent = n.severity === "ERROR" || n.severity === "WARNING";
          return urgent ? ageMs <= 300000 : ageMs <= 120000;
        })
        .slice(0, 2)
        .reverse();
      urgentRecent.forEach((n) => showFloatingNotif(n));
    } else {
      const freshUnread = notifItemsCache
        .filter((n) => !notifSeenIds.has(n.notificationId))
        .reverse();
      for (const n of freshUnread) {
        notifSeenIds.add(n.notificationId);
        if (!n.isRead) showFloatingNotif(n);
      }
    }
    renderNotifList();
  } catch {
    if (listEl && !notifItemsCache.length) {
      renderNotifList();
    }
  }
}
$("#notif-toggle")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const drawer = $("#notif-drawer");
  const toggle = $("#notif-toggle");
  const nextHidden = !drawer.hidden;
  drawer.hidden = nextHidden;
  toggle.setAttribute("aria-expanded", String(!nextHidden));
  if (!nextHidden) {
    positionNotifDrawer();
    void loadNotifications();
  }
});
window.addEventListener("resize", () => {
  positionNotifDrawer();
  positionNotifToastStack();
});
$("#notif-mark-all")?.addEventListener("click", async () => {
  try {
    await api("/notifications/read-all", { method: "POST" });
    await loadNotifications();
  } catch (err) {
    showError(err);
  }
});
$("#notif-clear-all")?.addEventListener("click", async () => {
  if (!notifItemsCache.length) return;
  if (!window.confirm("Xóa toàn bộ thông báo của bạn? Thao tác không thể hoàn tác.")) return;
  try {
    await api("/notifications/clear", { method: "POST", body: { all: true } });
    notifItemsCache = [];
    const badgeEl = $("#notif-badge");
    if (badgeEl) {
      badgeEl.textContent = "0";
      badgeEl.hidden = true;
    }
    renderNotifList();
    notify("Đã xóa tất cả thông báo.", "success");
    await loadNotifications();
  } catch (err) {
    showError(err);
  }
});
document.addEventListener("click", (e) => {
  const wrap = $("#notif-wrap");
  const drawer = $("#notif-drawer");
  if (
    drawer &&
    !drawer.hidden &&
    !drawer.contains(e.target) &&
    !(wrap && wrap.contains(e.target))
  ) {
    drawer.hidden = true;
    $("#notif-toggle")?.setAttribute("aria-expanded", "false");
  }
});

(async () => {
  try {
    await signInView(await api("/auth/me"));
  } catch (error) {
    if (error.status !== 401)
      $("#login-error").textContent = errorMessage(error);
  }
})();

async function viewWalkInQuote(portId, demo=false) {
  const version = openDialog("Sạc ngay · Chọn thời gian & xác nhận giá");
  try {
    const quote = await api("/ports/" + encodeURIComponent(portId) + "/walk-in-quote");
    if (version !== state.dialogVersion) return;
    const minMinutes = quote.minimumMinutes || 10;
    const startMs = Date.parse(quote.startAt);
    const maxEndMs = Date.parse(quote.maxEndAt || quote.endAt);
    const maxMinutes = Math.max(minMinutes, quote.maxMinutes ?? Math.floor((maxEndMs - startMs) / 60000));
    const presets = [15, 30, 45, 60, 90, 120];
    let selectedMinutes = [30, 15].find((m) => m <= maxMinutes) || maxMinutes;

    const endClockEl = h("strong", { class: "walkin-hero-value" });
    const endDateEl = h("span", { class: "walkin-hero-sub" });
    const durationChipEl = h("span", { class: "walkin-hero-chip" });
    const sliderPillEl = h("span", { class: "walkin-slider-pill" });
    const submitTextEl = h("span", {});
    const errorBox = h("div");

    const rangeInput = h("input", {
      type: "range",
      class: "walkin-range",
      min: String(minMinutes),
      max: String(maxMinutes),
      step: "1",
      value: String(selectedMinutes),
      disabled: maxMinutes <= minMinutes,
      "aria-label": "Kéo chọn số phút sạc dự kiến",
    });

    const presetButtons = presets.map((m) => {
      const btn = h(
        "button",
        {
          type: "button",
          class: "walkin-preset-btn",
          disabled: m > maxMinutes,
          onClick: () => applyMinutes(m),
        },
        `${m} phút`,
      );
      btn.dataset.minutes = String(m);
      return btn;
    });
    if (!presets.includes(maxMinutes)) {
      const maxBtn = h(
        "button",
        {
          type: "button",
          class: "walkin-preset-btn",
          onClick: () => applyMinutes(maxMinutes),
        },
        `Tối đa (${maxMinutes}p)`,
      );
      maxBtn.dataset.minutes = String(maxMinutes);
      presetButtons.push(maxBtn);
    }

    const submitBtn = button(
      [icon("bolt"), submitTextEl],
      async () => {
        if (!Number.isInteger(selectedMinutes) || selectedMinutes < minMinutes || selectedMinutes > maxMinutes) return;
        errorBox.replaceChildren();
        try {
          const acceptedEndAt = new Date(
            Math.min(maxEndMs, startMs + selectedMinutes * 60000),
          ).toISOString();
          const result = await api("/bookings", {
            method: "POST",
            body: {
              portId,
              mode: "NOW",
              durationMinutes: selectedMinutes,
              acceptedEndAt,
              acceptedTariffVersion: quote.tariffVersion,
            },
          });
          await viewSession(result.sessionId);
        } catch (error) {
          showError(error, errorBox);
        }
      },
      "primary walkin-submit-btn",
    );

    function renderSelection(rawValue) {
      const parsed = Math.max(minMinutes, Math.min(maxMinutes, Math.round(Number(rawValue) || minMinutes)));
      selectedMinutes = parsed;
      const pct = maxMinutes > minMinutes
        ? ((parsed - minMinutes) / (maxMinutes - minMinutes)) * 100
        : 100;
      rangeInput.style.setProperty("--fill-pct", `${pct.toFixed(2)}%`);
      sliderPillEl.textContent = `${parsed} phút`;
      durationChipEl.textContent = `${parsed} phút`;
      presetButtons.forEach((btn) => {
        const active = Number(btn.dataset.minutes) === parsed;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      });
      const projectedMs = Math.min(maxEndMs, startMs + parsed * 60000);
      const projectedIso = new Date(projectedMs).toISOString();
      endClockEl.textContent = new Intl.DateTimeFormat("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(projectedIso));
      const sameDay = localTime(Date.now()).slice(0, 10) === localTime(projectedMs).slice(0, 10);
      endDateEl.textContent = sameDay
        ? "Hôm nay"
        : new Intl.DateTimeFormat("vi-VN", {
            timeZone: "Asia/Ho_Chi_Minh",
            day: "2-digit",
            month: "2-digit",
          }).format(new Date(projectedIso));
      submitTextEl.textContent = demo
        ? `Đồng ý giá & chờ quét thẻ (${parsed} phút)`
        : `Đồng ý giá & sạc ngay (${parsed} phút)`;
    }

    function applyMinutes(minutes) {
      rangeInput.value = String(minutes);
      renderSelection(minutes);
    }

    rangeInput.addEventListener("input", () => renderSelection(rangeInput.value));
    renderSelection(selectedMinutes);

    const hero = h(
      "div",
      { class: "walkin-hero" },
      h(
        "div",
        { class: "walkin-hero-col" },
        h("span", { class: "walkin-hero-kicker" }, "Đơn giá chốt"),
        h(
          "div",
          { class: "walkin-hero-main" },
          h("strong", { class: "walkin-hero-value" }, money(quote.priceVndPerKwh)),
          h("span", { class: "walkin-hero-unit" }, "/ kWh"),
        ),
        h("span", { class: "walkin-hero-sub" }, "Tính theo điện năng thực tế"),
      ),
      h(
        "div",
        { class: "walkin-hero-col" },
        h("span", { class: "walkin-hero-kicker" }, "Dự kiến kết thúc"),
        h("div", { class: "walkin-hero-main" }, endClockEl, durationChipEl),
        endDateEl,
      ),
    );

    const midMinutes = Math.round((minMinutes + maxMinutes) / 2);
    const picker = h(
      "div",
      { class: "walkin-duration-box" },
      h(
        "div",
        { class: "walkin-duration-head" },
        h("span", { class: "walkin-duration-label" }, "Chọn thời gian sạc dự kiến"),
        h(
          "span",
          { class: "walkin-duration-cap" },
          `Tối đa ${maxMinutes} phút · đến ${clockTime(quote.maxEndAt || quote.endAt)}`,
        ),
      ),
      h("div", { class: "walkin-presets" }, ...presetButtons),
      h(
        "div",
        { class: "walkin-slider-block" },
        h(
          "div",
          { class: "walkin-slider-head" },
          h("span", { class: "walkin-slider-label" }, "Kéo thanh trượt để chỉnh từng phút"),
          sliderPillEl,
        ),
        rangeInput,
        h(
          "div",
          { class: "walkin-slider-scale" },
          h("span", {}, `${minMinutes} phút`),
          maxMinutes - minMinutes >= 20 ? h("span", {}, `${midMinutes} phút`) : null,
          h("span", {}, `${maxMinutes} phút`),
        ),
      ),
    );

    const notes = h(
      "ul",
      { class: "walkin-notes" },
      h(
        "li",
        {},
        icon("clock"),
        h(
          "span",
          {},
          "Phiên tự dừng khi hết thời gian đã chọn (kèm 5 phút bàn giao) để nhường cổng cho khách sau. Bạn vẫn có thể dừng sớm bất cứ lúc nào.",
        ),
      ),
      demo
        ? h(
            "li",
            { class: "is-rfid" },
            icon("check"),
            h(
              "span",
              {},
              "Quét thẻ RFID đã cấp cho tài khoản tại trụ trong 30 giây sau khi xác nhận giá để bắt đầu phiên sạc.",
            ),
          )
        : null,
    );

    $("#dialog-content").replaceChildren(
      h(
        "div",
        { class: "walkin-sheet" },
        hero,
        picker,
        notes,
        errorBox,
        submitBtn,
      ),
    );
  } catch(error) {
    if (version === state.dialogVersion) showError(error, $("#dialog-content"));
  }
}

let searchModeAnims = [];
function syncSearchMode(animate = false) {
  const form = $("#search-form");
  const instant = form.elements.searchMode.value === "NOW";
  const shouldAnimate =
    animate &&
    typeof form.animate === "function" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  for (const anim of searchModeAnims) anim.cancel();
  searchModeAnims = [];

  const dateLabels = ["startAt", "endAt"].map((name) =>
    form.elements[name].closest("label"),
  );
  const keepLabels = [
    form.elements.connectorType?.closest("label"),
    form.elements.radiusKm?.closest("label"),
  ].filter(Boolean);
  const hint = form.querySelector(".hint");

  const oldHeight = shouldAnimate ? form.offsetHeight : 0;
  const oldRects = shouldAnimate
    ? keepLabels.map((el) => el.getBoundingClientRect())
    : [];

  form.classList.toggle("is-instant", instant);
  for (const name of ["startAt", "endAt"]) {
    form.elements[name].closest("label").hidden = instant;
    form.elements[name].disabled = instant;
  }
  if (hint) hint.hidden = instant;

  if (!shouldAnimate) return;
  const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
  const newHeight = form.offsetHeight;

  if (oldHeight > 0 && newHeight > 0 && Math.abs(oldHeight - newHeight) > 1) {
    const prevOverflow = form.style.overflow;
    form.style.overflow = "hidden";
    const hAnim = form.animate(
      [{ height: `${oldHeight}px` }, { height: `${newHeight}px` }],
      { duration: 300, easing },
    );
    const restore = () => {
      form.style.overflow = prevOverflow;
    };
    hAnim.onfinish = restore;
    hAnim.oncancel = restore;
    searchModeAnims.push(hAnim);
  }

  keepLabels.forEach((el, idx) => {
    const oldRect = oldRects[idx];
    const newRect = el.getBoundingClientRect();
    if (!oldRect || !newRect.width) return;
    const dx = oldRect.left - newRect.left;
    const dy = oldRect.top - newRect.top;
    const sx = oldRect.width / newRect.width;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01) return;
    searchModeAnims.push(
      el.animate(
        [
          { transformOrigin: "left top", transform: `translate(${dx}px, ${dy}px) scaleX(${sx})` },
          { transformOrigin: "left top", transform: "translate(0, 0) scaleX(1)" },
        ],
        { duration: 300, easing },
      ),
    );
  });

  if (!instant) {
    for (const el of [...dateLabels, hint].filter(Boolean)) {
      searchModeAnims.push(
        el.animate(
          [
            { opacity: 0, transform: "translateY(8px) scale(0.98)" },
            { opacity: 1, transform: "translateY(0) scale(1)" },
          ],
          { duration: 280, easing },
        ),
      );
    }
  }
}
$("#search-form").elements.searchMode.addEventListener("change", () => {
  syncSearchMode(true); void searchStations();
});
syncSearchMode(false);

document.querySelectorAll("[data-charge-mode]").forEach(button => {
  button.addEventListener("click", () => {
    const select = document.querySelector('[name="searchMode"]');
    if (select.value === button.dataset.chargeMode) return;
    select.value = button.dataset.chargeMode;
    document.querySelector(".charge-mode-slider").classList.toggle("is-now", select.value === "NOW");
    document.querySelectorAll("[data-charge-mode]").forEach(b => b.setAttribute("aria-pressed", String(b === button)));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
});
