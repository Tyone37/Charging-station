export function installBookingPicker(form, { h, icon, localTime, toIso, onChange }) {
  const { startAt, endAt } = form.elements;
  const slot = 30 * 60 * 1000;
  const stamp = input => Date.parse(toIso(input.value));
  const fields = [startAt, endAt];
  const dialog = h("dialog", { class: "booking-picker", "aria-labelledby": "picker-title" });
  document.body.append(dialog);
  const button = (label, onclick, attrs = {}) =>
    h("button", { type: "button", onclick, ...attrs }, label);
  const triggers = fields.map((field, index) => {
    const trigger = button("", () => open(index), {
      class: "date-trigger", "aria-haspopup": "dialog",
    });
    field.type = "hidden";
    field.after(trigger);
    return trigger;
  });
  function sync() {
    fields.forEach((field, index) => {
      const [date, time] = field.value.split("T");
      triggers[index].replaceChildren(date.split("-").reverse().join("/") + " · " + time, icon("calendar"));
    });
  }
  sync();

  function open(index) {
    const start = stamp(startAt);
    const first = index ? start + slot : (Math.floor(Date.now() / slot) + 1) * slot;
    const last = index ? start + 4 * slot : Date.now() + 168 * 3600000;
    const days = new Map();
    for (let t = first; t <= last; t += slot) {
      const date = localTime(t).slice(0, 10);
      if (!days.has(date)) days.set(date, []);
      days.get(date).push(t);
    }
    let chosen = Math.min(last, Math.max(first, stamp(fields[index])));
    chosen = Math.floor(chosen / slot) * slot;
    const dayGrid = h("div", { class: "picker-days" });
    const times = h("div", { class: "picker-times" });
    const preview = h("strong", { "aria-live": "polite" });
    function select(t) {
      chosen = t;
      const [day, time] = localTime(t).split("T");
      preview.textContent = day.split("-").reverse().join("/") + " · " + time;
      for (const item of dialog.querySelectorAll("[data-value]"))
        item.setAttribute("aria-pressed", String([day, String(t)].includes(item.dataset.value)));
    }
    function showDay(day) {
      const options = days.get(day);
      const match = options.find(t => localTime(t).slice(11) === localTime(chosen).slice(11));
      times.replaceChildren(...options.map(t =>
        button(localTime(t).slice(11), () => select(t), { "data-value": t })));
      select(match ?? options[0]);
      const active = times.querySelector('[aria-pressed="true"]');
      times.scrollTop = active.offsetTop - times.clientHeight / 2;
    }
    for (const day of days.keys()) {
      const weekday = ["CN","T2","T3","T4","T5","T6","T7"][new Date(day).getUTCDay()];
      const title = day === localTime(Date.now()).slice(0,10) ? "Hôm nay" : weekday;
      dayGrid.append(button([h("small", {}, title), day.slice(5).split("-").reverse().join("/")],
        () => showDay(day), { "data-value": day }));
    }
    function confirm() {
      if (!index) endAt.value = localTime(chosen + stamp(endAt) - start);
      fields[index].value = localTime(chosen);
      sync();
      dialog.close();
      if (typeof onChange === "function") onChange();
    }
    dialog.replaceChildren(
      h(
        "header",
        { class: "picker-header" },
        h("span", { class: "picker-header-icon", "aria-hidden": "true" }, icon("calendar")),
        h(
          "div",
          {},
          h("h2", { id: "picker-title" }, index ? "Chọn giờ kết thúc" : "Chọn giờ bắt đầu"),
          h("p", { class: "muted" }, index ? "Thời lượng từ 30 đến 120 phút · Giờ Việt Nam" : "Đặt trước tối đa 7 ngày · Giờ Việt Nam"),
        ),
      ),
      h(
        "section",
        { class: "picker-section" },
        h("div", { class: "picker-section-title" }, icon("calendar"), h("span", {}, "Chọn ngày")),
        dayGrid,
      ),
      h(
        "section",
        { class: "picker-section" },
        h("div", { class: "picker-section-title" }, icon("clock"), h("span", {}, "Chọn khung giờ")),
        times,
      ),
      h(
        "div",
        { class: "picker-preview-bar" },
        h("span", { class: "picker-preview-label" }, icon("check"), "Đã chọn"),
        preview,
      ),
      h("footer", {}, button("Hủy", () => dialog.close(), { class: "button secondary" }),
        button([icon("check"), h("span", {}, "Xác nhận")], confirm, { class: "button primary" })));
    dialog.showModal();
    showDay(localTime(chosen).slice(0,10));
  }
  return { sync, destroy: () => dialog.remove() };
}

