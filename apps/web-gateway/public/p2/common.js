export const list = (data) =>
  Array.isArray(data) ? data : data.items || data.stations || [];
export const enc = encodeURIComponent;
export const vnDate = (date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
export function ui(context) {
  const { h, api, button, showError } = context;
  const field = (label, name, value = "", attrs = {}) => {
    const input = h("input", { name, value, required: true, ...attrs });
    if (attrs.required === false) input.removeAttribute("required");
    return h("label", {}, label, input);
  };
  const select = (label, name, choices, value) =>
    h(
      "label",
      {},
      label,
      h(
        "select",
        { name },
        choices.map(([v, text]) => {
          const option = h("option", { value: v }, text);
          option.selected = v === value;
          return option;
        }),
      ),
    );
  const check = (label, name, value = false) => {
    const input = h("input", { type: "checkbox", name });
    input.checked = value;
    return h("label", { class: "p2-check" }, input, label);
  };
  const value = (form, name) =>
    form.elements.namedItem(name)?.value.trim() || "";
  const checked = (form, name) =>
    form.elements.namedItem(name)?.checked === true;
  const form = (fields, label, submit) => {
    const errors = h("div", { role: "alert" });
    const submitButton = h(
      "button",
      { type: "submit", class: "button primary" },
      label,
    );
    const node = h(
      "form",
      { class: "p2-form" },
      h("div", { class: "form-grid" }, fields),
      errors,
      submitButton,
    );
    node.addEventListener("submit", async (e) => {
      e.preventDefault();
      errors.replaceChildren();
      await context.withBusyButton(
        submitButton,
        () => submit(node),
        (error) => showError(error, errors),
      );
    });
    return node;
  };
  const note = (text, warning = false) =>
    h("p", { class: `info-box${warning ? " warning-box" : ""}` }, text);
  const load = async (target, action) => {
    target.replaceChildren(
      h("p", { role: "status", class: "muted" }, "Đang tải…"),
    );
    try {
      await action();
    } catch (error) {
      showError(error, target);
    }
  };
  const card = (title, subtitle, ...children) =>
    h(
      "article",
      { class: "p2-record" },
      h(
        "div",
        { class: "p2-record-heading" },
        h(
          "div",
          {},
          h("h3", {}, title),
          subtitle ? h("p", { class: "muted" }, subtitle) : null,
        ),
      ),
      ...children,
    );
  const actions = (...children) => h("div", { class: "p2-actions" }, children);
  const post = (path, body) => api(path, { method: "POST", body });
  const dialog = (title, ...children) => {
    context.openDialog(title);
    context.dialogContent().replaceChildren(...children);
  };
  const confirm = (title, text, action) =>
    dialog(
      title,
      note(text, true),
      form(
        [field("Lý do", "reason", "", { maxlength: 200 })],
        "Xác nhận",
        async (f) => {
          await action(value(f, "reason"));
          if (f.isConnected) context.closeDialog();
          context.notify("Đã cập nhật.");
        },
      ),
    );
  const reasonField = () => field("Lý do", "reason", "", { maxlength: 200 });
  const more = (target, cursor, fetchPage, append) => {
    if (!cursor) return;
    const control = button("Xem thêm", async () => {
      const page = await fetchPage(cursor);
      control.remove();
      append(page);
    });
    target.append(control);
  };
  return {
    ...context,
    field,
    select,
    check,
    value,
    checked,
    form,
    reason: reasonField,
    note,
    load,
    card,
    actions,
    post,
    dialog,
    confirm,
    more,
  };
}
export function openingFields(u, windows) {
  const days = [
    "Chủ nhật",
    "Thứ hai",
    "Thứ ba",
    "Thứ tư",
    "Thứ năm",
    "Thứ sáu",
    "Thứ bảy",
  ];
  const clock = (minute) =>
    `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return days.map((label, day) =>
    u.field(
      `${label} (giờ mở–đóng)`,
      `hours${day}`,
      windows
        ? windows
            .filter((w) => w.dayOfWeek === day)
            .map((w) => `${clock(w.startMinute)}-${clock(w.endMinute)}`)
            .join(", ")
        : "00:00-24:00",
      {
        required: false,
        placeholder: "08:00-12:00, 13:00-22:00; để trống nếu đóng",
      },
    ),
  );
}
export function openingBody(u, form) {
  const result = [];
  for (let day = 0; day < 7; day++) {
    const text = u.value(form, `hours${day}`);
    if (!text) continue;
    for (const segment of text.split(",")) {
      const m = /^\s*(\d{2}):(\d{2})\s*-\s*(\d{2}):(\d{2})\s*$/.exec(segment);
      if (!m)
        throw new Error(
          "Giờ mở cửa dùng dạng 08:00-22:00; các khoảng cách nhau bằng dấu phẩy.",
        );
      const start = Number(m[1]) * 60 + Number(m[2]),
        end = Number(m[3]) * 60 + Number(m[4]);
      if (
        Number(m[2]) > 59 ||
        Number(m[4]) > 59 ||
        start >= 1440 ||
        end > 1440 ||
        start === end
      )
        throw new Error("Khoảng giờ mở cửa không hợp lệ.");
      if (end > start)
        result.push({ dayOfWeek: day, startMinute: start, endMinute: end });
      else {
        result.push({ dayOfWeek: day, startMinute: start, endMinute: 1440 });
        if (end)
          result.push({
            dayOfWeek: (day + 1) % 7,
            startMinute: 0,
            endMinute: end,
          });
      }
    }
  }
  return result;
}
