import { ui, list, enc } from "./common.js";
import { cardFace } from "../my-card.js?v=8";

const FILTER_OPTIONS = [
  ["ALL", "Tất cả"],
  ["ACTIVE", "Đang hoạt động"],
  ["PENDING_ACTIVATION","Chờ kích hoạt"],
  ["LOCKED","Khách tạm khóa"],
  ["LOST","Đã báo mất"],
  ["DISABLED", "Đã vô hiệu hóa"],
  ["NONE", "Chưa cấp thẻ"],
];

function cardStatusOf(card) {
  if (!card) return "NONE";
  return card.status;
}

function statusMeta(status) {
  if(["PENDING_ACTIVATION","LOCKED","LOST"].includes(status))
    return {label:FILTER_OPTIONS.find(([id])=>id===status)[1],tone:"tone-warn",pill:"is-warn"};
  if (status === "ACTIVE") return { label: "Đang hoạt động", tone: "tone-ok", pill: "is-ok" };
  if (status === "DISABLED") return { label: "Đã vô hiệu hóa", tone: "tone-off", pill: "is-off" };
  return { label: "Chưa cấp thẻ", tone: "tone-muted", pill: "is-muted" };
}

function formatTime(u, value) {
  if (!value) return "Chưa ghi nhận";
  try {
    return u.time(value);
  } catch {
    return String(value);
  }
}

export async function rfidCards(context) {
  const u = ui(context);
  const { target, h } = u;
  target.replaceChildren();

  let customers = [];
  let cardsByCustomer = new Map();
  let reader = null;
  let activePairing = null;
  let filterStatus = "ALL";
  let searchText = "";
  let lastDigest = "";
  let pairTimer = null;
  let pairPoll = null;
  let pairClosing = false;

  const readerHost = h("div", { class: "rfid-reader-host" });
  const summaryHost = h("div", { class: "rfid-summary" });
  const searchInput = h("input", {
    type: "text",
    inputmode: "search",
    class: "rfid-search-input",
    placeholder: "Tìm theo tên tài khoản khách hàng…",
    "aria-label": "Tìm tài khoản khách hàng",
  });
  const filterBar = h("div", { class: "rfid-filter-pills", role: "tablist", "aria-label": "Lọc trạng thái thẻ" });
  const listHost = h("div", { class: "p2-list rfid-list" });
  const statusHint = h("p", { class: "muted rfid-hint", role: "status" });

  const refreshBtn = u.button("Làm mới", () => refresh(false), "secondary small");
  refreshBtn.type = "button";

  const clearBtn = h(
    "button",
    {
      type: "button",
      class: "rfid-search-clear",
      "aria-label": "Xóa từ khóa tìm kiếm",
      hidden: true,
    },
    "×",
  );
  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    searchText = "";
    clearBtn.hidden = true;
    renderList();
    searchInput.focus();
  });
  searchInput.addEventListener("input", () => {
    searchText = searchInput.value.trim().toLowerCase();
    clearBtn.hidden = !searchText;
    renderList();
  });

  const toolbar = h(
    "div",
    { class: "rfid-toolbar" },
    h("div", { class: "rfid-search-wrap" }, searchInput, clearBtn),
    filterBar,
    refreshBtn,
  );

  const inbox=h("section",{class:"rfid-requests"});
  let requests=[], lostCards=[];
  function confirmReset({lossId,cardMask}) {
    u.dialog("Reset thẻ đã báo mất?",
      u.note("Chỉ xác nhận khi đã tìm lại thẻ "+cardMask+". Thẻ sẽ được gỡ khỏi danh sách chặn và hủy liên kết cũ. Cần quét cấp lại và kích hoạt bằng mật khẩu trước khi sạc."),
      h("div",{class:"p2-actions"},
        u.button("Hủy",()=>u.closeDialog(),"secondary"),
        u.button("Reset thẻ",async()=>{
          await u.post("/admin/rfid/reset-lost",{lossId,cardMask});
          u.closeDialog();
          u.notify("Đã reset thẻ. Chọn Cấp thẻ ở tài khoản cần dùng rồi quét lại.");
          await refresh(false);
        },"danger")));
  }
  target.append(readerHost, inbox, summaryHost, toolbar, statusHint, listHost);
  function renderRequests(){
    context.setTabBadge?.("rfid",requests.length);
    inbox.replaceChildren();
    if(lostCards.length)inbox.append(h("h3",{},"Thẻ đã báo mất · "+lostCards.length));
    for(const loss of lostCards){
      const owner=customers.find(a=>a.accountId===loss.customerId);
      inbox.append(h("article",{class:"rfid-request"},
        h("div",{},h("strong",{},"Thẻ "+loss.cardMask+" · "+(owner?.identifier || loss.customerId || "Đã hủy liên kết")),
          h("small",{},"Đã chặn · "+formatTime(u,loss.reportedAt))),
        u.button("Reset thẻ",()=>confirmReset(loss),"danger")));
    }
    if(!requests.length)return;
    inbox.append(h("h3",{},"Yêu cầu thẻ · "+requests.length));
    for(const request of requests){
      const acc=customers.find(a=>a.accountId===request.customerId);
      const mode=cardsByCustomer.has(request.customerId)?"REPLACE":"ASSIGN";
      const scan=u.button("Quét thẻ mới",()=>startPair(acc,mode),"primary");
      scan.disabled=!acc?.active || !canPairNow() || activePairing?.state==="WAITING";
      inbox.append(h("article",{class:"rfid-request"},h("div",{},h("strong",{},(request.requestType==="LOST"?"Báo mất · Cấp lại":"Mở thẻ")+" · "+(acc?.identifier||request.customerId)),
        h("small",{},formatTime(u,request.requestedAt)+" · "+request.customerId)),scan));
    }
  }

  function renderFilters() {
    filterBar.replaceChildren(
      ...FILTER_OPTIONS.map(([key, label]) => {
        const btn = h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(filterStatus === key),
            class: `rfid-filter-pill${filterStatus === key ? " active" : ""}`,
          },
          label,
        );
        btn.addEventListener("click", () => {
          filterStatus = key;
          renderFilters();
          renderList();
        });
        return btn;
      }),
    );
  }

  function renderReader() {
    if (!reader) {
      readerHost.replaceChildren(
        h(
          "article",
          { class: "state-card tone-muted rfid-reader-card" },
          h(
            "div",
            { class: "rfid-reader-head" },
            h(
              "div",
              {},
              h("p", { class: "rfid-kicker" }, "Đầu đọc thẻ vật lý"),
              h("h3", {}, "Chưa cấu hình trụ demo ESP32-S3"),
              h("p", { class: "muted" }, "Không tìm thấy cổng sạc sử dụng nguồn esp-demo."),
            ),
            h("span", { class: "rfid-pill is-muted" }, "Chưa kết nối"),
          ),
        ),
      );
      return;
    }

    let tone = "tone-ok";
    let pillClass = "is-ok";
    let pillLabel = "Sẵn sàng ghép thẻ";
    let detail = "Có thể quét thẻ mới để cấp hoặc đổi thẻ ngay tại trụ.";

    if (reader.alarm) {
      tone = "tone-off";
      pillClass = "is-off";
      pillLabel = "Cảnh báo an toàn";
      detail = "Cảm biến lửa/chập đang kích hoạt. Xử lý an toàn trước khi ghép thẻ.";
    } else if (!reader.online) {
      tone = "tone-off";
      pillClass = "is-off";
      pillLabel = "Mất kết nối";
      detail = "Đầu đọc ESP32-S3 chưa gửi tín hiệu trong 30 giây gần đây.";
    } else if (reader.busy) {
      tone = "tone-warn";
      pillClass = "is-warn";
      pillLabel = "Đang có phiên sạc";
      detail = "Cổng đang bận phục vụ khách. Đợi phiên sạc kết thúc để ghép thẻ.";
    } else if (activePairing?.state === "WAITING" && activePairing.remainingMs > 0) {
      tone = "tone-warn";
      pillClass = "is-warn";
      pillLabel = "Đang chờ quét thẻ";
      detail = "Đầu đọc đang mở chế độ nhận thẻ mới từ màn hình quản trị.";
    } else if (reader.serviceStatus && reader.serviceStatus !== "AVAILABLE") {
      tone = "tone-warn";
      pillClass = "is-warn";
      pillLabel = "Sẵn sàng (Trụ đang bảo trì)";
      detail = "Vẫn có thể quét cấp/đổi thẻ RFID ngay cả khi trụ đang tạm ngừng hoặc bảo trì.";
    }

    readerHost.replaceChildren(
      h(
        "article",
        { class: `state-card ${tone} rfid-reader-card` },
        h(
          "div",
          { class: "rfid-reader-head" },
          h(
            "div",
            {},
            h("p", { class: "rfid-kicker" }, "Đầu đọc thẻ ESP32-S3"),
            h("h3", {}, `${reader.label || reader.portId} · ${reader.stationName || "Trạm demo"}`),
            h("p", { class: "muted" }, detail),
          ),
          h("span", { class: `rfid-pill ${pillClass}` }, pillLabel),
        ),
        h(
          "div",
          { class: "rfid-reader-meta" },
          h("span", {}, `Thiết bị: ${reader.deviceId || "—"}`),
          h("span", {}, `Tín hiệu cuối: ${formatTime(u, reader.lastSignalAt)}`),
        ),
      ),
    );
  }

  function renderSummary() {
    let activeCount = 0;
    let disabledCount = 0;
    let noneCount = 0;
    for (const acc of customers) {
      const st = cardStatusOf(cardsByCustomer.get(acc.accountId));
      if (st === "ACTIVE") activeCount++;
      else if (st !== "NONE") disabledCount++;
      else noneCount++;
    }
    const items = [
      ["Tổng khách hàng", customers.length, "is-neutral"],
      ["Thẻ đang hoạt động", activeCount, "is-ok"],
      ["Chưa hoạt động", disabledCount, "is-off"],
      ["Chưa cấp thẻ", noneCount, "is-muted"],
    ];
    summaryHost.replaceChildren(
      ...items.map(([label, count, cls]) =>
        h(
          "div",
          { class: `rfid-kpi ${cls}` },
          h("span", { class: "rfid-kpi-label" }, label),
          h("strong", { class: "rfid-kpi-value" }, String(count)),
        ),
      ),
    );
  }

  function canPairNow() {
    return Boolean(reader && !reader.busy && !reader.alarm);
  }

  function pairDisabledHint() {
    if (!reader) return "Chưa có đầu đọc ESP32-S3.";
    if (reader.alarm) return "Cảm biến an toàn đang kích hoạt.";
    if (reader.busy) return "Cổng đang có phiên sạc.";
    return null;
  }

  function renderList() {
    const rows = customers
      .map((acc) => {
        const card = cardsByCustomer.get(acc.accountId) || null;
        const st = cardStatusOf(card);
        return { acc, card, st };
      })
      .filter(({ acc, st }) => {
        if (filterStatus !== "ALL" && st !== filterStatus) return false;
        if (searchText && !`${acc.identifier || ""} ${acc.accountId || ""}`.toLowerCase().includes(searchText)) return false;
        return true;
      })
      .sort((a, b) => {
        const order = { PENDING_ACTIVATION:0, LOST:1, LOCKED:2, ACTIVE:3, DISABLED:4, NONE:5 };
        if (order[a.st] !== order[b.st]) return order[a.st] - order[b.st];
        return String(a.acc.identifier || "").localeCompare(String(b.acc.identifier || ""), "vi");
      });

    if (!rows.length) {
      statusHint.textContent = "Không có tài khoản khách hàng phù hợp với bộ lọc.";
      listHost.replaceChildren(u.note("Chưa có tài khoản khách hàng phù hợp."));
      return;
    }

    statusHint.textContent = `Hiển thị ${rows.length} / ${customers.length} tài khoản khách hàng · tự động cập nhật nền.`;
    const blockedReason = pairDisabledHint();

    listHost.replaceChildren(
      ...rows.map(({ acc, card, st }) => {
        const meta = statusMeta(st);
        const actions = [];

        if (st === "NONE") {
          const btn = u.button("Cấp thẻ (Quét mới)", () => startPair(acc, "ASSIGN"), "primary");
          if (!canPairNow()) {
            btn.disabled = true;
            btn.title = blockedReason || "";
          }
          actions.push(btn);
        } else if (st === "ACTIVE") {
          const replaceBtn = u.button("Đổi thẻ (Quét mới)", () => confirmReplace(acc), "secondary");
          if (!canPairNow()) {
            replaceBtn.disabled = true;
            replaceBtn.title = blockedReason || "";
          }
          const disableBtn = u.button("Vô hiệu hóa", () => confirmDisable(acc), "danger");
          actions.push(replaceBtn, disableBtn);
        } else {
          const enableBtn = u.button("Kích hoạt lại", () => confirmEnable(acc), "primary");
          const replaceBtn = u.button("Đổi thẻ (Quét mới)", () => confirmReplace(acc), "secondary");
          if (!canPairNow()) {
            replaceBtn.disabled = true;
            replaceBtn.title = blockedReason || "";
          }
          if(st==="DISABLED")actions.push(enableBtn);
          actions.push(replaceBtn);
        }
        if (card) actions.push(u.button("Hủy liên kết", () => confirmUnlink(acc, card), "danger"));

        const metaLines = [
          h(
            "div",
            { class: "rfid-meta-chip" },
            h("span", { class: "rfid-meta-k" }, "MÃ THẺ"),
            h("strong", {}, card ? `Thẻ ${card.cardMask}` : "Chưa gắn thẻ"),
          ),
          h(
            "div",
            { class: "rfid-meta-chip" },
            h("span", { class: "rfid-meta-k" }, "TÀI KHOẢN"),
            h("strong", {}, acc.active ? "Đang hoạt động" : "Đã khóa"),
          ),
          h(
            "div",
            { class: "rfid-meta-chip" },
            h("span", { class: "rfid-meta-k" }, "CẬP NHẬT"),
            h("strong", {}, card?.updatedAt ? formatTime(u, card.updatedAt) : "—"),
          ),
        ];

        return h(
          "article",
          { class: `state-card ${meta.tone} rfid-card` },
          h(
            "div",
            { class: "rfid-card-head" },
            h(
              "div",
              { class: "rfid-card-title" },
              h("h3", {}, acc.identifier),
              h("span", { class: "rfid-id-pill" }, acc.accountId),
            ),
            h("span", { class: `rfid-pill ${meta.pill}` }, meta.label),
          ),
          h("div", { class: "rfid-card-meta" }, ...metaLines),
          card?.disabledReason
            ? h("p", { class: "rfid-reason-note" }, `Lý do vô hiệu hóa: ${card.disabledReason}`)
            : null,
          h("div", { class: "p2-actions rfid-card-actions" }, ...actions),
        );
      }),
    );
  }

  function confirmDisable(acc) {
    u.confirm(
      `Vô hiệu hóa thẻ · ${acc.identifier}`,
      "Thẻ RFID hiện tại sẽ bị từ chối khi quét tại trụ và tài khoản không thể bắt đầu phiên sạc mới cho tới khi kích hoạt lại hoặc đổi thẻ.",
      async (reason) => {
        await u.post(`/admin/rfid/cards/${enc(acc.accountId)}/disable`, { reason });
        await refresh(false);
      },
      "Mất thẻ hoặc tạm khóa theo yêu cầu",
    );
  }

  function confirmUnlink(acc, { cardMask, updatedAt }) {
    u.dialog(
      `Hủy liên kết thẻ · ${acc.identifier}`,
      u.note(`Thẻ ${cardMask} sẽ ngừng dùng cho ${acc.identifier}. Bạn có thể quét lại thẻ để cấp cho tài khoản khác.`),
      h("div", { class: "p2-actions" },
        u.button("Giữ liên kết", () => u.closeDialog(), "secondary"),
        u.button("Hủy liên kết", async () => {
          await u.post(`/admin/rfid/cards/${enc(acc.accountId)}/unlink`, { cardMask, updatedAt });
          u.closeDialog();
          u.notify("Đã hủy liên kết. Chọn Cấp thẻ ở tài khoản mới để quét lại thẻ.");
          await refresh(false);
        }, "danger"),
      ),
    );
  }

  function confirmEnable(acc) {
    u.dialog(
      `Kích hoạt lại thẻ · ${acc.identifier}`,
      u.note("Thẻ RFID hiện tại sẽ được mở lại để quét và sạc bình thường tại trụ."),
      h(
        "div",
        { class: "p2-actions" },
        u.button("Hủy", () => u.closeDialog(), "secondary"),
        u.button(
          "Xác nhận kích hoạt",
          async () => {
            await u.post(`/admin/rfid/cards/${enc(acc.accountId)}/enable`, {});
            u.closeDialog();
            u.notify("Đã kích hoạt lại thẻ RFID.");
            await refresh(false);
          },
          "primary",
        ),
      ),
    );
  }

  function confirmReplace(acc) {
    const card = cardsByCustomer.get(acc.accountId);
    u.dialog(
      `Đổi thẻ RFID · ${acc.identifier}`,
      u.note(
        `Thẻ cũ (${card ? `Thẻ ${card.cardMask}` : "hiện tại"}) sẽ bị thay thế ngay khi bạn quét thẻ mới lên đầu đọc ESP32-S3.`,
        true,
      ),
      h(
        "div",
        { class: "p2-actions" },
        u.button("Hủy", () => u.closeDialog(), "secondary"),
        u.button(
          "Bắt đầu quét thẻ mới",
          () => startPair(acc, "REPLACE"),
          "primary",
        ),
      ),
    );
  }

  function stopPairTimers() {
    clearInterval(pairTimer);
    clearInterval(pairPoll);
    pairTimer = null;
    pairPoll = null;
  }

  async function cancelRemotePair() {
    if (pairClosing) return;
    pairClosing = true;
    try {
      await u.post("/admin/rfid/pair/cancel", {});
    } catch {
      // ignore cancellation errors on close
    } finally {
      pairClosing = false;
    }
  }

  async function startPair(acc, mode) {
    stopPairTimers();
    u.dialog(
      `${mode === "REPLACE" ? "Đổi thẻ RFID" : "Cấp thẻ RFID"} · ${acc.identifier}`,
      u.note("Đang gửi lệnh chờ quét thẻ tới đầu đọc ESP32-S3…"),
    );

    let pairInfo;
    try {
      const res = await u.post("/admin/rfid/pair", {
        customerId: acc.accountId,
        mode,
        portId: reader?.portId,
      });
      pairInfo = res.pairing;
    } catch (error) {
      u.showError(error, u.dialogContent());
      return;
    }

    const countdownEl = h("div", { class: "rfid-countdown" }, "60 giây");
    const statusTextEl = h(
      "p",
      { class: "rfid-pair-status" },
      "Đưa thẻ RFID mới lại gần đầu đọc trên trụ ESP32-S3…",
    );
    const pairIcon = cardFace(h,requests.find(r=>r.customerId===acc.accountId)?.design || cardsByCustomer.get(acc.accountId)?.design || 1);
    const cancelBtn = u.button("Hủy chờ quét", async () => {
      stopPairTimers();
      await cancelRemotePair();
      u.closeDialog();
      await refresh(false);
    }, "danger");
    const box = h(
      "div",
      { class: "rfid-pair-box" },
      pairIcon,
      h("h3", {}, mode === "REPLACE" ? "Chờ quét thẻ mới thay thế" : "Chờ quét thẻ để cấp mới"),
      countdownEl,
      statusTextEl,
      h(
        "p",
        { class: "muted rfid-pair-hint" },
        "Màn hình LCD tại trụ sẽ hiển thị thông báo chờ quét. Hệ thống tự mã hóa HMAC-SHA256 và không lưu UID thô.",
      ),
      h("div", { class: "p2-actions rfid-pair-actions" }, cancelBtn),
    );
    u.dialogContent().replaceChildren(box);

    const startedAt = Date.now();
    const totalMs = pairInfo?.remainingMs || 60000;
    const deadlineMs = startedAt + totalMs;
    let settled = false;

    const showResult = (kind, title, message, retryLabel = null) => {
      settled = true;
      stopPairTimers();
      const cls = kind === "ok" ? "tone-ok" : kind === "warn" ? "tone-warn" : "tone-off";
      box.className = `rfid-pair-box state-card ${cls}`;
      const buttons = [];
      if (retryLabel) {
        buttons.push(u.button(retryLabel, () => startPair(acc, mode), "primary"));
      }
      buttons.push(
        u.button(
          "Đóng",
          () => {
            u.closeDialog();
            void refresh(false);
          },
          retryLabel ? "secondary" : "primary",
        ),
      );
      box.replaceChildren(
        h("h3", {}, title),
        h("p", { class: "rfid-pair-status" }, message),
        h("div", { class: "p2-actions rfid-pair-actions" }, ...buttons),
      );
      void refresh(false);
    };

    pairTimer = setInterval(() => {
      if (!box.isConnected) {
        stopPairTimers();
        if (!settled) void cancelRemotePair();
        return;
      }
      const leftSec = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      countdownEl.textContent = `${leftSec} giây`;
      if (leftSec <= 0 && !settled) {
        showResult(
          "warn",
          "Hết thời gian chờ quét",
          "Chưa nhận được thẻ RFID trong 60 giây. Thẻ cũ (nếu có) vẫn được giữ nguyên.",
          "Thử quét lại",
        );
      }
    }, 500);

    pairPoll = setInterval(async () => {
      if (!box.isConnected || settled) {
        if (!box.isConnected) stopPairTimers();
        return;
      }
      try {
        const data = await u.api("/admin/rfid/cards");
        const p = data.pairing;
        if (!p || p.customerId !== acc.accountId) return;
        if (p.state === "PAIRED") {
          u.notify("Đã ghép thẻ RFID thành công!");
          showResult(
            "ok",
            "Đã ghép thẻ RFID thành công!",
            `Đã thông báo cho ${acc.identifier}. Khách cần kích hoạt trong Thẻ của tôi trước khi sử dụng.`,
          );
        } else if (p.state === "CONFLICT") {
          showResult(
            "off",
            "Thẻ đã được dùng",
            p.message || "Thẻ này đang gắn cho tài khoản khác. Vui lòng quét thẻ khác.",
            "Quét thẻ khác",
          );
        } else if (p.state === "EXPIRED") {
          showResult(
            "warn",
            "Hết thời gian chờ quét",
            p.message || "Đã hết thời gian chờ quét thẻ. Vui lòng thử lại.",
            "Thử quét lại",
          );
        } else if (p.state === "CANCELLED") {
          showResult(
            "warn",
            "Đã hủy chờ quét",
            "Phiên chờ quét thẻ đã bị hủy.",
            "Thử lại",
          );
        }
      } catch {
        // retry on next tick
      }
    }, 1500);
  }

  async function allCustomers() {
    const items = [];
    const seen = new Set();
    let cursor;
    do {
      const data = await u.api(
        `/admin/accounts?${new URLSearchParams({ role: "CUSTOMER", limit: 50, ...(cursor ? { cursor } : {}) })}`,
      );
      items.push(...list(data));
      cursor = data.nextCursor;
      if (cursor && seen.has(cursor)) break;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return items;
  }

  async function refresh(silent = false) {
    try {
      if (!silent) {
        statusHint.textContent = "Đang tải danh sách thẻ RFID…";
      }
      const [custList, rfidData, queue] = await Promise.all([
        allCustomers(),
        u.api("/admin/rfid/cards"),
        u.api("/admin/rfid/requests"),
      ]);
      const digest = JSON.stringify({
        requests:queue.items,lost:queue.lost,
        c: custList.map((a) => [a.accountId, a.identifier, a.active]),
        k: (rfidData.cards || []).map((k) => [k.customerId, k.status, k.cardMask, k.updatedAt, k.disabledReason]),
        r: rfidData.reader
          ? [rfidData.reader.portId, rfidData.reader.online, rfidData.reader.busy, rfidData.reader.alarm, rfidData.reader.serviceStatus, formatTime(u,rfidData.reader.lastSignalAt)]
          : null,
        p: rfidData.pairing ? [rfidData.pairing.state, rfidData.pairing.customerId] : null,
      });
      if (silent && digest === lastDigest) return;
      lastDigest = digest;

      customers = custList;
      cardsByCustomer = new Map((rfidData.cards || []).map((k) => [k.customerId, k]));
      reader = rfidData.reader || null;
      activePairing = rfidData.pairing || null;

      requests=queue.items;
      lostCards=queue.lost || [];
      renderRequests();
      renderReader();
      renderSummary();
      renderList();
    } catch (error) {
      if (!silent) u.showError(error, listHost);
    }
  }

  renderFilters();
  await refresh(false);

  const liveInterval = setInterval(() => {
    if (!target.isConnected) {
      clearInterval(liveInterval);
      stopPairTimers();
      return;
    }
    if (document.hidden || target.closest("[hidden]")) return;
    if (document.querySelector("#detail-dialog")?.open) return;
    void refresh(true);
  }, 5000);
}
