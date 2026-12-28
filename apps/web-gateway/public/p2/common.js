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
    context.dialogContent().replaceChildren(
      ...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
    );
  };
  const confirm = (title, text, action, defaultReason = "") =>
    dialog(
      title,
      note(text, true),
      form(
        [field("Lý do", "reason", defaultReason, { maxlength: 200 })],
        "Xác nhận",
        async (f) => {
          await action(value(f, "reason"));
          if (f.isConnected) context.closeDialog();
          context.notify("Đã cập nhật.");
        },
      ),
    );
  const reasonField = (defaultValue = "") =>
    field("Lý do", "reason", defaultValue, { maxlength: 200 });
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
  const { h } = u;
  const days = [
    ["CN", "Chủ nhật"],
    ["T2", "Thứ hai"],
    ["T3", "Thứ ba"],
    ["T4", "Thứ tư"],
    ["T5", "Thứ năm"],
    ["T6", "Thứ sáu"],
    ["T7", "Thứ bảy"],
  ];
  const clock = (minute) =>
    `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

  const CLOCK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;
  let activeTimePop = null;
  let activeTimeBtn = null;
  function closeTimePop() {
    if (activeTimePop) {
      activeTimePop.remove();
      activeTimePop = null;
    }
    if (activeTimeBtn) {
      activeTimeBtn.classList.remove("is-open");
      activeTimeBtn = null;
    }
  }
  document.addEventListener("click", (e) => {
    if (
      activeTimePop &&
      !activeTimePop.contains(e.target) &&
      activeTimeBtn &&
      !activeTimeBtn.contains(e.target)
    ) {
      closeTimePop();
    }
  });

  function createTimeControl(initialValue, ariaLabel, onPick) {
    let val = initialValue;
    const btn = h("button", {
      type: "button",
      class: "sch-time-btn",
      "aria-label": ariaLabel,
    });
    const renderBtn = () => {
      btn.innerHTML = `${CLOCK_SVG}<span>${val}</span>`;
    };
    renderBtn();

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasSame = activeTimeBtn === btn;
      closeTimePop();
      if (wasSame) return;

      let [curH, curM] = val.split(":");
      const pop = h("div", { class: "sch-time-pop" });
      const headVal = h("span", { style: "color:var(--forest)" }, val);
      const hourList = h("div", { class: "sch-time-list" });
      const minList = h("div", { class: "sch-time-list mins" });

      const update = (nh, nm) => {
        curH = nh;
        curM = nm;
        val = `${curH}:${curM}`;
        headVal.textContent = val;
        renderBtn();
        onPick(val);
        drawLists();
      };

      const drawLists = () => {
        hourList.replaceChildren(
          ...Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")).map((hh) =>
            h(
              "button",
              {
                type: "button",
                class: `sch-time-opt${hh === curH ? " is-selected" : ""}`,
                onclick: () => update(hh, curM),
              },
              hh,
            ),
          ),
        );
        minList.replaceChildren(
          ...["00", "15", "30", "45"].map((mm) =>
            h(
              "button",
              {
                type: "button",
                class: `sch-time-opt${mm === curM ? " is-selected" : ""}`,
                onclick: () => {
                  update(curH, mm);
                  closeTimePop();
                },
              },
              `:${mm}`,
            ),
          ),
        );
      };
      drawLists();

      pop.append(
        h("div", { class: "sch-time-pop-head" }, h("span", {}, ariaLabel), headVal),
        h(
          "div",
          { class: "sch-time-cols" },
          h("div", {}, h("div", { class: "sch-time-col-label" }, "Giờ"), hourList),
          h("div", {}, h("div", { class: "sch-time-col-label" }, "Phút"), minList),
        ),
      );
      const rect = btn.getBoundingClientRect();
      pop.style.inset = "auto";
      const spaceBelow = window.innerHeight - rect.bottom - 10;
      pop.style.left = `${Math.max(10, Math.min(rect.left, window.innerWidth - 256))}px`;
      if (spaceBelow < 250 && rect.top > 250) {
        pop.style.bottom = `${window.innerHeight - rect.top + 6}px`;
      } else {
        pop.style.top = `${rect.bottom + 6}px`;
      }
      // A body-level popup is inert while a modal dialog is open.
      const host = btn.closest("dialog");
      pop.addEventListener("click", event => event.stopPropagation());
      if (host && pop.showPopover) {
        pop.setAttribute("popover", "manual");
        btn.parentElement.append(pop);
        pop.showPopover();
      } else if (host) {
        pop.style.cssText = "position:static;width:100%";
        btn.closest(".sch-row").append(pop);
      } else {
        document.body.append(pop);
      }
      btn.classList.add("is-open");
      activeTimePop = pop;
      activeTimeBtn = btn;
    });

    return {
      el: h("div", { class: "sch-time-wrap" }, btn),
      get value() {
        return val;
      },
      set value(v) {
        val = v;
        renderBtn();
      },
    };
  }

  const dayControllers = [];

  const rows = days.map(([shortName, fullName], day) => {
    const existing = windows
      ? windows.filter((w) => w.dayOfWeek === day)
      : [{ startMinute: 0, endMinute: 1440 }];

    let isOpen = existing.length > 0;
    let is24h =
      isOpen &&
      existing.length === 1 &&
      existing[0].startMinute === 0 &&
      existing[0].endMinute === 1440;
    let startStr =
      isOpen && !is24h ? clock(existing[0].startMinute) : "06:00";
    let endStr =
      isOpen && !is24h
        ? existing[0].endMinute >= 1440
          ? "23:30"
          : clock(existing[0].endMinute)
        : "22:00";

    const hiddenInput = h("input", {
      type: "hidden",
      name: `hours${day}`,
      value: !isOpen ? "" : is24h ? "00:00-24:00" : `${startStr}-${endStr}`,
    });

    const toggleBtn = h("button", {
      type: "button",
      class: `sch-day-pill${isOpen ? " is-on" : ""}`,
      title: `Bật/tắt lịch mở cửa ${fullName}`,
    }, shortName);

    const openTime = createTimeControl(startStr, `Giờ mở ${fullName}`, (v) => {
      startStr = v;
      is24h = false;
      sync();
    });
    const closeTime = createTimeControl(endStr, `Giờ đóng ${fullName}`, (v) => {
      endStr = v;
      is24h = false;
      sync();
    });

    const btn24h = h(
      "button",
      {
        type: "button",
        class: `sch-24h-btn${is24h ? " is-active" : ""}`,
      },
      "24/24",
    );

    const statusBadge = h("span", { class: "sch-closed-tag" }, "Đóng cửa");
    const clockGroup = h(
      "div",
      { class: "sch-clock-group" },
      openTime.el,
      h("span", { class: "sch-arrow" }, "→"),
      closeTime.el,
    );

    const rowEl = h(
      "div",
      { class: `sch-row${isOpen ? "" : " is-closed"}` },
      hiddenInput,
      h(
        "div",
        { class: "sch-day-col" },
        toggleBtn,
        h("span", { class: "sch-day-name" }, fullName),
      ),
      h(
        "div",
        { class: "sch-controls" },
        btn24h,
        clockGroup,
        statusBadge,
      ),
    );

    function sync() {
      toggleBtn.classList.toggle("is-on", isOpen);
      rowEl.classList.toggle("is-closed", !isOpen);
      btn24h.classList.toggle("is-active", isOpen && is24h);
      btn24h.hidden = !isOpen;
      clockGroup.hidden = !isOpen || is24h;
      statusBadge.hidden = isOpen;
      if (!isOpen) hiddenInput.value = "";
      else if (is24h) hiddenInput.value = "00:00-24:00";
      else hiddenInput.value = `${openTime.value || "06:00"}-${closeTime.value || "22:00"}`;
    }

    toggleBtn.addEventListener("click", () => {
      isOpen = !isOpen;
      sync();
    });
    btn24h.addEventListener("click", () => {
      is24h = !is24h;
      sync();
    });

    sync();
    dayControllers.push({
      day,
      apply(open, fullDay, from, to) {
        isOpen = open;
        is24h = fullDay;
        if (from) {
          startStr = from;
          openTime.value = from;
        }
        if (to) {
          endStr = to;
          closeTime.value = to;
        }
        sync();
      },
    });
    return rowEl;
  });

  const presets = h(
    "div",
    { class: "sch-presets" },
    h(
      "button",
      {
        type: "button",
        class: "st-preset-chip",
        onclick: () => dayControllers.forEach((d) => d.apply(true, true)),
      },
      "Mở 24/7 cả tuần",
    ),
    h(
      "button",
      {
        type: "button",
        class: "st-preset-chip",
        onclick: () =>
          dayControllers.forEach((d) => d.apply(true, false, "06:00", "22:00")),
      },
      "Cả tuần (06:00 – 22:00)",
    ),
    h(
      "button",
      {
        type: "button",
        class: "st-preset-chip",
        onclick: () =>
          dayControllers.forEach((d) =>
            d.apply(d.day >= 1 && d.day <= 5, false, "07:00", "21:00"),
          ),
      },
      "Thứ 2 – Thứ 6 (07:00 – 21:00)",
    ),
  );

  return [
    h(
      "div",
      { class: "sch-picker p2-full" },
      presets,
      h("div", { class: "sch-grid" }, ...rows),
    ),
  ];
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
