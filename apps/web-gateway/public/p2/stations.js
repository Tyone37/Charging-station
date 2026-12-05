import { ui, list, enc, openingFields, openingBody } from "./common.js";
import { beginChange } from "./maintenance.js";
const service = (value) =>
  ({
    AVAILABLE: "Đang phục vụ",
    OUT_OF_SERVICE: "Ngừng phục vụ",
    MAINTENANCE: "Đang bảo trì",
    DRAINING: "Đang xử lý phiên hiện có",
  })[value] || value;
export async function stations(context) {
  const u = ui(context),
    { h, target } = u;
  const records = h("div", { class: "p2-list" });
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
      for (const station of list(data))
        records.append(
          u.card(
            station.name,
            station.address || "Trạm được phân công",
            u.button("Cấu hình trạm", () => detail(station.stationId)),
          ),
        );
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
    u.dialog(
      "Thêm trạm sạc",
      u.note(
        "Trạm và cổng mới chỉ nhận đặt sau khi khai báo thiết bị, có tín hiệu và được bật phục vụ.",
      ),
      u.form(
        [
          u.field("Mã trạm", "code", "", { maxlength: 80 }),
          ...metadataFields(),
          u.field("Giá ban đầu (VND/kWh)", "price", "3500", {
            type: "number",
            min: 1,
            step: 1,
          }),
          ...openingFields(u),
          u.reason(),
        ],
        "Tạo trạm",
        async (f) => {
          const created = await u.post("/operator/stations", {
            code: u.value(f, "code"),
            ...metadata(f),
            openingWindows: openingBody(u, f),
            initialTariff: { priceVndPerKwh: u.value(f, "price") },
            reason: u.value(f, "reason"),
          });
          await refresh();
          await detail(created.stationId);
        },
      ),
    );
  }
  async function detail(id) {
    const station = await u.api(`/operator/stations/${enc(id)}/config`);
    const content = h("div", { class: "p2-list" });
    u.dialog(
      station.name,
      u.note(
        `${service(station.serviceStatus)}. Chỉ bật phục vụ khi đã có tín hiệu thiết bị hợp lệ.`,
      ),
      u.actions(
        u.button("Sửa thông tin", () =>
          u.dialog(
            "Thông tin trạm",
            u.form(
              [...metadataFields(station), u.reason()],
              "Lưu thông tin",
              async (f) => {
                await u.post(`/operator/stations/${enc(id)}/update`, {
                  expectedVersion: station.configVersion,
                  ...metadata(f),
                  reason: u.value(f, "reason"),
                });
                await detail(id);
              },
            ),
          ),
        ),
        u.button("Thêm trụ", () => addPillar(station)),
        u.button("Bật phục vụ trạm", () =>
          activate("stations", id, station.configVersion, () => detail(id)),
        ),
        u.button("Giờ mở / bảo trì", () =>
          beginChange(
            context,
            {
              type: "STATION",
              id,
              version: station.configVersion,
              stationId: id,
              openingWindows: station.openingWindows,
            },
            () => detail(id),
          ),
        ),
      ),
      content,
    );
    for (const pillar of station.pillars || []) {
      const ports = h("div", { class: "p2-port-list" });
      content.append(
        u.card(
          pillar.label || pillar.code,
          service(pillar.serviceStatus),
          u.actions(
            u.button("Thêm cổng", () => addPort(station, pillar)),
            u.button("Sửa tên trụ", () =>
              rename("pillars", pillar.pillarId, pillar, () => detail(id)),
            ),
            u.button("Bật phục vụ trụ", () =>
              activate("pillars", pillar.pillarId, pillar.version, () =>
                detail(id),
              ),
            ),
            u.button("Bảo trì trụ", () =>
              beginChange(
                context,
                {
                  type: "PILLAR",
                  id: pillar.pillarId,
                  version: pillar.version,
                  stationId: id,
                },
                () => detail(id),
              ),
            ),
          ),
          ports,
        ),
      );
      for (const port of pillar.ports || []) {
        const connected =
          port.lastSignalAt &&
          Date.now() - Date.parse(port.lastSignalAt) <= 120000;
        ports.append(
          u.card(
            port.label || port.code,
            `${port.connectorType} — ${Number(port.ratedPowerW) / 1000} kW — ${connected ? service(port.serviceStatus) : "Chờ tín hiệu thiết bị"}`,
            u.actions(
              u.button("Sửa tên cổng", () =>
                rename("ports", port.portId, port, () => detail(id)),
              ),
              u.button("Bật phục vụ cổng", () =>
                activate("ports", port.portId, port.version, () => detail(id)),
              ),
              u.button("Thông số / bảo trì", () =>
                beginChange(
                  context,
                  {
                    type: "PORT",
                    id: port.portId,
                    version: port.version,
                    stationId: id,
                    ...port,
                  },
                  () => detail(id),
                ),
              ),
            ),
          ),
        );
      }
    }
    if (!station.pillars?.length)
      content.append(
        u.note("Chưa có trụ. Thêm trụ rồi khai báo cổng để kết nối mô phỏng."),
      );
    content.append(u.button("Làm mới tín hiệu", () => detail(id)));
  }
  function activate(kind, id, version, done) {
    u.confirm(
      "Bật phục vụ",
      "Hệ thống sẽ kiểm tra tín hiệu, bàn giao và các điều kiện vận hành trước khi nhận đặt mới.",
      async (reason) => {
        await u.post(`/operator/${kind}/${enc(id)}/activate`, {
          expectedVersion: version,
          reason,
        });
        await refresh();
        await done();
      },
    );
  }
  function rename(kind, id, data, done) {
    u.dialog(
      "Đổi tên hiển thị",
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
          await done();
        },
      ),
    );
  }
  function addPillar(station) {
    u.dialog(
      "Thêm trụ sạc",
      u.form(
        [u.field("Mã trụ", "code"), u.field("Tên trụ", "label"), u.reason()],
        "Thêm trụ",
        async (f) => {
          await u.post(`/operator/stations/${enc(station.stationId)}/pillars`, {
            code: u.value(f, "code"),
            label: u.value(f, "label"),
            reason: u.value(f, "reason"),
          });
          await detail(station.stationId);
        },
      ),
    );
  }
  function addPort(station, pillar) {
    u.dialog(
      "Thêm cổng sạc",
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
          await detail(station.stationId);
        },
      ),
    );
  }
  await refresh();
}
