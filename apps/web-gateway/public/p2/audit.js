import { ui, vnDate, list } from "./common.js";
export async function audit(context) {
  const u = ui(context),
    { h, target } = u,
    records = h("div", { class: "p2-list" });
  const accountNames = new Map();
  const accountLabel = (id) => accountNames.has(id)
    ? `${accountNames.get(id)} (${id})`
    : id;
  const filter = u.form(
    [
      u.field("Từ ngày", "from", vnDate(), { type: "date" }),
      u.field("Đến ngày", "to", vnDate(), { type: "date" }),
      u.select(
        "Nguồn",
        "source",
        [
          ["", "Tất cả dịch vụ"],
          ["identity", "Tài khoản"],
          ["operations", "Vận hành"],
          ["billing", "Thu phí"],
        ],
        "",
      ),
      u.field("Tài khoản thực hiện (tùy chọn)", "actorId", "", {
        required: false,
      }),
    ],
    "Tra cứu nhật ký",
    refresh,
  );
  target.replaceChildren(filter, records);
  const query = () => {
    const from = u.vnInstant(`${u.value(filter, "from")}T00:00:00`);
    const to = new Date(
      Date.parse(u.vnInstant(`${u.value(filter, "to")}T00:00:00`)) + 86400000,
    ).toISOString();
    return {
      from,
      to,
      ...(u.value(filter, "source")
        ? { source: u.value(filter, "source") }
        : {}),
      ...(u.value(filter, "actorId")
        ? { actorId: u.value(filter, "actorId") }
        : {}),
    };
  };
  const sourceNames = {
    identity: "Tài khoản",
    operations: "Vận hành",
    billing: "Thu phí",
  };
  const actionLabels = {
    REGISTER: "Đăng ký tài khoản",
    LOGIN: "Đăng nhập hệ thống",
    LOGOUT: "Đăng xuất hệ thống",
    BOOKING_CREATED: "Tạo lượt đặt chỗ",
    BOOKING_CANCELLED: "Hủy lượt đặt chỗ",
    BOOKING_NO_SHOW_REMINDER: "Nhắc nhở nhận cổng sạc",
    BOOKING_EXPIRED: "Hết hạn / thu hồi lượt đặt chỗ",
    SESSION_STARTED: "Bắt đầu phiên sạc",
    SESSION_STOPPED: "Dừng phiên sạc",
    TARIFF_UPDATED: "Cập nhật giá sạc",
    PAYMENT_SUCCEEDED: "Thanh toán thành công",
    PAYMENT_FAILED: "Thanh toán thất bại",
    STATION_CREATED: "Tạo trạm sạc mới",
    STATION_UPDATED: "Cập nhật cấu hình trạm",
    MAINTENANCE_STARTED: "Bắt đầu bảo trì",
    MAINTENANCE_COMPLETED: "Hoàn tất bảo trì",
    INCIDENT_RESOLVED: "Xử lý sự cố vận hành",
  };
  const svgIcon = (name) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "ui-icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `./assets/icons.svg#${name}`);
    svg.append(use);
    return svg;
  };
  function auditTone(item) {
    const act = String(item.action || "").toUpperCase();
    const res = String(item.resultCode || "").toUpperCase();
    if (
      /CANCEL|FAIL|DENIED|ERROR|DISABLE|LOCK|EXPIRE|DELETE|REJECT/.test(act) ||
      /FAIL|ERROR|DENIED|REJECT/.test(res)
    ) {
      return { tone: "bad", icon: "warning" };
    }
    if (/UPDATE|TARIFF|MAINTENANCE|INCIDENT|CHANGE|RESET|STOP|RESOLVE/.test(act)) {
      return { tone: "warn", icon: "clock" };
    }
    if (item.source === "identity" || /LOGIN|LOGOUT|REGISTER|ACCOUNT|GRANT/.test(act)) {
      return { tone: "auth", icon: "user" };
    }
    return { tone: "good", icon: "bolt" };
  }
  function draw(data) {
    if (data.partial)
      records.append(
        u.note(
          `Nhật ký chưa đầy đủ. Nguồn chưa sẵn sàng: ${data.unavailableSources.join(", ")}.`,
          true,
        ),
      );
    for (const item of data.items || []) {
      const { tone, icon: iconName } = auditTone(item);
      const title = actionLabels[item.action] || item.action;
      const srcLabel = sourceNames[item.source] || item.source || "Hệ thống";
      records.append(
        h(
          "article",
          { class: `p2-record audit-card audit-tone-${tone}` },
          h(
            "div",
            { class: "audit-card-head" },
            h(
              "div",
              { class: "audit-head-left" },
              h("span", { class: "audit-icon-box", "aria-hidden": "true" }, svgIcon(iconName)),
              h(
                "div",
                { class: "audit-title-group" },
                h(
                  "div",
                  { class: "audit-title-row" },
                  h("h3", {}, title),
                  h("span", { class: "audit-action-code" }, item.action),
                ),
                h(
                  "p",
                  { class: "audit-sub" },
                  h("span", {}, u.time(item.occurredAt)),
                  h("span", { class: "audit-source-pill" }, srcLabel),
                ),
              ),
            ),
            h(
              "span",
              { class: `audit-result-badge tone-${tone}` },
              item.resultCode || "OK",
            ),
          ),
          h(
            "div",
            { class: "audit-meta-grid" },
            h(
              "div",
              { class: "audit-meta-box" },
              h("span", { class: "audit-meta-label" }, "Người thực hiện"),
              h("strong", { class: "audit-meta-val" }, accountLabel(item.actorId) || "—"),
            ),
            h(
              "div",
              { class: "audit-meta-box" },
              h("span", { class: "audit-meta-label" }, "Đối tượng"),
              h("strong", { class: "audit-meta-val" }, accountLabel(item.resourceId) || "—"),
            ),
            h(
              "div",
              { class: "audit-meta-box" },
              h("span", { class: "audit-meta-label" }, "Mã tra cứu"),
              h("strong", { class: "audit-meta-val audit-mono" }, item.correlationId || "—"),
            ),
          ),
        ),
      );
    }
    u.more(
      records,
      data.nextCursor,
      (cursor) =>
        u.api(`/admin/audit?${new URLSearchParams({ ...query(), cursor })}`),
      draw,
    );
    if (!records.childElementCount)
      records.append(u.note("Không có nhật ký phù hợp."));
  }
  async function refresh() {
    await u.load(records, async () => {
      const data = await u.api(`/admin/audit?${new URLSearchParams(query())}`);
      records.replaceChildren();
      draw(data);
    });
  }
  try {
    let cursor;
    do {
      const data = await u.api(`/admin/accounts?${new URLSearchParams(cursor ? { cursor } : {})}`);
      for (const account of list(data))
        accountNames.set(account.accountId, account.identifier);
      cursor = data.nextCursor;
    } while (cursor);
  } catch {
    // Audit records remain accessible when account lookup is unavailable.
  }
  await refresh();
}
