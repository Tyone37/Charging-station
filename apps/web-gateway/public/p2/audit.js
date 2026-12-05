import { ui, vnDate } from "./common.js";
export async function audit(context) {
  const u = ui(context),
    { h, target } = u,
    records = h("div", { class: "p2-list" });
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
  function draw(data) {
    if (data.partial)
      records.append(
        u.note(
          `Nhật ký chưa đầy đủ. Nguồn chưa sẵn sàng: ${data.unavailableSources.join(", ")}.`,
          true,
        ),
      );
    for (const item of data.items || [])
      records.append(
        u.card(
          item.action,
          `${u.time(item.occurredAt)} — ${{ identity: "Tài khoản", operations: "Vận hành", billing: "Thu phí" }[item.source]}`,
          u.details([
            ["Người thực hiện", item.actorId],
            ["Đối tượng", item.resourceId],
            ["Kết quả", item.resultCode],
            ["Mã tra cứu", item.correlationId],
          ]),
        ),
      );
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
  await refresh();
}
