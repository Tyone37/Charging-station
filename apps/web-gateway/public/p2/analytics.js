import { ui } from "./common.js";
import { renderPagination } from "../pagination.js";

export async function analytics(context) {
  const u = ui(context);
  const { h, target } = u;

  const kpiWrap = h("div", { class: "kpi-grid" });
  const stationListWrap = h("div", { class: "p2-list" });
  const stationPager = h("div", { class: "pager-wrap", hidden: "" });
  const details = h("p", { class: "muted" });
  const pct = v => v == null ? "—" : v > 0 && v < 0.01 ? "< 0,01%" :
    v.toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + "%";

  target.replaceChildren(
    u.actions(u.button("Làm mới thống kê", refresh, "secondary")),
    details,
    kpiWrap,
    h("h2", { style: "margin:10px 0 12px" }, "Mức sử dụng theo trạm"),
    stationListWrap,
    stationPager,
  );

  function kpiBox(label, value, sub, tone = "") {
    return h(
      "div",
      { class: `kpi-card ${tone}` },
      h("div", { class: "kpi-label" }, label),
      h("div", { class: "kpi-value" }, value),
      h("div", { class: "kpi-sub" }, sub),
    );
  }

  async function refresh() {
    details.replaceChildren();
    kpiWrap.replaceChildren();
    stationPager.hidden = true;
    await u.load(stationListWrap, async () => {
      const data = await u.api("/operator/analytics/utilization");
      const s = data.summary || {};
      const cachedStations = data.stations;
      const time = new Date(data.generatedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
      details.textContent = "Cập nhật " + time + " (giờ Việt Nam). Trong 7 ngày gần nhất, các trạm sử dụng " +
        pct(s.avgUtilizationPct) + " tổng thời gian mở cửa của các cổng theo lịch hiện tại. " +
        "Lượt đặt hợp lệ, giờ bắt đầu được đặt nhiều nhất, phiên sạc và điện năng đã chốt là số liệu lũy kế." +
        (s.unclassifiedCount ? " Chưa đủ dữ liệu công suất cho " + s.unclassifiedCount + " trạm." : "");

      kpiWrap.replaceChildren(
        kpiBox(
          "Trạm tải cao",
          String(s.overloadedCount || 0),
          "Từ 70% hoặc có ít nhất 2 lượt chờ",
          "tone-bad",
        ),
        kpiBox(
          "Trạm ổn định",
          String(s.balancedCount || 0),
          "Từ 20% đến dưới 70% và dưới 2 lượt chờ",
          "tone-good",
        ),
        kpiBox(
          "Trạm tải thấp",
          String(s.underutilizedCount || 0),
          "Dưới 20% và dưới 2 lượt chờ",
          "tone-muted",
        ),
        kpiBox(
          "Đang chờ",
          String(s.totalWaitlist || 0),
          `Trên ${s.totalStations || 0} trạm đang quản lý`,
          "tone-warn",
        ),
      );

      if (!cachedStations.length) {
        stationPager.replaceChildren();
        stationPager.hidden = true;
        stationListWrap.replaceChildren(
          u.note("Chưa có dữ liệu trạm để thống kê."),
        );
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
              h("span", { class: "p2-spec-chip" }, `Đặt hợp lệ: ${st.totalBookings}`),
              h("span", { class: "p2-spec-chip" }, `Hoàn tất: ${st.completedSessions}`),
              h("span", { class: "p2-spec-chip" }, `Gián đoạn: ${st.interruptedSessions}`),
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
