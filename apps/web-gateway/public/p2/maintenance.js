import { ui, list, enc, openingFields, openingBody } from "./common.js";
import { incidents } from "./incidents.js?v=3";

function renderImpactSummary(u, h, bookings, sessions) {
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
    content.append(u.note("Không có lịch đặt hoặc phiên nào bị ảnh hưởng."));
  return content;
}

export async function quickStatusAction(
  context,
  target,
  mode,
  done = async () => {},
  back = null,
) {
  const u = ui(context),
    { h } = u;
  const isDeactivate = mode === "DEACTIVATE";
  const label = isDeactivate ? "Vô hiệu hóa" : "Bảo trì";
  const defaultReason = isDeactivate
    ? "Vô hiệu hóa thiết bị"
    : "Bảo trì thiết bị";
  const targetTitle = target.label ? ` · ${target.label}` : "";

  u.dialog(
    `${label}${targetTitle}`,
    back ? u.actions(u.button("← Quay lại", back, "secondary small")) : null,
    h("p", { role: "status", class: "muted" }, "Đang kiểm tra ảnh hưởng…"),
  );

  let preview;
  try {
    preview = await u.post("/operator/changes/preview", {
      target: { type: target.type, id: target.id },
      expectedVersion: target.version,
      change: { kind: mode },
      reason: defaultReason,
    });
  } catch (error) {
    const errBox = h("div", { role: "alert" });
    u.showError(error, errBox);
    u.dialog(
      `${label}${targetTitle}`,
      back ? u.actions(u.button("← Quay lại", back, "secondary small")) : null,
      errBox,
    );
    return;
  }

  const bookings = preview.bookings || [],
    sessions = preview.sessions || [],
    cancellable = bookings.filter((b) => b.cancellable);

  const fields = [u.reason(defaultReason)];
  if (cancellable.length) {
    const confirmation = u.check(
      `Tôi xác nhận hủy ${cancellable.length} lịch đặt ở trên`,
      "confirmed",
    );
    confirmation.querySelector("input").required = true;
    fields.push(confirmation);
  }

  const submitLabel = cancellable.length
    ? `Xác nhận ${label.toLowerCase()} & hủy ${cancellable.length} lịch`
    : `Xác nhận ${label.toLowerCase()}`;

  u.dialog(
    `${label}${targetTitle}`,
    back ? u.actions(u.button("← Quay lại", back, "secondary small")) : null,
    renderImpactSummary(u, h, bookings, sessions),
    preview.canCommit
      ? u.form(fields, submitLabel, async (f) => {
          const reason = u.value(f, "reason") || defaultReason;
          const result = await u.post("/operator/changes/commit", {
            previewId: preview.previewId,
            impactHash: preview.impactHash,
            changeHash: preview.changeHash,
            expectedVersion: target.version,
            cancelBookingIds: cancellable.map((b) => b.bookingId),
            reason,
          });
          u.closeDialog();
          u.notify(
            result.maintenanceJob?.state === "DRAINING"
              ? "Đã chặn nhận mới. Các phiên hiện có đang chờ xử lý."
              : isDeactivate
                ? "Đã vô hiệu hóa thiết bị."
                : "Đã kích hoạt bảo trì.",
            "success",
          );
          await done();
        })
      : u.note(
          "Chưa thể áp dụng. Xử lý các phiên đang giữ cổng rồi thử lại.",
          true,
        ),
  );
}

export function beginChange(context, target, done = async () => {}, back = null) {
  const u = ui(context),
    { h } = u;
  const alreadyBlocked = Boolean(target.hasOpenJob || target.parentBlocked);
  const onlyConfig = Boolean(target.onlyConfig);
  const choices = [];
  if (!alreadyBlocked && !onlyConfig) {
    choices.push(
      ["MAINTENANCE", "Bảo trì ngay"],
      ["DEACTIVATE", "Vô hiệu hóa (Ngừng phục vụ)"],
    );
  }
  if (target.type === "STATION")
    choices.push(["OPENING_WINDOWS", "Đổi giờ mở cửa"]);
  if (target.type === "PORT") choices.push(["PORT_SPEC", "Đổi thông số cổng"]);
  if (!choices.length) {
    u.dialog(
      "Thiết bị đang bị tạm ngừng",
      back ? u.actions(u.button("← Quay lại", back, "secondary small")) : null,
      u.note(
        target.parentBlocked
          ? "Cấp trên (Trạm hoặc Trụ) đang trong trạng thái bảo trì/ngừng phục vụ. Hãy phục vụ lại cấp trên trước để tránh khóa chồng trạng thái."
          : "Thiết bị này đã có hồ sơ bảo trì/ngừng phục vụ đang mở. Hãy dùng nút 'Phục vụ lại' trước khi tạo thay đổi mới.",
        true,
      ),
    );
    return;
  }
  const extra = h("div", { class: "form-grid p2-full" });
  const defaultKind = choices[0][0];
  const choice = u.select("Thay đổi", "kind", choices, defaultKind);
  const defaultReasonFor = (val) =>
    ({
      MAINTENANCE: "Bảo trì thiết bị",
      DEACTIVATE: "Vô hiệu hóa thiết bị",
      OPENING_WINDOWS: "Cập nhật giờ mở cửa",
      PORT_SPEC: "Cập nhật thông số cổng",
    })[val] || "";
  const reasonNode = u.reason(defaultReasonFor(defaultKind));
  function renderExtra(val) {
    extra.replaceChildren();
    if (val === "OPENING_WINDOWS")
      extra.append(...openingFields(u, target.openingWindows));
    if (val === "PORT_SPEC")
      extra.append(
        u.select(
          "Chuẩn đầu nối",
          "connectorType",
          [
            ["Type2", "Type 2"],
            ["CCS2", "CCS2"],
            ["CHAdeMO", "CHAdeMO"],
          ],
          target.connectorType,
        ),
        u.field("Công suất (W)", "ratedPowerW", target.ratedPowerW, {
          type: "number",
          min: 1,
          step: 1,
        }),
        u.select(
          "Nguồn thiết bị",
          "sourceId",
          [
            ["charger-a", "Nguồn A"],
            ["charger-b", "Nguồn B"],
          ],
          target.sourceId,
        ),
        u.field("Mã thiết bị", "deviceId", target.deviceId),
      );
  }
  renderExtra(defaultKind);
  choice.querySelector("select").addEventListener("change", (e) => {
    renderExtra(e.target.value);
    const input = reasonNode.querySelector("input");
    if (input) input.value = defaultReasonFor(e.target.value);
  });
  u.dialog(
    onlyConfig ? choices[0][1] : "Xem ảnh hưởng trước khi thay đổi",
    back ? u.actions(u.button("← Quay lại", back, "secondary small")) : null,
    u.note(
      "Lịch đủ điều kiện sẽ được hủy có lý do. Phiên đang chạy hoặc chưa rõ kết quả được giữ để xử lý.",
    ),
    u.form(
      onlyConfig ? [extra, reasonNode] : [choice, extra, reasonNode],
      "Xem ảnh hưởng",
      async (f) => {
        const kind = onlyConfig ? defaultKind : u.value(f, "kind"),
          change = { kind };
        if (kind === "OPENING_WINDOWS")
          change.openingWindows = openingBody(u, f);
        if (kind === "PORT_SPEC")
          for (const key of [
            "connectorType",
            "ratedPowerW",
            "sourceId",
            "deviceId",
          ])
            change[key] = u.value(f, key);
        const reason = u.value(f, "reason") || defaultReasonFor(kind);
        const preview = await u.post("/operator/changes/preview", {
          target: { type: target.type, id: target.id },
          expectedVersion: target.version,
          change,
          reason,
        });
        const bookings = preview.bookings || [],
          sessions = preview.sessions || [],
          cancellable = bookings.filter((b) => b.cancellable);
        const content = renderImpactSummary(u, h, bookings, sessions);
        const commitFields = [];
        if (cancellable.length) {
          const confirmation = u.check(
            `Tôi xác nhận hủy ${cancellable.length} lịch đặt ở trên`,
            "confirmed",
          );
          confirmation.querySelector("input").required = true;
          commitFields.push(confirmation);
        }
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
            ? u.form(commitFields, "Áp dụng thay đổi", async () => {
                const result = await u.post("/operator/changes/commit", {
                  previewId: preview.previewId,
                  impactHash: preview.impactHash,
                  changeHash: preview.changeHash,
                  expectedVersion: target.version,
                  cancelBookingIds: cancellable.map((b) => b.bookingId),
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
      },
    ),
  );
}
export async function maintenance(context) {
  const u = ui(context),
    { h, target } = u;

  const maintPane = h("div", { class: "p2-list" });
  const incidentPane = h("div", { class: "p2-list", hidden: "" });
  const reportsPane = h("div", { class: "p2-list", hidden: "" });
  const maintBadge = h("span", { class: "p2-status-pill is-warn", hidden: "" }, "0");
  const incidentBadge = h("span", { class: "p2-status-pill is-off", hidden: "" }, "0");
  const reportsBadge = h("span", { class: "p2-status-pill is-off", hidden: "" }, "0");

  let activeSection = "maintenance";
  let incidentsLoaded = false;
  let incidentCtrl = null;
  let reportsLoaded = false;
  let lastMaintDigest = "";
  let lastReportsDigest = "";
  let openMaintCount = 0;
  let openIncidentCount = 0;
  let openReportsCount = 0;

  function syncNavBadge() {
    context.setTabBadge?.("maintenance", openMaintCount + openIncidentCount + openReportsCount);
  }

  const maintTabBtn = h(
    "button",
    { type: "button", class: "button primary" },
    h("span", {}, "Bảo trì & Vô hiệu hóa"),
    maintBadge,
  );
  const incidentTabBtn = h(
    "button",
    { type: "button", class: "button secondary" },
    h("span", {}, "Sự cố vận hành"),
    incidentBadge,
  );
  const reportsTabBtn = h(
    "button",
    { type: "button", class: "button secondary" },
    h("span", {}, "Báo cáo từ khách"),
    reportsBadge,
  );

  const reportCatLabel = (cat) =>
    ({
      CONNECTOR_FAULT: "Đầu sạc lỏng / hỏng",
      POWER_ISSUE: "Mất điện / sạc chập chờn",
      OVERHEAT_SPARK: "Nóng bất thường / mùi khét",
      DISPLAY_RFID: "Lỗi màn hình / thẻ RFID",
      OTHER: "Sự cố khác",
    })[cat] || cat;
  const reportStatusLabel = (st) =>
    ({
      OPEN: "Mới · Chờ tiếp nhận",
      ACKNOWLEDGED: "Đã tiếp nhận · Đang xử lý",
      RESOLVED: "Đã phản hồi & xử lý",
    })[st] || st;
  const reportStatusTone = (st) =>
    ({
      OPEN: "is-off",
      ACKNOWLEDGED: "is-warn",
      RESOLVED: "is-ok",
    })[st] || "is-muted";
  const reportActionLabel = (act) =>
    ({
      STOP_SESSION: "Đã dừng phiên sạc",
      DISABLE_PILLAR: "Đã vô hiệu hóa cả trụ",
      MAINTENANCE_PILLAR: "Đã đưa cả trụ vào bảo trì",
    })[act] || "";

  function openRespondDialog(rep, presetAction = "NONE") {
    const defaultReply =
      presetAction === "DISABLE_PILLAR"
        ? `Đã vô hiệu hóa ${rep.pillarLabel} để kiểm tra an toàn. Quý khách vui lòng chuyển sang trụ khác.`
        : presetAction === "MAINTENANCE_PILLAR"
          ? `Đã chuyển ${rep.pillarLabel} sang bảo trì để kỹ thuật viên kiểm tra.`
          : presetAction === "STOP_SESSION"
            ? "Đã gửi lệnh dừng phiên sạc an toàn và đang kiểm tra thiết bị."
            : rep.managerReply || "";
    const replyField = u.field("Nội dung phản hồi gửi khách hàng", "reply", defaultReply, {
      maxlength: 500,
    });
    const actionSelect = u.select(
      "Thao tác nhanh trên trụ / phiên",
      "action",
      [
        ["NONE", "Chỉ gửi phản hồi cho khách"],
        ["STOP_SESSION", "Dừng phiên sạc hiện tại"],
        ["DISABLE_PILLAR", `Vô hiệu hóa cả ${rep.pillarLabel} (ngừng phục vụ)`],
        ["MAINTENANCE_PILLAR", `Đưa cả ${rep.pillarLabel} vào bảo trì`],
      ],
      presetAction,
    );
    const lcdField = u.field(
      "Dòng thông báo ngắn trên LCD (tùy chọn, tối đa 16 ký tự)",
      "lcdText",
      presetAction === "DISABLE_PILLAR" ? "Vui long doi tru" : "",
      { maxlength: 16, required: false },
    );
    const resolveCheck = u.check("Đánh dấu báo cáo đã xử lý xong", "resolve", true);
    u.dialog(
      `Phản hồi báo cáo · ${rep.pillarLabel}`,
      u.note(
        `${rep.stationName} · ${rep.pillarLabel} · ${rep.portLabel} — Khách báo: "${rep.description}"`,
        rep.category === "OVERHEAT_SPARK",
      ),
      u.form(
        [replyField, actionSelect, lcdField, resolveCheck],
        "Gửi phản hồi & áp dụng",
        async (f) => {
          const res = await u.post(`/operator/reports/${enc(rep.reportId)}/respond`, {
            reply: u.value(f, "reply"),
            action: u.value(f, "action"),
            lcdText: u.value(f, "lcdText"),
            resolve: u.checked(f, "resolve"),
          });
          u.closeDialog();
          u.notify(
            `Đã gửi phản hồi cho khách hàng${res.actionSummary ? " · " + res.actionSummary : ""}${res.lcdNotifiedDevices ? " · Đã đẩy thông báo lên LCD." : ""}`,
            "success",
          );
          await loadReports();
          await renderQuickPanel();
          await refresh();
        },
      ),
    );
  }

  async function loadReports(silent = false) {
    if (!silent) {
      reportsPane.replaceChildren(h("p", { class: "muted", role: "status" }, "Đang tải báo cáo từ khách…"));
    }
    try {
      const data = await u.api("/operator/reports");
      const items = list(data);
      openReportsCount = items.filter((r) => r.status !== "RESOLVED").length;
      reportsBadge.textContent = String(openReportsCount);
      reportsBadge.hidden = openReportsCount <= 0;
      syncNavBadge();

      const digest = JSON.stringify(
        items.map((r) => [
          r.reportId,
          r.status,
          r.pillarServiceStatus,
          r.managerReply,
          r.actionTaken,
          r.updatedAt,
        ]),
      );
      if (silent && digest === lastReportsDigest) return;
      lastReportsDigest = digest;

      const toolbar = h(
        "div",
        { class: "p2-actions" },
        u.button("Làm mới báo cáo", () => loadReports(), "secondary small"),
      );
      if (!items.length) {
        reportsPane.replaceChildren(
          toolbar,
          u.note("Chưa có báo cáo sự cố nào từ khách hàng tại các trạm bạn quản lý."),
        );
        return;
      }
      const cards = items.map((rep) => {
        const tone = reportStatusTone(rep.status);
        const pillarAlreadyOff = rep.pillarServiceStatus && rep.pillarServiceStatus !== "AVAILABLE";
        const card = u.card(
          `${reportCatLabel(rep.category)} — ${rep.pillarLabel}`,
          `${rep.stationName} · ${rep.portLabel}${rep.hasHardwareLcd ? " · Có màn hình LCD" : ""} · Gửi lúc ${u.time(rep.createdAt)}`,
          h("p", {}, rep.description),
          rep.managerReply
            ? u.note(
                `Phản hồi đã gửi: ${rep.managerReply}${reportActionLabel(rep.actionTaken) ? " (" + reportActionLabel(rep.actionTaken) + ")" : ""}`,
              )
            : null,
          u.actions(
            rep.status === "OPEN"
              ? u.button(
                  "Xác nhận đã nhận",
                  async () => {
                    await u.post(`/operator/reports/${enc(rep.reportId)}/acknowledge`, {});
                    u.notify("Đã xác nhận tiếp nhận báo cáo và gửi thông báo cho khách hàng & LCD.", "success");
                    await loadReports();
                  },
                  "primary",
                )
              : null,
            u.button(
              rep.status === "RESOLVED" ? "Phản hồi bổ sung" : "Phản hồi & thao tác nhanh",
              () => openRespondDialog(rep, "NONE"),
              rep.status === "OPEN" ? "secondary" : "primary",
            ),
            !pillarAlreadyOff && rep.status !== "RESOLVED"
              ? u.button(
                  "Vô hiệu hóa cả trụ",
                  () => openRespondDialog(rep, "DISABLE_PILLAR"),
                  "danger-soft",
                )
              : null,
            rep.status === "RESOLVED" || Boolean(rep.managerReply && String(rep.managerReply).trim())
              ? u.button(
                  "Xóa báo cáo",
                  async () => {
                    const ok = window.confirm(
                      `Xóa báo cáo "${reportCatLabel(rep.category)}" tại ${rep.pillarLabel}? Thao tác không thể hoàn tác.`,
                    );
                    if (!ok) return;
                    await u.post(`/operator/reports/${enc(rep.reportId)}/delete`, {});
                    u.notify("Đã xóa báo cáo sự cố.", "success");
                    await loadReports();
                  },
                  "danger-soft",
                )
              : null,
          ),
        );
        const heading = card.querySelector(".p2-record-heading");
        card.classList.add(tone.replace(/^is-/, "tone-"));
        if (heading) {
          heading.append(
            h("span", { class: `p2-status-pill ${tone}` }, reportStatusLabel(rep.status)),
          );
        }
        return card;
      });
      reportsPane.replaceChildren(toolbar, ...cards);
    } catch (error) {
      if (silent) return;
      const errBox = h("div", { role: "alert" });
      u.showError(error, errBox);
      reportsPane.replaceChildren(errBox);
    }
  }

  function setSection(section) {
    activeSection = section;
    const isMaint = section === "maintenance";
    const isInc = section === "incidents";
    const isRep = section === "reports";
    maintPane.hidden = !isMaint;
    incidentPane.hidden = !isInc;
    reportsPane.hidden = !isRep;
    maintTabBtn.className = `button ${isMaint ? "primary" : "secondary"}`;
    incidentTabBtn.className = `button ${isInc ? "primary" : "secondary"}`;
    reportsTabBtn.className = `button ${isRep ? "primary" : "secondary"}`;
    if (isInc && !incidentsLoaded) {
      incidentsLoaded = true;
      incidents({
        ...context,
        target: incidentPane,
        onReady: (ctrl) => {
          incidentCtrl = ctrl;
        },
        onCountChange: (openCount) => {
          openIncidentCount = openCount;
          incidentBadge.textContent = String(openCount);
          incidentBadge.hidden = openCount <= 0;
          syncNavBadge();
        },
      });
    }
    if (isRep && !reportsLoaded) {
      reportsLoaded = true;
      void loadReports();
    }
  }

  maintTabBtn.addEventListener("click", () => setSection("maintenance"));
  incidentTabBtn.addEventListener("click", () => setSection("incidents"));
  reportsTabBtn.addEventListener("click", () => {
    reportsLoaded = true;
    setSection("reports");
    void loadReports();
  });

  const switcher = h(
    "div",
    { class: "p2-subtabs" },
    maintTabBtn,
    incidentTabBtn,
    reportsTabBtn,
  );

  const records = h("div", { class: "p2-list" });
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
  const quickPanel = h("div", { class: "p2-record" });
  let quickTargets = new Map();

  async function renderQuickPanel() {
    if (!stationData.length) {
      quickPanel.replaceChildren(
        u.note("Chưa có trạm được cấp quyền để thao tác nhanh."),
      );
      return;
    }
    const stationSelect = u.select(
      "Trạm",
      "quickStationId",
      stationData.map((s) => [s.stationId, s.name]),
      stationData[0].stationId,
    );
    const targetWrap = h("div", {});
    const actionWrap = h("div", { class: "p2-quick-actions" });

    async function loadTargets(stationId) {
      targetWrap.replaceChildren(
        h("p", { class: "muted", role: "status" }, "Đang tải danh sách thiết bị…"),
      );
      actionWrap.replaceChildren();
      quickTargets = new Map();
      try {
        const cfg = await u.api(`/operator/stations/${enc(stationId)}/config`);
        const activeJobs = cfg.activeJobs || [];
        const hasJob = (type, id) =>
          activeJobs.some((j) => j.targetType === type && j.targetId === id);
        const stationBlocked =
          hasJob("STATION", cfg.stationId) || cfg.serviceStatus !== "AVAILABLE";
        const options = [];
        if (!stationBlocked) {
          const key = `STATION:${cfg.stationId}`;
          quickTargets.set(key, {
            type: "STATION",
            id: cfg.stationId,
            version: cfg.configVersion,
            label: `Toàn trạm · ${cfg.name}`,
          });
          options.push([key, `Toàn trạm — ${cfg.name}`]);
        }
        for (const pillar of cfg.pillars || []) {
          const pillarBlocked =
            stationBlocked ||
            hasJob("PILLAR", pillar.pillarId) ||
            pillar.serviceStatus !== "AVAILABLE";
          if (!pillarBlocked) {
            const key = `PILLAR:${pillar.pillarId}`;
            quickTargets.set(key, {
              type: "PILLAR",
              id: pillar.pillarId,
              version: pillar.version,
              label: `Trụ ${pillar.label || pillar.code}`,
            });
            options.push([key, `Trụ · ${pillar.label || pillar.code}`]);
          }
          for (const port of pillar.ports || []) {
            const portBlocked =
              pillarBlocked ||
              hasJob("PORT", port.portId) ||
              port.serviceStatus !== "AVAILABLE";
            if (!portBlocked) {
              const key = `PORT:${port.portId}`;
              quickTargets.set(key, {
                type: "PORT",
                id: port.portId,
                version: port.version,
                label: `Cổng ${port.label || port.code}`,
              });
              options.push([
                key,
                `Cổng · ${port.label || port.code} (${pillar.label || pillar.code})`,
              ]);
            }
          }
        }
        if (!options.length) {
          targetWrap.replaceChildren(
            u.note(
              "Tất cả thiết bị của trạm này đang tạm ngừng/bảo trì hoặc chưa bật phục vụ.",
            ),
          );
          return;
        }
        const targetSelect = u.select(
          "Thiết bị cần thao tác",
          "quickTarget",
          options,
          options[0][0],
        );
        targetWrap.replaceChildren(targetSelect);
        const runQuick = (mode) => {
          const selected = quickTargets.get(
            targetSelect.querySelector("select").value,
          );
          if (!selected) return;
          quickStatusAction(context, selected, mode, async () => {
            await loadTargets(stationId);
            await refresh();
          });
        };
        actionWrap.replaceChildren(
          u.button("Bảo trì ngay", () => runQuick("MAINTENANCE"), "warn"),
          u.button("Vô hiệu hóa", () => runQuick("DEACTIVATE"), "danger-soft"),
        );
      } catch (error) {
        const errBox = h("div", { role: "alert" });
        u.showError(error, errBox);
        targetWrap.replaceChildren(errBox);
      }
    }

    stationSelect.querySelector("select").addEventListener("change", (e) => {
      loadTargets(e.target.value);
    });
    quickPanel.replaceChildren(
      h(
        "div",
        { class: "p2-record-heading" },
        h(
          "div",
          {},
          h("h3", {}, "Thao tác nhanh bảo trì / vô hiệu hóa"),
          h(
            "p",
            { class: "muted" },
            "Chọn trạm và thiết bị đang hoạt động để kích hoạt bảo trì hoặc vô hiệu hóa ngay.",
          ),
        ),
      ),
      h("div", { class: "p2-quick-grid" }, stationSelect, targetWrap),
      actionWrap,
    );
    await loadTargets(stationData[0].stationId);
  }

  maintPane.replaceChildren(quickPanel, filter, records);
  target.replaceChildren(switcher, maintPane, incidentPane, reportsPane);
  await renderQuickPanel();

  // Fetch open incident & customer report counts in background so badges are immediately visible.
  u.api("/operator/incidents")
    .then((data) => {
      openIncidentCount = data.openCount ?? list(data).filter((i) => i.status !== "RESOLVED").length;
      incidentBadge.textContent = String(openIncidentCount);
      incidentBadge.hidden = openIncidentCount <= 0;
      syncNavBadge();
    })
    .catch(() => {});
  u.api("/operator/reports")
    .then((data) => {
      openReportsCount = list(data).filter((r) => r.status !== "RESOLVED").length;
      reportsBadge.textContent = String(openReportsCount);
      reportsBadge.hidden = openReportsCount <= 0;
      syncNavBadge();
    })
    .catch(() => {});

  const initialSec = context.consumeInitialSection?.();
  if (initialSec === "incidents") setSection("incidents");
  else if (initialSec === "reports") {
    reportsLoaded = true;
    setSection("reports");
    void loadReports();
  }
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
                    await renderQuickPanel();
                    await refresh();
                  },
                  "Đã kiểm tra và phục vụ lại",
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
  async function refresh(silent = false) {
    const isSilent = silent === true;
    const fetchMaint = () =>
      u.api(
        `/operator/maintenance?${new URLSearchParams({ ...(u.value(filter, "stationId") ? { stationId: u.value(filter, "stationId") } : {}) })}`,
      );
    const applyMaint = (data) => {
      const items = list(data);
      const openMaint = items.filter((j) => j.state !== "RESTORED").length;
      openMaintCount = openMaint;
      maintBadge.textContent = String(openMaint);
      maintBadge.hidden = openMaint <= 0;
      syncNavBadge();
      const digest = JSON.stringify(
        items.map((j) => [j.jobId, j.state, j.version, j.restoredAt, j.blockingSessionIds]),
      );
      if (isSilent && digest === lastMaintDigest) return;
      lastMaintDigest = digest;
      records.replaceChildren();
      draw(data);
    };
    if (isSilent) {
      try {
        applyMaint(await fetchMaint());
      } catch {}
      return;
    }
    await u.load(records, async () => {
      applyMaint(await fetchMaint());
    });
  }
  await refresh();

  const liveTimer = setInterval(() => {
    if (!target.isConnected) {
      clearInterval(liveTimer);
      return;
    }
    if (document.hidden || target.closest("[hidden]") || document.querySelector("dialog[open]")) return;
    if (activeSection === "maintenance") void refresh(true);
    else if (activeSection === "incidents") void incidentCtrl?.refresh(true);
    else if (activeSection === "reports") void loadReports(true);
  }, 4000);
}
