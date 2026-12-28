import { ui, list, enc } from "./common.js";
export async function accounts(context) {
  const u = ui(context),
    { target, h } = u;
  target.replaceChildren();
  const records = h("div", { class: "p2-list" });
  const draw = (data) => {
    for (const a of list(data))
      records.append(
        u.card(
          a.identifier,
          `${a.role === "ADMIN" ? "Quản trị viên" : a.role === "MANAGER" ? "Quản lý" : "Khách hàng"} — ${a.active ? "Đang hoạt động" : "Đã khóa"}`,
          u.actions(
            u.button("Phân quyền", () => access(a)),
            a.accountId === u.getUser().accountId ? null :
            u.button(a.active ? "Khóa tài khoản" : "Mở khóa", () =>
              u.confirm(
                a.active ? "Khóa tài khoản" : "Mở khóa",
                a.active
                  ? "Các phiên đăng nhập hiện tại sẽ bị thu hồi. Phiên sạc đang chạy được giữ nguyên."
                  : "Người dùng cần đăng nhập lại sau khi mở khóa.",
                async (reason) => {
                  await u.post(
                    `/admin/accounts/${enc(a.accountId)}/${a.active ? "lock" : "unlock"}`,
                    { expectedVersion: a.version, reason },
                  );
                  await refresh();
                },
              ),
            ),
          ),
        ),
      );
    u.more(
      records,
      data.nextCursor,
      (cursor) =>
        u.api(`/admin/accounts?${new URLSearchParams({ ...query(), cursor })}`),
      draw,
    );
    if (!records.childElementCount)
      records.append(u.note("Chưa có tài khoản phù hợp."));
  };
  const query = () =>
    filter.elements.identifier.value.trim()
      ? { identifier: filter.elements.identifier.value.trim() }
      : {};
  const refresh = () =>
    u.load(records, async () => {
      const data = await u.api(
        `/admin/accounts?${new URLSearchParams(query())}`,
      );
      records.replaceChildren();
      draw(data);
    });
  const filter = u.form(
    [u.field("Tìm tài khoản", "identifier", "", { required: false })],
    "Tìm",
    refresh,
  );
  target.append(
    u.actions(
      u.button("Tạo tài khoản", () => create(), "primary"),
      u.button("Cấp quyền theo trạm", grants),
    ),
    filter,
    records,
  );
  function accountForm(fields, label, submit) {
    const form = u.form(fields, label, submit);
    const role = form.elements.namedItem("role");
    const permission = form.elements.namedItem("stationCreate");
    if (permission) {
      const sync = () => {
        const manager = role.value === "MANAGER";
        permission.disabled = !manager;
        permission.closest("label").hidden = !manager;
        if (!manager) permission.checked = false;
      };
      role.addEventListener("change", sync);
      sync();
    }
    return form;
  }
  function flags(form, role) {
    return {
      stationCreate: role === "MANAGER" && u.checked(form, "stationCreate"),
      auditRead: role === "ADMIN" && u.checked(form, "auditRead"),
    };
  }
  function access(a) {
    const roles =
      a.role === "ADMIN"
        ? [["ADMIN", "Quản trị viên"]]
        : [
            ["CUSTOMER", "Khách hàng"],
            ["MANAGER", "Quản lý"],
          ];
    const fields = [u.select("Vai trò", "role", roles, a.role)];
    fields.push(
      a.role === "ADMIN"
        ? u.check("Cho phép xem nhật ký", "auditRead", a.flags?.auditRead)
        : u.check(
            "Cho phép tạo trạm (chỉ quản lý)",
            "stationCreate",
            a.flags?.stationCreate,
          ),
      u.reason(),
    );
    u.dialog(
      `Phân quyền ${a.identifier}`,
      accountForm(fields, "Lưu quyền", async (f) => {
        const role = u.value(f, "role");
        await u.post(`/admin/accounts/${enc(a.accountId)}/access`, {
          expectedVersion: a.version,
          role,
          flags: flags(f, role),
          reason: u.value(f, "reason"),
        });
        u.closeDialog();
        await refresh();
      }),
    );
  }
  function create() {
    u.dialog(
      "Tạo tài khoản",
      accountForm(
        [
          u.field("Tài khoản", "identifier", "", {
            maxlength: 120,
            autocomplete: "off",
          }),
          u.field("Mật khẩu ban đầu", "password", "", {
            type: "password",
            maxlength: 256,
            autocomplete: "new-password",
          }),
          u.select(
            "Vai trò",
            "role",
            [
              ["CUSTOMER", "Khách hàng"],
              ["MANAGER", "Quản lý"],
            ],
            "MANAGER",
          ),
          u.check("Cho phép tạo trạm (chỉ quản lý)", "stationCreate"),
          u.reason(),
        ],
        "Tạo tài khoản",
        async (f) => {
          const role = u.value(f, "role");
          await u.post("/admin/accounts", {
            identifier: u.value(f, "identifier"),
            password: f.elements.password.value,
            role,
            flags: flags(f, role),
            reason: u.value(f, "reason"),
          });
          f.elements.password.value = "";
          u.closeDialog();
          await refresh();
        },
      ),
    );
  }
  async function allPages(path, query = {}) {
    const items = [],
      seen = new Set();
    let cursor;
    do {
      const data = await u.api(
        `${path}?${new URLSearchParams({ ...query, limit: 50, ...(cursor ? { cursor } : {}) })}`,
      );
      items.push(...list(data));
      cursor = data.nextCursor;
      if (cursor && seen.has(cursor))
        throw new Error(
          "Không thể tải đầy đủ danh sách quyền. Vui lòng làm mới.",
        );
      if (cursor) seen.add(cursor);
    } while (cursor);
    return items;
  }
  async function grants() {
    u.dialog("Quyền quản lý trạm", u.note("Đang tải danh sách…"));
    try {
      const [s, m] = await Promise.all([
        allPages("/admin/stations"),
        allPages("/admin/accounts", { role: "MANAGER" }),
      ]);
      if (!s.length || !m.length)
        return u.dialog(
          "Quyền quản lý trạm",
          u.note("Cần có trạm và tài khoản quản lý trước khi cấp quyền."),
        );
      const result = h("div", { class: "p2-list" });
      const selector = u.form(
        [
          u.select(
            "Trạm",
            "stationId",
            s.map((v) => [v.stationId, v.name]),
            s[0].stationId,
          ),
        ],
        "Xem quyền",
        async (f) => renderGrants(u.value(f, "stationId")),
      );
      async function renderGrants(stationId) {
        const grants = await allPages(
          `/admin/stations/${enc(stationId)}/grants`,
        );
        result.replaceChildren(
          ...m.map((manager) => {
            const grant = grants.find(
              (g) => g.accountId === manager.accountId,
            ) || { version: 0, enabled: false };
            return u.card(
              manager.identifier,
              grant.enabled ? "Đang được cấp quyền" : "Chưa được cấp quyền",
              u.form(
                [
                  u.check("Quản lý trạm này", "enabled", grant.enabled),
                  u.check("Xử lý sự cố", "resolve", grant.canResolveSession),
                  u.check(
                    "Đối soát thanh toán",
                    "verify",
                    grant.canVerifyPayment,
                  ),
                  u.reason(),
                ],
                "Lưu quyền trạm",
                async (f) => {
                  await u.post(
                    `/admin/stations/${enc(stationId)}/grants/${enc(manager.accountId)}`,
                    {
                      expectedVersion: grant.version,
                      enabled: u.checked(f, "enabled"),
                      canResolveSession: u.checked(f, "resolve"),
                      canVerifyPayment: u.checked(f, "verify"),
                      reason: u.value(f, "reason"),
                    },
                  );
                  await renderGrants(stationId);
                },
              ),
            );
          }),
        );
      }
      u.dialog("Quyền quản lý trạm", selector, result);
      await renderGrants(s[0].stationId);
    } catch (e) {
      u.showError(e, u.dialogContent());
    }
  }
  await refresh();
}
