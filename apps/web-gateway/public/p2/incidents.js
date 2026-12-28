import { ui, list, enc } from "./common.js";
const kinds = [
  ["VERIFY_STOP", "Xác minh đã dừng cấp điện"],
  ["VERIFY_HANDOVER", "Xác minh đã bàn giao cổng"],
  ["VERIFY_FINAL_METER", "Xác minh số đo cuối"],
  ["VERIFY_START_FAILED", "Xác minh bắt đầu thất bại"],
  ["RESOLVE_ISSUE", "Giải quyết vấn đề có chứng cứ"],
];
const statuses = {
  OPEN: "Chưa xử lý",
  IN_PROGRESS: "Đang xử lý",
  RESOLVED: "Đã kết luận",
  START_PENDING: "Chờ xác minh bắt đầu",
  CHARGING: "Đang sạc",
  STOP_PENDING: "Chờ thiết bị dừng",
  VERIFY_PENDING: "Chờ đối chiếu chứng cứ",
  START_FAILED: "Bắt đầu không thành công",
  COMPLETED: "Đã hoàn tất",
  INTERRUPTED: "Đã ngắt sạc",
};
const evidenceKinds = {
  HUMAN_INSPECTION: "Biên bản kiểm tra trực tiếp",
  DEVICE_PROOF_REF: "Chứng cứ từ thiết bị",
  METER_READING_REF: "Số đo thực đã kiểm chứng",
};
const validations = {
  VERIFIED: "Đã kiểm chứng",
  VALID: "Đã kiểm chứng",
  PENDING: "Chờ kiểm chứng",
  INVALID: "Không khớp",
  CONFLICT: "Chứng cứ mâu thuẫn",
};
const issueLabels = {
  SHORT_CIRCUIT: "Ngắn mạch",
  FIRE: "Cảnh báo cháy",
  MAINTENANCE_BLOCKER: "Phiên hoặc bàn giao đang chặn bảo trì",
  AWAITING_START_PROOF: "Chưa có chứng cứ bắt đầu",
  AWAITING_STOP_PROOF: "Chưa có chứng cứ đã dừng",
  AWAITING_START: "Chờ thiết bị xác nhận bắt đầu",
  AWAITING_STOP: "Chờ thiết bị xác nhận dừng",
  AWAITING_FINAL_METER: "Chưa có số đo cuối",
  MISSING_FINAL_METER: "Chưa có số đo cuối",
  MISSING_STOP: "Chưa xác minh thời điểm dừng",
  HANDOVER_MISSING: "Chưa xác nhận bàn giao cổng",
  START_FAILURE_WITHOUT_RELEASE_PROOF:
    "Bắt đầu thất bại nhưng chưa xác minh cổng trống",
  STOP_FAILED: "Thiết bị chưa dừng thành công",
  DEVICE_FAULT: "Thiết bị báo lỗi",
  EVENT_CONFLICT: "Thông tin sự kiện không nhất quán",
  COMMAND_PROOF_CONFLICT: "Kết quả lệnh không nhất quán",
  METER_SEQUENCE_CONFLICT: "Thứ tự hoặc số đo không nhất quán",
  FINAL_METER_CONFLICT: "Số đo cuối không nhất quán",
  FINAL_METER_TIME_INVALID: "Thời điểm số đo cuối chưa hợp lệ",
  METER_TIME_INVALID: "Thời điểm số đo chưa hợp lệ",
  HANDOVER_TIME_INVALID: "Thời điểm bàn giao chưa hợp lệ",
  STOP_TIME_INVALID: "Thời điểm dừng chưa hợp lệ",
  OUT_OF_WINDOW: "Thiết bị hoạt động ngoài thời gian được phép",
  OUT_OF_WINDOW_METER: "Số đo nằm ngoài thời gian được phép",
  METER_OUT_OF_RANGE: "Số đo vượt thông số thiết bị",
  START_ENERGY_NOT_ZERO: "Điện năng ban đầu không bằng không",
  LEGACY_CONFLICT: "Hồ sơ trước đây cần đối chiếu",
};
const issueLabel = (code) =>
  issueLabels[code] || "Vấn đề cần đối chiếu chứng cứ";
const evidenceLabel = (kind) => evidenceKinds[kind] || "Chứng cứ đã ghi nhận";
const localInstant = (value) =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(Date.parse(value) + 7 * 3600000).toISOString().slice(0, -1)
    : "";
const exactInstant = (value) =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : "Chưa có thời điểm";
const newest = (values) =>
  [...values].sort(
    (a, b) =>
      Date.parse(b.observedAt || b.createdAt || 0) -
      Date.parse(a.observedAt || a.createdAt || 0),
  );
export async function incidents(context) {
  const u = ui(context),
    { target, h } = u,
    records = h("div", { class: "p2-list" });
  const stations = list(await u.api("/operator/stations"));
  const filter = u.form(
    [
      u.select(
        "Trạm",
        "stationId",
        [
          ["", "Tất cả trạm được cấp"],
          ...stations.map((s) => [s.stationId, s.name]),
        ],
        "",
      ),
      u.select(
        "Trạng thái",
        "status",
        [
          ["", "Tất cả"],
          ["OPEN", "Chưa xử lý"],
          ["IN_PROGRESS", "Đang xử lý"],
          ["RESOLVED", "Đã kết luận"],
        ],
        "",
      ),
    ],
    "Lọc sự cố",
    refresh,
  );
  const query = () =>
    Object.fromEntries(
      ["stationId", "status"].flatMap((key) =>
        u.value(filter, key) ? [[key, u.value(filter, key)]] : [],
      ),
    );
  target.replaceChildren(filter, records);
  const statusTone = (status) =>
    ({ OPEN: "is-off", IN_PROGRESS: "is-warn", RESOLVED: "is-ok" })[status] ||
    "is-muted";
  function draw(data) {
    for (const incident of list(data)) {
      const card = u.card(
        `${stations.find((s) => s.stationId === incident.stationId)?.name || "Trạm sạc"} — ${incident.maintenanceJobId ? issueLabel(incident.kind) : incident.portId}`,
        `${statuses[incident.status] || "Chờ cập nhật"} · ${u.time(incident.createdAt)}`,
        u.button(incident.maintenanceJobId ? "Xem sự cố thiết bị" : "Xem và xử lý", () => detail(incident.incidentId), "primary"),
      );
      const tone = statusTone(incident.status);
      card.classList.add(tone.replace(/^is-/, "tone-"));
      const heading = card.querySelector(".p2-record-heading");
      if (heading) {
        heading.append(
          h(
            "span",
            { class: `p2-status-pill ${tone}` },
            statuses[incident.status] || incident.status,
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
          `/operator/incidents?${new URLSearchParams({ ...query(), cursor })}`,
        ),
      draw,
    );
    if (!records.childElementCount)
      records.append(u.note("Không có sự cố trong bộ lọc này."));
  }
  let lastIncDigest = "";
  async function refresh(silent = false) {
    const isSilent = silent === true;
    if (isSilent) {
      try {
        const data = await u.api(
          `/operator/incidents?${new URLSearchParams(query())}`,
        );
        const items = list(data);
        if (typeof context.onCountChange === "function" && !u.value(filter, "status")) {
          const openCount = data.openCount ?? items.filter((i) => i.status !== "RESOLVED").length;
          context.onCountChange(openCount);
        }
        const digest = JSON.stringify(
          items.map((i) => [i.incidentId, i.status, i.assigneeAccountId, i.version]),
        );
        if (digest === lastIncDigest) return;
        lastIncDigest = digest;
        records.replaceChildren();
        draw(data);
      } catch {}
      return;
    }
    await u.load(records, async () => {
      const data = await u.api(
        `/operator/incidents?${new URLSearchParams(query())}`,
      );
      const items = list(data);
      if (typeof context.onCountChange === "function" && !u.value(filter, "status")) {
        const openCount = data.openCount ?? items.filter((i) => i.status !== "RESOLVED").length;
        context.onCountChange(openCount);
      }
      lastIncDigest = JSON.stringify(
        items.map((i) => [i.incidentId, i.status, i.assigneeAccountId, i.version]),
      );
      records.replaceChildren();
      draw(data);
    });
  }
  function referenceLabel(e) {
    const ref = e.reference || {};
    if (ref.eventId)
      return `Sự kiện ${ref.eventId}${ref.commandId ? `; lệnh ${ref.commandId}` : ""}; ${ref.sourceId === "charger-b" ? "nguồn B" : "nguồn A"}`;
    if (ref.sequence !== undefined)
      return `Số đo thứ tự ${ref.sequence}; phiên ${ref.sessionId}`;
    if (ref.inspectionId)
      return `Biên bản ${ref.inspectionId}; người kiểm tra ${ref.inspectorAccountId}`;
    return "";
  }
  async function detail(id) {
    const data = await u.api(`/operator/incidents/${enc(id)}`),
      session = data.session || {};
    if(data.maintenanceJobId){
      return u.dialog("Sự cố thiết bị · "+issueLabel(data.kind),
        u.note(data.reason,data.status!=="RESOLVED"),
        u.details([
          ["Trạm",stations.find(s=>s.stationId===data.stationId)?.name || data.stationId],
          [data.targetType==="PILLAR"?"Trụ":"Cổng",data.targetId],
          ...(data.portId && data.targetType==="PILLAR"?[["Cổng báo lỗi",data.portId]]:[]),
          ["Phát hiện",u.time(data.createdAt)],
          ["Phiếu bảo trì",data.maintenanceJobId],
          ["Trạng thái",data.restoredAt?"Đã phục hồi · "+u.time(data.restoredAt):"Đang khóa thiết bị"],
        ]),
        u.note(data.restoredAt?"Hồ sơ được lưu cùng lịch sử bảo trì.":
          "Sau khi kiểm tra an toàn, phục hồi thiết bị trong mục Bảo trì. Hồ sơ này sẽ tự cập nhật."));
    }
    const content = h("div", { class: "p2-list" });
    const reason =
      data.reason && /^[A-Z_]+$/.test(data.reason)
        ? issueLabel(data.reason)
        : data.reason;
    u.dialog(
      "Hồ sơ sự cố",
      u.note(
        reason ||
          "Phiên cần đối chiếu chứng cứ trước khi kết thúc hoặc bàn giao.",
      ),
      u.details([
        [
          "Trạm",
          stations.find((s) => s.stationId === data.stationId)?.name ||
            data.stationId,
        ],
        ["Cổng", data.portId],
        ["Người phụ trách", data.assigneeAccountId || "Chưa phân công"],
        ["Trạng thái phiên", statuses[session.status] || "Chưa có phiên"],
      ]),
      content,
    );
    const issues = data.issues || [],
      evidence = data.evidence || data.evidences || [];
    content.append(
      h("h3", {}, "Điều kiện cần xử lý"),
      ...issues.map((i) =>
        u.card(
          issueLabel(i.code || i.issueCode),
          i.status === "RESOLVED"
            ? "Đã có kết luận"
            : i.blocksFinalization
              ? "Cần giải quyết trước khi lập phiếu"
              : "Cần giải quyết trước khi bàn giao",
        ),
      ),
    );
    content.append(
      h("h3", {}, "Chứng cứ đã ghi nhận"),
      evidence.length
        ? h(
            "ul",
            { class: "p2-evidence-list" },
            evidence.map((e) =>
              h(
                "li",
                {},
                h("strong", {}, evidenceLabel(e.kind)),
                ` — ${validations[e.validationStatus || e.validatedStatus] || "Đã ghi nhận"} — ${u.time(e.observedAt || e.recordedAt)}`,
                h("p", {}, `Mã chứng cứ: ${e.evidenceId}`),
                h("p", {}, referenceLabel(e)),
                h(
                  "p",
                  {},
                  `Thời điểm chính xác: ${exactInstant(e.observedAt || e.recordedAt)} (UTC)`,
                ),
              ),
            ),
          )
        : u.note(
            "Chưa có chứng cứ. Tra cứu nguồn hoặc ghi nhận kiểm tra trực tiếp phù hợp.",
          ),
    );
    const allowed =
      data.canResolveSession ??
      stations.find((s) => s.stationId === data.stationId)?.canResolveSession;
    if (!allowed) {
      content.append(
        u.note(
          "Bạn có quyền xem. Cần được cấp quyền xử lý sự cố tại trạm để thực hiện kết luận.",
        ),
      );
      return;
    }
    if (data.status !== "RESOLVED") {
      const handoverIssues = issues.filter(
        (i) =>
          i.status !== "RESOLVED" &&
          i.issueKind !== "CONFLICT" &&
          [
            "HANDOVER_MISSING",
            "MAINTENANCE_BLOCKER",
            "START_FAILURE_WITHOUT_RELEASE_PROOF",
          ].includes(i.code || i.issueCode),
      );
      const canQuickHandover =
        handoverIssues.length > 0 &&
        (Boolean(session.endedAt) || session.status === "START_FAILED");
      content.append(
        u.actions(
          canQuickHandover
            ? u.button(
                "Xử lý nhanh & Đóng sự cố",
                () => quickResolveHandover(data, handoverIssues),
                "primary",
              )
            : null,
          u.button("Nhận xử lý", async () => {
            await u.post(`/operator/incidents/${enc(id)}/assign`, {
              expectedVersion: data.version,
              assigneeAccountId: u.getUser().accountId,
              reason: "Nhận xử lý sự cố",
            });
            u.notify("Đã nhận xử lý sự cố.", "success");
            await refresh();
            await detail(id);
          }),
          u.button("Thêm chứng cứ", () => addEvidence(data)),
          u.button("Tra cứu thiết bị", () => sourceRefresh(data)),
          u.button("Ghi kết luận", () => resolve(data, issues, evidence)),
        ),
      );
    }
    if (session.canRequestStop)
      content.append(
        u.button(
          "Yêu cầu dừng sạc",
          () =>
            u.confirm(
              "Yêu cầu dừng sạc",
              "Lệnh dừng sẽ được gửi tới thiết bị. Cổng chỉ được giải phóng sau khi có đủ chứng cứ.",
              async (reason) => {
                const current = await u.api(`/operator/incidents/${enc(id)}`);
                await u.post(`/operator/sessions/${enc(data.sessionId)}/stop`, {
                  expectedVersion: current.session.version,
                  reason,
                });
                await detail(id);
              },
            ),
          "danger",
        ),
      );
    content.append(u.button("Làm mới hồ sơ", () => detail(id)));
  }
  function quickResolveHandover(data, handoverIssues) {
    const id = data.incidentId;
    u.dialog(
      "Xác nhận bàn giao & đóng sự cố",
      u.actions(
        u.button("← Quay lại", () => detail(id), "secondary small"),
      ),
      u.note(
        "Hệ thống sẽ tự lập biên bản kiểm tra trực tiếp (đã ngắt điện, đầu nối trống) và đóng sự cố ngay trong 1 bước.",
      ),
      u.form(
        [
          u.field("Vị trí kiểm tra", "location", data.portId || "Tại cổng sạc"),
          u.field(
            "Nội dung kiểm tra",
            "note",
            "Đã kiểm tra trực tiếp tại cổng, đầu nối trống và an toàn.",
            { maxlength: 500 },
          ),
          u.check("Tôi đã kiểm tra trực tiếp, xác nhận đã ngắt điện và đầu nối trống", "confirmedFree"),
          u.reason("Xác nhận bàn giao cổng và đóng sự cố"),
        ],
        "Xác nhận & đóng sự cố",
        async (f) => {
          if (!u.checked(f, "confirmedFree")) throw Error("Cần xác nhận đã kiểm tra trực tiếp trước khi lập biên bản.");
          const reason =
            u.value(f, "reason") || "Xác nhận bàn giao cổng và đóng sự cố";
          const stoppedMs = data.session?.endedAt
            ? Date.parse(data.session.endedAt)
            : 0;
          const observedAt = new Date(
            Math.max(Date.now(), stoppedMs ? stoppedMs + 1000 : 0),
          ).toISOString();
          const inspectionId = `INSP-${Date.now()}`;
          const evRes = await u.post(
            `/operator/incidents/${enc(id)}/evidence`,
            {
              expectedVersion: data.version,
              kind: "HUMAN_INSPECTION",
              reference: {
                inspectionId,
                inspectorAccountId: u.getUser().accountId,
                location: u.value(f, "location") || data.portId || "Tại cổng sạc",
                powerOff: true,
                connectorOccupied: false,
                note:
                  u.value(f, "note") ||
                  "Đã kiểm tra trực tiếp tại cổng, đầu nối trống và an toàn.",
              },
              observedAt,
              reason,
            },
          );
          const fresh = await u.api(`/operator/incidents/${enc(id)}`);
          const evidenceId =
            evRes?.evidenceId ||
            newest(
              (fresh.evidence || []).filter(
                (e) => e.kind === "HUMAN_INSPECTION",
              ),
            )[0]?.evidenceId;
          const exactObserved =
            (fresh.evidence || []).find((e) => e.evidenceId === evidenceId)
              ?.observedAt || observedAt;
          await u.post(`/operator/incidents/${enc(id)}/resolve`, {
            expectedIncidentVersion: fresh.version,
            expectedSessionVersion: fresh.session.version,
            kind: "VERIFY_HANDOVER",
            evidenceIds: [evidenceId],
            resolvedIssueIds: handoverIssues.map((i) => i.issueId),
            occurredAt: exactObserved,
            reason,
          });
          u.closeDialog();
          u.notify("Đã xác nhận bàn giao và đóng sự cố.", "success");
          await refresh();
        },
      ),
    );
  }
  function addEvidence(data) {
    const extra = h("div", { class: "form-grid p2-full" }),
      selector = u.select(
        "Loại chứng cứ",
        "kind",
        [
          ["HUMAN_INSPECTION", "Kiểm tra trực tiếp"],
          ["DEVICE_PROOF_REF", "Sự kiện đã xác thực"],
          ["METER_READING_REF", "Số đo đã kiểm chứng"],
        ],
        "HUMAN_INSPECTION",
      );
    const observed = u.field(
      "Thời điểm quan sát (giờ Việt Nam, có mili giây)",
      "observedAt",
      localInstant(new Date().toISOString()),
      { type: "datetime-local", step: "0.001" },
    );
    const setFields = (kind) => {
      const saved = newest(
          (data.evidence || []).filter((e) => e.kind === kind),
        )[0],
        ref = saved?.reference || {};
      extra.replaceChildren(
        ...(kind === "HUMAN_INSPECTION"
          ? [
              u.field("Mã biên bản", "inspectionId"),
              u.field("Vị trí kiểm tra", "location"),
              u.check("Đã ngắt cấp điện", "powerOff"),
              u.check("Đầu nối vẫn đang được sử dụng", "connectorOccupied"),
              u.note("Đã ngắt điện và đã bàn giao là hai việc riêng. Nếu đầu nối vẫn đang được dùng, biên bản này chưa xác nhận được bàn giao."),
              u.field("Nội dung kiểm tra", "note", "", { maxlength: 500 }),
            ]
          : kind === "DEVICE_PROOF_REF"
            ? [
                u.select(
                  "Nguồn",
                  "sourceId",
                  [
                    ["charger-a", "Nguồn A"],
                    ["charger-b", "Nguồn B"],
                  ],
                  ref.sourceId || "charger-a",
                ),
                u.field("Mã sự kiện đã nhận", "eventId", ref.eventId || ""),
                u.field("Mã lệnh (nếu có)", "commandId", ref.commandId || "", {
                  required: false,
                }),
              ]
            : [
                u.field("Thứ tự số đo", "sequence", ref.sequence ?? "", {
                  type: "number",
                  min: 0,
                  step: 1,
                }),
              ]),
      );
      observed.querySelector("input").value = localInstant(
        kind === "HUMAN_INSPECTION"
          ? new Date().toISOString()
          : saved?.observedAt,
      );
    };
    selector
      .querySelector("select")
      .addEventListener("change", (e) => setFields(e.target.value));
    setFields("HUMAN_INSPECTION");
    u.dialog(
      "Ghi nhận chứng cứ",
      u.actions(
        u.button("← Quay lại", () => detail(data.incidentId), "secondary small"),
      ),
      u.note(
        "Kiểm tra trực tiếp chỉ dùng xác minh dừng và bàn giao. Số đo cuối phải lấy từ dữ liệu thực đã kiểm chứng. Chứng cứ nguồn cần giữ đúng thời điểm, kể cả mili giây.",
      ),
      u.form(
        [selector, extra, observed, u.reason()],
        "Lưu chứng cứ",
        async (f) => {
          const kind = u.value(f, "kind");
          let reference;
          if (kind === "HUMAN_INSPECTION")
            reference = {
              inspectionId: u.value(f, "inspectionId"),
              inspectorAccountId: u.getUser().accountId,
              location: u.value(f, "location"),
              powerOff: u.checked(f, "powerOff"),
              connectorOccupied: u.checked(f, "connectorOccupied"),
              note: u.value(f, "note"),
            };
          else if (kind === "METER_READING_REF")
            reference = {
              sessionId: data.sessionId,
              sequence: Number(u.value(f, "sequence")),
            };
          else
            reference = {
              sourceId: u.value(f, "sourceId"),
              eventId: u.value(f, "eventId"),
              ...(u.value(f, "commandId")
                ? { commandId: u.value(f, "commandId") }
                : {}),
            };
          await u.post(`/operator/incidents/${enc(data.incidentId)}/evidence`, {
            expectedVersion: data.version,
            kind,
            reference,
            observedAt: u.vnInstant(u.value(f, "observedAt")),
            reason: u.value(f, "reason"),
          });
          await detail(data.incidentId);
        },
      ),
    );
  }
  function sourceRefresh(data) {
    const commands = [...(data.commands || [])].sort(
      (a, b) =>
        Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
        b.commandId.localeCompare(a.commandId),
    );
    if (!commands.length)
      return u.dialog(
        "Chưa có lệnh thiết bị",
        u.actions(
          u.button("← Quay lại", () => detail(data.incidentId), "secondary small"),
        ),
        u.note(
          "Hồ sơ chưa có lệnh để tra cứu. Làm mới hồ sơ khi thiết bị đã nhận lệnh.",
        ),
      );
    const preferred =
      commands.find((c) =>
        data.session?.unresolvedCommandIds?.includes(c.commandId),
      ) ||
      commands.find((c) => c.status !== "RESOLVED") ||
      commands.find((c) => c.kind === "STOP") ||
      commands.find((c) => c.kind === "START") ||
      commands[0];
    const choices = commands.map((c) => [
      c.commandId,
      `${c.kind === "STOP" ? "Dừng sạc" : "Bắt đầu sạc"} — ${c.status === "RESOLVED" ? "Đã có kết quả" : "Chờ xác minh"} — ${u.time(c.createdAt)} (${c.commandId})`,
    ]);
    u.dialog(
      "Tra cứu kết quả thiết bị",
      u.actions(
        u.button("← Quay lại", () => detail(data.incidentId), "secondary small"),
      ),
      u.note(
        "Có thể tra cứu lại lệnh đã có kết quả để bổ sung số đo cuối hoặc chứng cứ bàn giao.",
      ),
      u.form(
        [
          u.select("Lệnh thiết bị", "commandId", choices, preferred.commandId),
          u.reason(),
        ],
        "Tra cứu lệnh cũ",
        async (f) => {
          const result = await u.post(
            `/operator/incidents/${enc(data.incidentId)}/source-refresh`,
            {
              expectedVersion: data.version,
              commandId: u.value(f, "commandId"),
              reason: u.value(f, "reason"),
            },
          );
          await detail(data.incidentId);
          if (!result.found)
            u.notify("Nguồn chưa có kết quả. Hồ sơ tiếp tục chờ chứng cứ.");
        },
      ),
    );
  }
  function resolve(data, issues, evidence) {
    if (!evidence.length)
      return u.dialog(
        "Chưa đủ chứng cứ",
        u.actions(
          u.button("← Quay lại", () => detail(data.incidentId), "secondary small"),
        ),
        u.note("Thêm hoặc tra cứu chứng cứ trước khi ghi kết luận.", true),
      );
    const defaultEvidence =
      newest(evidence.filter((e) => e.kind === "HUMAN_INSPECTION"))[0] ||
      newest(evidence)[0];
    const timeField = u.field(
      "Thời điểm thực tế (giờ Việt Nam, có mili giây)",
      "occurredAt",
      localInstant(defaultEvidence.observedAt),
      { type: "datetime-local", step: "0.001" },
    );
    const fields = [
      u.select("Kết luận", "kind", kinds, "VERIFY_HANDOVER"),
      ...evidence.map((e) =>
        u.check(
          `Dùng ${evidenceLabel(e.kind)} (${e.evidenceId}) — ${u.time(e.observedAt)}` +
            (e.kind==="HUMAN_INSPECTION" ? (e.reference?.connectorOccupied===true
              ? " · Đầu nối vẫn đang được sử dụng" : e.reference?.connectorOccupied===false
              ? " · Đầu nối đã trống" : " · Chưa rõ trạng thái đầu nối") : ""),
          `evidence:${e.evidenceId}`,
        ),
      ),
      ...issues
        .filter((i) => i.status !== "RESOLVED")
        .map((i) =>
          u.check(
            `Giải quyết: ${issueLabel(i.code || i.issueCode)}`,
            `issue:${i.issueId}`,
          ),
        ),
      timeField,
      u.reason(),
    ];
    const form = u.form(fields, "Kiểm tra và ghi kết luận", async (f) => {
      const selected=evidence.filter(e=>u.checked(f,`evidence:${e.evidenceId}`));
      const kind=u.value(f,"kind");
      if(!selected.length) throw Error("Hãy chọn chứng cứ cho kết luận này.");
      if(kind==="VERIFY_HANDOVER"){
        if(!data.session.endedAt && data.session.status!=="START_FAILED")
          throw Error("Chưa có xác nhận dừng phiên. Hãy xác minh dừng sạc trước khi xác nhận bàn giao.");
        if(selected.every(e=>e.kind==="HUMAN_INSPECTION" && e.reference?.connectorOccupied===true))
          throw Error("Biên bản đã chọn ghi đầu nối vẫn đang được sử dụng. Hãy kiểm tra lại cổng. Chỉ khi đầu nối đã trống, hãy lập biên bản mới đúng với thực tế và chọn biên bản đó.");
      }
      try {
        await u.post(`/operator/incidents/${enc(data.incidentId)}/resolve`, {
          expectedIncidentVersion: data.version,
          expectedSessionVersion: data.session.version,
          kind,
          evidenceIds: selected.map(e=>e.evidenceId),
          resolvedIssueIds: issues
            .filter((i) => u.checked(f, `issue:${i.issueId}`))
            .map((i) => i.issueId),
          occurredAt: u.vnInstant(u.value(f, "occurredAt")),
          reason: u.value(f, "reason"),
        });
      } catch(err) {
        if(err.code!=="EVIDENCE_REQUIRED") throw err;
        throw Object.assign(new Error(kind==="VERIFY_HANDOVER"
          ? "Cần sự kiện bàn giao hoặc biên bản xác nhận đầu nối đã trống tại đúng thời điểm đã chọn."
          : "Chứng cứ chưa đủ để kết luận. Kiểm tra loại chứng cứ, thời điểm và các vấn đề đã chọn."),
          {correlationId:err.correlationId});
      }
      await refresh();
      await detail(data.incidentId);
    });
    let manualTime = false;
    timeField.querySelector("input").addEventListener("input", () => {
      manualTime = true;
    });
    form.addEventListener("change", (e) => {
      if (
        manualTime ||
        (!e.target.name?.startsWith("evidence:") && e.target.name !== "kind")
      )
        return;
      const selected = evidence.filter((x) =>
        u.checked(form, `evidence:${x.evidenceId}`),
      );
      if (!selected.length) return;
      const kind = u.value(form, "kind");
      const preferred =
        kind === "VERIFY_FINAL_METER"
          ? newest(selected.filter((x) => x.kind === "METER_READING_REF"))[0]
          : ["VERIFY_STOP", "VERIFY_HANDOVER", "VERIFY_START_FAILED"].includes(
                kind,
              )
            ? newest(selected.filter((x) => x.kind === "HUMAN_INSPECTION"))[0]
            : null;
      timeField.querySelector("input").value = localInstant(
        (preferred || newest(selected)[0]).observedAt,
      );
    });
    u.dialog(
      "Ghi kết luận có chứng cứ",
      u.actions(
        u.button("← Quay lại", () => detail(data.incidentId), "secondary small"),
      ),
      u.note(
        "Thời điểm lấy chính xác từ chứng cứ đã chọn. Chỉ sửa khi biên bản hoặc chứng cứ xác nhận một thời điểm khác.",
      ),
      form,
    );
  }
  await refresh();
  const controller = { refresh };
  context.onReady?.(controller);
  return controller;
}
