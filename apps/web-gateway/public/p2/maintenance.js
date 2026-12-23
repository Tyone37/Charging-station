import { ui, list, enc, openingFields, openingBody } from "./common.js";
export function beginChange(context, target, done = async () => {}, back = null) {
  const u = ui(context),
    { h } = u;
  const choices = [
    ["MAINTENANCE", "Bảo trì ngay"],
    ["DEACTIVATE", "Ngừng phục vụ"],
  ];
  if (target.type === "STATION")
    choices.push(["OPENING_WINDOWS", "Đổi giờ mở cửa"]);
  if (target.type === "PORT") choices.push(["PORT_SPEC", "Đổi thông số cổng"]);
  const extra = h("div", { class: "form-grid p2-full" });
  const choice = u.select("Thay đổi", "kind", choices, "MAINTENANCE");
  choice.querySelector("select").addEventListener("change", (e) => {
    extra.replaceChildren();
    if (e.target.value === "OPENING_WINDOWS")
      extra.append(...openingFields(u, target.openingWindows));
    if (e.target.value === "PORT_SPEC")
      extra.append(
        u.select(
          "Chuẩn đầu nối",
          "connectorType",
          [
            ["Type2", "Type 2"],
            ["CCS2", "CCS2"],
          ],
          target.connectorType,
        ),
        u.field("Công suất (W)", "ratedPowerW", target.ratedPowerW, {
          type: "number",
          min: 1,
          step: 1,
        }),
        u.select(
          "Nguồn mô phỏng",
          "sourceId",
          [
            ["charger-a", "Nguồn A"],
            ["charger-b", "Nguồn B"],
          ],
          target.sourceId,
        ),
        u.field("Mã thiết bị", "deviceId", target.deviceId),
      );
  });
  u.dialog(
    "Xem ảnh hưởng trước khi thay đổi",
    back ? u.actions(u.button("← Quay lại", back, "secondary small")) : null,
    u.note(
      "Lịch đủ điều kiện sẽ được hủy có lý do. Phiên đang chạy hoặc chưa rõ kết quả được giữ để xử lý.",
    ),
    u.form([choice, extra, u.reason()], "Xem ảnh hưởng", async (f) => {
      const kind = u.value(f, "kind"),
        change = { kind };
      if (kind === "OPENING_WINDOWS") change.openingWindows = openingBody(u, f);
      if (kind === "PORT_SPEC")
        for (const key of [
          "connectorType",
          "ratedPowerW",
          "sourceId",
          "deviceId",
        ])
          change[key] = u.value(f, key);
      const reason = u.value(f, "reason");
      const preview = await u.post("/operator/changes/preview", {
        target: { type: target.type, id: target.id },
        expectedVersion: target.version,
        change,
        reason,
      });
      const bookings = preview.bookings || [],
        sessions = preview.sessions || [];
      const content = h(
        "div",
        { class: "p2-list" },
        bookings.map((b) =>
          u.card(
            `${u.time(b.startAt)} đến ${u.time(b.endAt)}`,
            b.cancellable
              ? "Sẽ hủy và lưu lý do cho khách"
              : "Giữ lịch — đang có phiên hoặc lệnh cần xác minh",
          ),
        ),
        sessions.map((s) =>
          u.card(
            "Phiên cần giữ để xử lý",
            `Trạng thái ${s.status}; cổng vẫn được giữ cho tới khi có đủ chứng cứ.`,
          ),
        ),
      );
      if (!bookings.length && !sessions.length)
        content.append(u.note("Không có lịch hoặc phiên bị ảnh hưởng."));
      const confirmation = u.check(
        "Tôi xác nhận toàn bộ lịch được đánh dấu hủy ở trên",
        "confirmed",
      );
      confirmation.querySelector("input").required = true;
      u.dialog(
        "Xác nhận ảnh hưởng",
        u.actions(
          u.button(
            "← Quay lại",
            () => beginChange(context, target, done, back),
            "secondary small",
          ),
        ),
        content,
        preview.canCommit
          ? u.form([confirmation], "Áp dụng thay đổi", async () => {
              const result = await u.post("/operator/changes/commit", {
                previewId: preview.previewId,
                impactHash: preview.impactHash,
                changeHash: preview.changeHash,
                expectedVersion: target.version,
                cancelBookingIds: bookings
                  .filter((b) => b.cancellable)
                  .map((b) => b.bookingId),
                reason,
              });
              u.closeDialog();
              u.notify(
                result.maintenanceJob?.state === "DRAINING"
                  ? "Đã chặn nhận mới. Các phiên hiện có đang chờ xử lý."
                  : "Đã áp dụng thay đổi.",
              );
              await done();
            })
          : u.note(
              "Chưa thể áp dụng. Xử lý các phiên đang giữ cổng rồi xem ảnh hưởng lại.",
              true,
            ),
      );
    }),
  );
}
export async function maintenance(context) {
  const u = ui(context),
    { h, target } = u,
    records = h("div", { class: "p2-list" });
  const stationData = list(await u.api("/operator/stations"));
  const filter = u.form(
    [
      u.select(
        "Trạm",
        "stationId",
        [
          ["", "Tất cả trạm được cấp"],
          ...stationData.map((s) => [s.stationId, s.name]),
        ],
        "",
      ),
    ],
    "Lọc bảo trì",
    refresh,
  );
  target.replaceChildren(
    u.note(
      "Bắt đầu bảo trì từ mục Cấu hình trạm để chọn đúng trạm, trụ hoặc cổng.",
    ),
    filter,
    records,
  );
  const stateLabel = (state) =>
    ({
      DRAINING: "Đang chờ phiên/bàn giao",
      ACTIVE: "Đang bảo trì",
      OUT_OF_SERVICE: "Đã ngừng phục vụ",
      RESTORED: "Đã phục vụ lại",
    })[state] || state;
  const stateTone = (state) =>
    ({
      DRAINING: "is-warn",
      ACTIVE: "is-warn",
      OUT_OF_SERVICE: "is-off",
      RESTORED: "is-ok",
    })[state] || "is-muted";
  const targetTypeLabel = (type) =>
    ({ STATION: "Cấp Trạm", PILLAR: "Cấp Trụ", PORT: "Cấp Cổng" })[type] ||
    type;

  function draw(data) {
    const jobs = list(data);
    const openStationIds = new Set(
      jobs
        .filter((j) => j.target?.type === "STATION" && j.state !== "RESTORED")
        .map((j) => j.stationId),
    );
    for (const job of jobs) {
      const stationName =
        stationData.find((s) => s.stationId === job.stationId)?.name ||
        job.stationId;
      const targetName = job.target?.label || job.target?.id || "";
      const title =
        job.target?.type === "STATION"
          ? `${stationName}`
          : `${targetName} — ${stationName}`;
      const blockedByStation =
        job.target?.type !== "STATION" &&
        job.state !== "RESTORED" &&
        openStationIds.has(job.stationId);
      const card = u.card(
        title,
        `${targetTypeLabel(job.target?.type)} · Tạo lúc ${u.time(job.createdAt)}${job.restoredAt ? ` · Phục vụ lại ${u.time(job.restoredAt)}` : ""}`,
        h("p", {}, job.reason),
        blockedByStation
          ? u.note("Cần phục vụ lại hồ sơ cấp Trạm trước khi phục vụ lại mục này.", true)
          : null,
        ["ACTIVE", "OUT_OF_SERVICE"].includes(job.state)
          ? u.button(
              "Xác nhận phục vụ lại",
              () =>
                u.confirm(
                  "Phục vụ lại",
                  "Chỉ xác nhận khi đã kiểm tra thiết bị. Hệ thống vẫn yêu cầu tín hiệu mới và đủ chứng cứ bàn giao.",
                  async (reason) => {
                    await u.post(
                      `/operator/maintenance/${enc(job.jobId)}/restore`,
                      { expectedVersion: job.version, reason },
                    );
                    await refresh();
                  },
                ),
              blockedByStation ? "secondary" : "primary",
            )
          : null,
      );
      const heading = card.querySelector(".p2-record-heading");
      const tone = stateTone(job.state);
      card.classList.add(tone.replace(/^is-/, "tone-"));
      if (heading) {
        heading.append(
          h(
            "span",
            { class: `p2-status-pill ${tone}` },
            stateLabel(job.state),
          ),
        );
      }
      records.append(card);
    }
    u.more(
      records,
      data.nextCursor,
      (cursor) =>
        u.api(
          `/operator/maintenance?${new URLSearchParams({ stationId: u.value(filter, "stationId"), cursor })}`,
        ),
      draw,
    );
    if (!records.childElementCount)
      records.append(u.note("Chưa có hồ sơ bảo trì trong bộ lọc này."));
  }
  async function refresh() {
    await u.load(records, async () => {
      const data = await u.api(
        `/operator/maintenance?${new URLSearchParams({ ...(u.value(filter, "stationId") ? { stationId: u.value(filter, "stationId") } : {}) })}`,
      );
      records.replaceChildren();
      draw(data);
    });
  }
  await refresh();
}
