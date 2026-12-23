import { ui, list, enc, openingFields, openingBody } from "./common.js";
import { beginChange } from "./maintenance.js";

const service = (value) =>
  ({
    AVAILABLE: "Đang phục vụ",
    OUT_OF_SERVICE: "Ngừng phục vụ",
    MAINTENANCE: "Đang bảo trì",
    DRAINING: "Đang xử lý phiên hiện có",
  })[value] || value;

const statusTone = (value) =>
  ({
    AVAILABLE: "is-ok",
    MAINTENANCE: "is-warn",
    DRAINING: "is-warn",
    OUT_OF_SERVICE: "is-off",
  })[value] || "is-muted";

function relativeAgo(isoTime, nowMs) {
  if (!isoTime) return "";
  const diffSec = Math.max(0, Math.round((nowMs - Date.parse(isoTime)) / 1000));
  if (diffSec < 5) return "vừa xong";
  if (diffSec < 60) return `${diffSec} giây trước`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min} phút trước`;
  return `${Math.floor(min / 60)} giờ trước`;
}

function clockTime(isoTime) {
  const date = isoTime ? new Date(isoTime) : new Date();
  return date.toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export async function stations(context) {
  const u = ui(context),
    { h, target } = u;
  const records = h("div", { class: "p2-list" });
  let pollTimer = null;

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  const pill = (text, tone = "is-muted") =>
    h("span", { class: `p2-status-pill ${tone}` }, text);

  target.replaceChildren(
    u.actions(
      u.getUser().flags?.stationCreate
        ? u.button("Thêm trạm", create, "primary")
        : null,
      u.button("Làm mới", refresh),
    ),
    records,
  );

  async function refresh() {
    await u.load(records, async () => {
      const data = await u.api("/operator/stations");
      records.replaceChildren();
      for (const station of list(data)) {
        const card = u.card(
          station.name,
          station.address || "Trạm được phân công",
          u.button("Cấu hình trạm", () => detail(station.stationId)),
        );
        const heading = card.querySelector(".p2-record-heading");
        if (heading && station.serviceStatus) {
          const stTone = statusTone(station.serviceStatus);
          card.classList.add(stTone.replace(/^is-/, "tone-"));
          heading.append(pill(service(station.serviceStatus), stTone));
        }
        records.append(card);
      }
      if (!records.childElementCount)
        records.append(
          u.note(
            "Chưa có trạm được phân công. Người quản trị có thể cấp quyền tại mục Tài khoản.",
          ),
        );
    });
  }

  function metadataFields(station) {
    return [
      u.field("Tên trạm", "name", station?.name || "", { maxlength: 200 }),
      u.field("Địa chỉ", "address", station?.address || "", { maxlength: 300 }),
      u.field("Vĩ độ", "latitude", station?.latitude ?? "10.7731", {
        type: "number",
        step: "any",
        min: -90,
        max: 90,
      }),
      u.field("Kinh độ", "longitude", station?.longitude ?? "106.7030", {
        type: "number",
        step: "any",
        min: -180,
        max: 180,
      }),
    ];
  }

  const metadata = (f) => ({
    name: u.value(f, "name"),
    address: u.value(f, "address"),
    latitude: Number(u.value(f, "latitude")),
    longitude: Number(u.value(f, "longitude")),
  });

  function create() {
    stopPoll();
    const priceField = u.field("Giá ban đầu (VND/kWh)", "price", "3.500", {
      type: "text",
      inputmode: "numeric",
      maxlength: 17,
      placeholder: "VD: 3.500",
    });
    const priceInput = priceField.querySelector("input");
    priceInput.addEventListener("input", () => {
      const digits = priceInput.value
        .replace(/\D/g, "")
        .replace(/^0+(?=\d)/, "");
      priceInput.value = digits
        ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
        : "";
    });
    u.dialog(
      "Thêm trạm sạc",
      u.note(
        "Trạm và cổng mới chỉ nhận đặt sau khi khai báo thiết bị, có tín hiệu và được bật phục vụ.",
      ),
      u.form(
        [
          u.field("Mã trạm", "code", "", { maxlength: 80 }),
          ...metadataFields(),
          priceField,
          ...openingFields(u),
          u.reason(),
        ],
        "Tạo trạm",
        async (f) => {
          const created = await u.post("/operator/stations", {
            code: u.value(f, "code"),
            ...metadata(f),
            openingWindows: openingBody(u, f),
            initialTariff: {
              priceVndPerKwh: u.value(f, "price").replace(/\D/g, ""),
            },
            reason: u.value(f, "reason"),
          });
          await refresh();
          await detail(created.stationId);
        },
      ),
    );
  }

  function restoreJob(job, stationId) {
    stopPoll();
    u.dialog(
      "Phục vụ lại",
      u.actions(
        u.button("← Quay lại", () => detail(stationId), "secondary small"),
      ),
      u.note(
        "Chỉ xác nhận khi đã kiểm tra thiết bị. Hệ thống vẫn yêu cầu tín hiệu mới và đủ chứng cứ bàn giao.",
        true,
      ),
      u.form(
        [u.reason()],
        "Xác nhận",
        async (f) => {
          await u.post(`/operator/maintenance/${enc(job.jobId)}/restore`, {
            expectedVersion: job.version,
            reason: u.value(f, "reason"),
          });
          await refresh();
          await detail(stationId);
          u.notify("Đã cập nhật.");
        },
      ),
    );
  }

  async function detail(id) {
    stopPoll();
    const root = h("div", { class: "p2-list" });

    function renderDetail(station) {
      const nowMs = station.serverTime
        ? Date.parse(station.serverTime)
        : Date.now();
      const activeJobs = station.activeJobs || [];
      const jobFor = (type, targetId) =>
        activeJobs.find(
          (j) => j.targetType === type && j.targetId === targetId,
        );
      const stationJob = jobFor("STATION", id);
      const stationPaused = station.serviceStatus !== "AVAILABLE";

      let totalPorts = 0;
      let onlinePorts = 0;
      for (const p of station.pillars || []) {
        for (const port of p.ports || []) {
          totalPorts++;
          if (
            port.lastSignalAt &&
            nowMs - Date.parse(port.lastSignalAt) <= 120000
          )
            onlinePorts++;
        }
      }

      const syncBar = h(
        "div",
        { class: "p2-sync-bar" },
        h(
          "div",
          { class: "p2-sync-meta" },
          pill(service(station.serviceStatus), statusTone(station.serviceStatus)),
          h(
            "span",
            { class: "p2-sync-summary" },
            `Kết nối: ${onlinePorts}/${totalPorts} cổng · Đồng bộ ${clockTime(station.serverTime)}`,
          ),
        ),
        u.button("Làm mới", () => syncNow(), "secondary"),
      );

      const stationActions = u.actions(
        stationJob && ["ACTIVE", "OUT_OF_SERVICE"].includes(stationJob.state)
          ? u.button(
              "Phục vụ lại trạm",
              () => restoreJob(stationJob, id),
              "primary",
            )
          : station.serviceStatus !== "AVAILABLE" && !stationJob
            ? u.button(
                "Bật phục vụ trạm",
                () => activate("stations", id, station.configVersion, () => detail(id)),
                "primary",
              )
            : null,
        u.button("Sửa thông tin", () => {
          stopPoll();
          u.dialog(
            "Thông tin trạm",
            u.actions(
              u.button("← Quay lại", () => detail(id), "secondary small"),
            ),
            u.form(
              [...metadataFields(station), u.reason()],
              "Lưu thông tin",
              async (f) => {
                await u.post(`/operator/stations/${enc(id)}/update`, {
                  expectedVersion: station.configVersion,
                  ...metadata(f),
                  reason: u.value(f, "reason"),
                });
                await refresh();
                await detail(id);
              },
            ),
          );
        }),
        u.button("Thêm trụ", () => addPillar(station)),
        u.button("Giờ mở / bảo trì", () => {
          stopPoll();
          beginChange(
            context,
            {
              type: "STATION",
              id,
              version: station.configVersion,
              stationId: id,
              openingWindows: station.openingWindows,
            },
            async () => {
              await refresh();
              await detail(id);
            },
            () => detail(id),
          );
        }),
      );

      const pillarNodes = [];
      for (const pillar of station.pillars || []) {
        const pillarJob = jobFor("PILLAR", pillar.pillarId);
        const pillarEffectiveStatus =
          pillar.serviceStatus !== "AVAILABLE"
            ? pillar.serviceStatus
            : stationPaused
              ? "PAUSED_BY_STATION"
              : "AVAILABLE";
        const pillarLabel =
          pillarEffectiveStatus === "PAUSED_BY_STATION"
            ? "Tạm ngừng theo trạm"
            : service(pillar.serviceStatus);
        const pillarTone =
          pillarEffectiveStatus === "PAUSED_BY_STATION"
            ? "is-warn"
            : statusTone(pillar.serviceStatus);

        const ports = h("div", { class: "p2-port-list" });
        for (const port of pillar.ports || []) {
          const portJob = jobFor("PORT", port.portId);
          const connected =
            port.lastSignalAt &&
            nowMs - Date.parse(port.lastSignalAt) <= 120000;
          const parentPaused =
            stationPaused || pillar.serviceStatus !== "AVAILABLE";

          let effectivePortLabel = service(port.serviceStatus);
          let effectivePortTone = statusTone(port.serviceStatus);
          if (port.serviceStatus === "AVAILABLE") {
            if (stationPaused) {
              effectivePortLabel = "Tạm ngừng theo trạm";
              effectivePortTone = "is-warn";
            } else if (pillar.serviceStatus !== "AVAILABLE") {
              effectivePortLabel = "Tạm ngừng theo trụ";
              effectivePortTone = "is-warn";
            } else if (!connected) {
              effectivePortLabel = "Mất tín hiệu";
              effectivePortTone = "is-off";
            }
          }

          const signalText = connected
            ? `Đang kết nối · tín hiệu ${relativeAgo(port.lastSignalAt, nowMs)}`
            : port.lastSignalAt
              ? `Mất tín hiệu · lần cuối ${relativeAgo(port.lastSignalAt, nowMs)}`
              : "Chưa nhận tín hiệu từ thiết bị";

          const portCard = u.card(
            port.label || port.code,
            null,
            h(
              "div",
              { class: "p2-spec-chips" },
              h("span", { class: "p2-spec-chip" }, port.connectorType),
              h("span", { class: "p2-spec-chip" }, `${Number(port.ratedPowerW) / 1000} kW`),
              h("span", { class: "p2-spec-chip" }, `${port.sourceId}/${port.deviceId}`),
            ),
            h(
              "div",
              { class: "p2-signal-row", style: "margin-top:10px" },
              h("span", {
                class: `p2-signal-dot ${connected ? "is-ok" : "is-off"}`,
              }),
              h("span", {}, signalText),
            ),
            portJob
              ? u.note(
                  `Đang có hồ sơ bảo trì cổng: ${portJob.reason || "Chưa ghi lý do"}`,
                  true,
                )
              : null,
            u.actions(
              portJob && ["ACTIVE", "OUT_OF_SERVICE"].includes(portJob.state)
                ? u.button(
                    "Phục vụ lại cổng",
                    () => restoreJob(portJob, id),
                    "primary small",
                  )
                : port.serviceStatus !== "AVAILABLE" && !portJob
                  ? u.button(
                      "Bật phục vụ cổng",
                      () =>
                        activate("ports", port.portId, port.version, () =>
                          detail(id),
                        ),
                      "primary small",
                    )
                  : null,
              u.button(
                "Sửa tên cổng",
                () => rename("ports", port.portId, port, () => detail(id)),
                "secondary small",
              ),
              u.button(
                "Thông số / bảo trì",
                () => {
                  stopPoll();
                  beginChange(
                    context,
                    {
                      type: "PORT",
                      id: port.portId,
                      version: port.version,
                      stationId: id,
                      ...port,
                    },
                    async () => {
                      await refresh();
                      await detail(id);
                    },
                    () => detail(id),
                  );
                },
                "secondary small",
              ),
            ),
          );
          const portHeading = portCard.querySelector(".p2-record-heading");
          portCard.classList.add(effectivePortTone.replace(/^is-/, "tone-"));
          if (portHeading) {
            portHeading.firstElementChild?.prepend(
              h("span", { class: "p2-kind-tag" }, "Cổng sạc"),
            );
            portHeading.append(pill(effectivePortLabel, effectivePortTone));
          }
          ports.append(portCard);
        }

        const pillarCard = u.card(
          pillar.label || pillar.code,
          `${(pillar.ports || []).length} cổng sạc`,
          pillarJob
            ? u.note(
                `Đang có hồ sơ bảo trì trụ: ${pillarJob.reason || "Chưa ghi lý do"}${stationJob ? " (cần phục vụ lại trạm trước)" : ""}`,
                true,
              )
            : null,
          u.actions(
            pillarJob &&
              ["ACTIVE", "OUT_OF_SERVICE"].includes(pillarJob.state) &&
              !stationJob
              ? u.button(
                  "Phục vụ lại trụ",
                  () => restoreJob(pillarJob, id),
                  "primary",
                )
              : pillar.serviceStatus !== "AVAILABLE" && !pillarJob
                ? u.button(
                    "Bật phục vụ trụ",
                    () =>
                      activate("pillars", pillar.pillarId, pillar.version, () =>
                        detail(id),
                      ),
                    "primary",
                    !(pillar.ports || []).length
                      ? {
                          disabled: true,
                          title:
                            "Cần thêm ít nhất 1 cổng sạc trước khi bật phục vụ trụ",
                        }
                      : {},
                  )
                : null,
            u.button("Thêm cổng", () => addPort(station, pillar)),
            u.button("Sửa tên trụ", () =>
              rename("pillars", pillar.pillarId, pillar, () => detail(id)),
            ),
            u.button("Bảo trì trụ", () => {
              stopPoll();
              beginChange(
                context,
                {
                  type: "PILLAR",
                  id: pillar.pillarId,
                  version: pillar.version,
                  stationId: id,
                },
                async () => {
                  await refresh();
                  await detail(id);
                },
                () => detail(id),
              );
            }),
          ),
          ports,
        );
        const pillarHeading = pillarCard.querySelector(".p2-record-heading");
        pillarCard.classList.add(pillarTone.replace(/^is-/, "tone-"));
        if (pillarHeading) {
          pillarHeading.firstElementChild?.prepend(
            h("span", { class: "p2-kind-tag" }, "Trụ sạc"),
          );
          pillarHeading.append(pill(pillarLabel, pillarTone));
        }
        pillarNodes.push(pillarCard);
      }

      if (!pillarNodes.length)
        pillarNodes.push(
          u.note("Chưa có trụ. Thêm trụ rồi khai báo cổng để kết nối mô phỏng."),
        );

      root.replaceChildren(
        ...[
          syncBar,
          stationJob
            ? u.note(
                `Trạm đang trong hồ sơ bảo trì: ${stationJob.reason || "Chưa ghi lý do"}.`,
                true,
              )
            : null,
          stationActions,
          ...pillarNodes,
        ].filter(Boolean),
      );
    }

    async function syncNow() {
      const fresh = await u.api(`/operator/stations/${enc(id)}/config`);
      if (root.isConnected) renderDetail(fresh);
      return fresh;
    }

    const initial = await u.api(`/operator/stations/${enc(id)}/config`);
    u.dialog(initial.name, root);
    renderDetail(initial);

    pollTimer = setInterval(async () => {
      if (!root.isConnected) {
        stopPoll();
        return;
      }
      try {
        await syncNow();
      } catch {
        // Bỏ qua lỗi mạng tạm thời trong lần đồng bộ nền.
      }
    }, 5000);
  }

  function activate(kind, id, version, done) {
    stopPoll();
    u.dialog(
      "Bật phục vụ",
      u.actions(u.button("← Quay lại", done, "secondary small")),
      u.note(
        "Hệ thống sẽ kiểm tra tín hiệu, bàn giao và các điều kiện vận hành trước khi nhận đặt mới.",
        true,
      ),
      u.form(
        [u.reason()],
        "Xác nhận",
        async (f) => {
          await u.post(`/operator/${kind}/${enc(id)}/activate`, {
            expectedVersion: version,
            reason: u.value(f, "reason"),
          });
          await refresh();
          await done();
          u.notify("Đã cập nhật.");
        },
      ),
    );
  }

  function rename(kind, id, data, done) {
    stopPoll();
    u.dialog(
      "Đổi tên hiển thị",
      u.actions(u.button("← Quay lại", done, "secondary small")),
      u.form(
        [
          u.field("Tên hiển thị", "label", data.label, { maxlength: 200 }),
          u.reason(),
        ],
        "Lưu tên",
        async (f) => {
          await u.post(`/operator/${kind}/${enc(id)}/update`, {
            expectedVersion: data.version,
            label: u.value(f, "label"),
            reason: u.value(f, "reason"),
          });
          await refresh();
          await done();
        },
      ),
    );
  }

  function addPillar(station) {
    stopPoll();
    u.dialog(
      "Thêm trụ sạc",
      u.actions(
        u.button(
          "← Quay lại",
          () => detail(station.stationId),
          "secondary small",
        ),
      ),
      u.form(
        [u.field("Mã trụ", "code"), u.field("Tên trụ", "label"), u.reason()],
        "Thêm trụ",
        async (f) => {
          await u.post(`/operator/stations/${enc(station.stationId)}/pillars`, {
            code: u.value(f, "code"),
            label: u.value(f, "label"),
            reason: u.value(f, "reason"),
          });
          await refresh();
          await detail(station.stationId);
        },
      ),
    );
  }

  function addPort(station, pillar) {
    stopPoll();
    u.dialog(
      "Thêm cổng sạc",
      u.actions(
        u.button(
          "← Quay lại",
          () => detail(station.stationId),
          "secondary small",
        ),
      ),
      u.note(
        "Chọn nguồn mô phỏng và mã thiết bị duy nhất. Nguồn sẽ tự nhận cấu hình mới.",
      ),
      u.form(
        [
          u.field("Mã cổng", "code"),
          u.field("Tên cổng", "label"),
          u.select(
            "Chuẩn đầu nối",
            "connectorType",
            [
              ["Type2", "Type 2"],
              ["CCS2", "CCS2"],
            ],
            "Type2",
          ),
          u.field("Công suất (W)", "ratedPowerW", "7200", {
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
            "charger-a",
          ),
          u.field("Mã thiết bị", "deviceId", "", { maxlength: 128 }),
          u.reason(),
        ],
        "Thêm cổng",
        async (f) => {
          await u.post(
            `/operator/pillars/${enc(pillar.pillarId)}/ports`,
            Object.fromEntries(
              [
                "code",
                "label",
                "connectorType",
                "ratedPowerW",
                "sourceId",
                "deviceId",
                "reason",
              ].map((key) => [key, u.value(f, key)]),
            ),
          );
          await refresh();
          await detail(station.stationId);
        },
      ),
    );
  }

  await refresh();
}
