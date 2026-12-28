import { ui, list, vnDate } from "./common.js";
export async function collections(context) {
  const u = ui(context),
    { h, target } = u,
    results = h("div", { class: "p2-list" });
  const stations = list(await u.api("/operator/stations"));
  const filter = u.form(
    [
      u.field("Từ ngày (Việt Nam)", "from", vnDate(), { type: "date" }),
      u.field("Đến ngày (Việt Nam)", "to", vnDate(), { type: "date" }),
      u.select(
        "Trạm",
        "stationId",
        [
          ["", "Tất cả trạm được cấp"],
          ...stations.map((s) => [s.stationId, s.name]),
        ],
        "",
      ),
    ],
    "Xem tổng đã thu",
    refresh,
  );
  target.replaceChildren(filter, results);
  async function refresh() {
    await u.load(results, async () => {
      const query = {
        from: u.value(filter, "from"),
        to: u.value(filter, "to"),
      };
      if (u.value(filter, "stationId"))
        query.stationId = u.value(filter, "stationId");
      const data = await u.api(
        `/operator/collections/summary?${new URLSearchParams(query)}`,
      );
      results.replaceChildren(
        u.card(
          data.complete
            ? "Tổng tiền đã thu"
            : "Tổng phần dữ liệu đã xác định ngày",
          `${query.from} đến ${query.to} — giờ Việt Nam`,
          h("p", { class: "p2-total" }, u.money(data.totalVnd)),
          h("p", {}, `${data.collectionCount} khoản thu thành công`),
        ),
      );
      if (!data.complete)
        results.append(
          u.note(
            `Có ${data.legacyUnknownCount} khoản thu cũ chưa xác định được ngày ghi nhận. Báo cáo này chưa đầy đủ.`,
            true,
          ),
        );
      for (const group of data.groups || [])
        results.append(
          u.card(
            stations.find((s) => s.stationId === group.stationId)?.name ||
              group.stationId,
            `${group.date} — ${group.collectionCount} khoản thu`,
            h("strong", {}, u.money(group.totalVnd)),
          ),
        );
      if (!data.groups?.length)
        results.append(
          u.note("Không có khoản thu đã xác định ngày trong khoảng được chọn."),
        );
    });
  }
  await refresh();
}
