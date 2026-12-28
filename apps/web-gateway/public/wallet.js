const labels = {
  NOT_ACTIVATED: "Chưa kích hoạt",
  ACTIVE: "Đang hoạt động",
  LOCKED: "Tạm khóa do sai PIN",
  SUSPENDED: "Đã đình chỉ",
  FROZEN: "Đã tự khóa",
  CLOSED: "Đã đóng",
  PENDING: "Chờ thanh toán",
  PROCESSING: "Đang hoàn tiền",
  FAILED: "Không thành công",
  SUCCEEDED: "Thành công",
  CANCELED: "Đã hủy",
  activate: "Kích hoạt ví",
  reactivate: "Kích hoạt lại ví",
  change: "Đổi PIN",
  reset: "Đặt lại PIN",
  lock: "Tạm khóa ví",
  unlock: "Mở khóa ví",
  close: "Đóng ví",
  deposit: "Nạp tiền",
  refund: "Hoàn tiền về thẻ",
  pay: "Thanh toán",
  payAll: "Thanh toán tất cả bằng ví",
};

const paths = {
  deposit: "M12 3v12m-5-5 5 5 5-5M4 14v4a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-4",
  refund: "M20 10V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h4M3 9h17m-4 5-4 4 4 4m-4-4h6a3 3 0 0 0 3-3",
  pay: "M14 2 4 14h7l-1 8 10-12h-7z",
  lock: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zm-3-10 2 2 4-4",
  eye: "M2 12Q12 -2 22 12 12 26 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  eyeOff: "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22",
  export: "M12 15V3m-5 5 5-5 5 5M4 15v6h16v-6",
  refresh: "M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5",
  chevron: "m6 9 6 6 6-6",
  calendar: "M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  check: "M20 6 9 17l-5-5",
  checkAll: "M18 6 7 17l-5-5m20-2-7.5 7.5L13 16",
  key: "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4",
  padlock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4m-4 4v2",
  unlock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 7.46-2",
  closeWallet: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9.5 9.5l5 5m0-5-5 5",
  chevronRight: "m9 18 6-6-6-6",
};

function symbol(name, extraClass = "") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", extraClass ? `wallet-symbol ${extraClass}` : "wallet-symbol");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", paths[name] || paths.pay);
  svg.append(path);
  return svg;
}

const day = (timestamp) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }).format(timestamp);
const fmtNumber = (digits) => {
  const clean = String(digits ?? "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  return clean ? clean.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "";
};
const parseDigits = (text) => {
  const clean = String(text ?? "").replace(/\D/g, "");
  return clean ? Number(clean) : 0;
};
const kind = (item) => (item.originalId ? "refund" : item.amount > 0 ? "deposit" : "pay");
const statusTone = (st) =>
  st === "SUCCEEDED" ? "ok" : st === "PENDING" || st === "PROCESSING" ? "warn" : st === "FAILED" ? "bad" : "neutral";

function download(rows) {
  const csv = rows
    .map((row) =>
      row.map((v) => '"' + String(v).replace(/^[=+@]/, "'$&").replaceAll('"', '""') + '"').join(","),
    )
    .join("\r\n");
  const link = document.createElement("a");
  link.download = "TramSac-" + day(Date.now()) + ".csv";
  link.href = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

/* Fixed 7-slot pagination window matching small-controls.md */
function buildPageWindow(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, "…", total];
  if (current >= total - 3) return [1, "…", total - 4, total - 3, total - 2, total - 1, total];
  return [1, "…", current - 1, current, current + 1, "…", total];
}

export function walletUI({ h, button, api, time, money, notify, showError, loadWallet, viewSession, showSuccess }) {
  const row = (...children) => h("div", { class: "fund-actions" }, ...children);
  const field = (text, input) => h("label", {}, text, input);
  const artwork = () => h("img", { class: "w-hero-art", src: "./assets/wallet-teal.webp", alt: "" });
  const pin = () =>
    h("input", {
      type: "password",
      inputmode: "numeric",
      pattern: "[0-9]{6}",
      maxlength: 6,
      required: "",
      autocomplete: "off",
      class: "fund-pin",
      placeholder: "••••••",
    });

  // Preserve filter/pagination/mask UI state across 8s background refreshes
  const viewState = {
    type: "",
    status: "",
    datePreset: "all", // all | today | week | month | custom
    customDate: "",
    page: 1,
    masked: false,
  };
  const PAGE_SIZE = 8;

  let outsideClickHandler = null;
  let escKeyHandler = null;
  let resizeHandler = null;

  function modal(title, parts, submit, action) {
    const dialog = h("dialog", { class: "fund-dialog", "aria-label": title });
    const error = h("div"),
      cancel = button("Quay lại", () => dialog.close());
    const ok = h("button", { class: "button primary", type: "submit" }, submit);
    const form = h("form", {}, h("h2", {}, title), parts, error, row(cancel, submit ? ok : null));
    dialog.append(form);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.oncancel = (e) => {
      if (ok.disabled) e.preventDefault();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (ok.disabled || !action) return;
      ok.disabled = cancel.disabled = true;
      ok.textContent = "Đang xử lý…";
      error.replaceChildren();
      try {
        const done = await action();
        dialog.close();
        if (done) await done();
      } catch (err) {
        if (!dialog.open) return showError(err);
        form.querySelectorAll(".fund-pin").forEach((input) => (input.value = ""));
        showError(err, error);
      } finally {
        ok.disabled = cancel.disabled = false;
        ok.textContent = submit;
      }
    };
    dialog.showModal();
    return dialog;
  }

  function security(action) {
    const password = h("input", { type: "password", autocomplete: "current-password", required: "", maxlength: 256 });
    const current = pin(),
      next = pin(),
      again = pin(),
      terms = h("input", { type: "checkbox", required: "" });
    const needsPass = ["activate", "reactivate", "reset", "unlock"].includes(action);
    const newPin = ["activate", "reactivate", "change", "reset"].includes(action);
    modal(
      labels[action],
      [
        action === "close" && h("p", {}, "Bạn có thể kích hoạt lại ngay bằng mật khẩu và PIN mới. Lịch sử được giữ nguyên. Mỗi ngày được đóng ví tối đa 3 lần."),
        action === "reactivate" && h("p", {}, "Xác nhận mật khẩu tài khoản và chọn PIN khác PIN cũ. Lịch sử giao dịch sẽ được giữ nguyên."),
        needsPass ? field("Mật khẩu tài khoản", password) : field("PIN hiện tại", current),
        newPin && [
          field("PIN mới · 6 chữ số", next),
          field("Nhập lại PIN", again),
          h("small", {}, "Tránh dãy số liên tiếp hoặc lặp lại. Nhập sai 5 lần sẽ khóa ví 15 phút."),
        ],
        (action === "activate" || action === "reactivate") &&
          h(
            "label",
            { class: "fund-terms" },
            terms,
            "Tôi đồng ý dùng ví để thanh toán phiên sạc và chỉ hoàn tiền về thẻ đã nạp. Đây là môi trường thử nghiệm.",
          ),
      ],
      "Xác nhận",
      async () => {
        if (newPin && next.value !== again.value) throw Error("Hai mã PIN chưa khớp.");
        await api("/wallet/security", {
          method: "POST",
          body: {
            action,
            ...(needsPass ? { password: password.value } : { pin: current.value }),
            ...(newPin ? { newPin: next.value } : {}),
            terms: terms.checked,
          },
        });
        return async () => {
          await loadWallet();
          showSuccess(labels[action] + " thành công", "Đã cập nhật bảo mật ví.");
        };
      },
    );
  }

  function authorize(action, amount, info, send, done) {
    const code = pin();
    modal(
      labels[action],
      [
        h("strong", { class: "fund-amount" }, money(amount)),
        h("p", {}, info),
        field("PIN ví · 6 chữ số", code),
        h("small", {}, "Quên PIN? Vào Ví của tôi → Bảo mật → Đặt lại PIN."),
      ],
      "Xác nhận",
      async () => {
        await send(code.value);
        return done;
      },
    );
  }

  function amountDialog(data, deposit, refund = false, prefill = 0) {
    const min = refund ? 1 : 20000,
      max = refund ? data.refundable : Math.min(5000000,data.topupRemaining ?? 5000000),
      step = refund ? 1 : 1000;
    const amount = h("input", {
      type: "text",
      inputmode: "numeric",
      autocomplete: "off",
      required: "",
      class: "w-money-input w-tabular",
      placeholder: refund ? "0" : "20.000",
      value: prefill ? fmtNumber(prefill) : "",
    });
    const amountWrap = h(
      "div",
      { class: "w-money-field" },
      amount,
      h("span", { class: "w-money-unit", "aria-hidden": "true" }, "₫"),
    );

    const previewValue = h("strong", { class: "w-preview-val w-tabular" });
    const previewBox = h(
      "div",
      { class: "w-preview-card", role: "status" },
      h("span", { class: "w-preview-label" }, "Khả dụng dự kiến"),
      previewValue,
    );

    const presetValues = (refund ? [50000, 100000, max] : [20000, 50000, 100000, 200000, 500000, 1000000]).filter(
      (v, i, a) => v >= min && v <= max && a.indexOf(v) === i,
    );
    const presetButtons = presetValues.map((v) => {
      const isMax = refund && v === max;
      const btn = h(
        "button",
        {
          type: "button",
          class: "w-preset-chip" + (isMax ? " is-max" : ""),
          onclick: () => {
            amount.value = fmtNumber(v);
            update();
            amount.focus();
          },
        },
        isMax ? [h("span", {}, "Tối đa"), h("strong", { class: "w-tabular" }, money(v))] : h("strong", { class: "w-tabular" }, money(v)),
      );
      btn.dataset.amount = String(v);
      return btn;
    });

    const update = () => {
      const val = parseDigits(amount.value);
      const projected = data.balance + (refund ? -1 : 1) * val;
      previewValue.textContent = money(projected);
      previewValue.classList.toggle("is-negative", projected < 0);
      presetButtons.forEach((b) => b.classList.toggle("is-active", Number(b.dataset.amount) === val));
    };

    amount.addEventListener("input", () => {
      const selStart = amount.selectionStart ?? amount.value.length;
      const digitsBeforeCursor = amount.value.slice(0, selStart).replace(/\D/g, "").length;
      const formatted = fmtNumber(amount.value);
      amount.value = formatted;
      let pos = 0,
        seen = 0;
      while (pos < formatted.length && seen < digitsBeforeCursor) {
        if (/\d/.test(formatted[pos])) seen++;
        pos++;
      }
      amount.setSelectionRange(pos, pos);
      update();
    });
    update();

    const hintEl = refund
      ? h(
          "small",
          { class: "w-amount-hint" },
          "Tối đa ",
          h("strong", { class: "w-em-num w-tabular" }, money(max)),
          ". Tiền được hoàn về thẻ gốc, ưu tiên lần nạp gần nhất. Một yêu cầu có thể tách thành nhiều khoản.",
        )
      : h(
          "small",
          { class: "w-amount-hint" },
          "Tối thiểu ",
          h("strong", { class: "w-em-num w-tabular" }, "20.000 ₫"),
          " · Tối đa ",
          h("strong", { class: "w-em-num w-tabular" }, money(max)+" lần này"),
          " · Bước ",
          h("strong", { class: "w-em-num w-tabular" }, "1.000 ₫"),
          ". Hạn mức ",
          h("strong", { class: "w-em-num" }, "10 triệu/ngày"),
          ", số dư tối đa ",
          h("strong", { class: "w-em-num" }, "20 triệu"),
          ".",
        );

    modal(
      refund ? labels.refund : labels.deposit,
      [
        field("Số tiền (VNĐ)", amountWrap),
        hintEl,
        presetButtons.length ? h("div", { class: "w-preset-grid" }, ...presetButtons) : null,
        previewBox,
      ],
      "Tiếp tục",
      async () => {
        const value = parseDigits(amount.value);
        if (!value || value < min) throw Error(`Số tiền tối thiểu là ${money(min)}.`);
        if (value > max) throw Error(`Số tiền tối đa cho phép là ${money(max)}.`);
        if (step > 1 && value % step !== 0) throw Error(`Số tiền phải là bội số của ${money(step)}.`);
        if (!refund) return () => deposit(value);
        return () =>
          authorize(
            "refund",
            value,
            "Khoản này sẽ được tạm giữ trong lúc Stripe xử lý.",
            (pinCode) => api("/wallet/refunds", { method: "POST", body: { amount: value, pin: pinCode } }),
            async () => {
              await loadWallet();
              notify("Đã gửi yêu cầu hoàn tiền về thẻ.");
            },
          );
      },
    );
  }

  function payAll(data) {
    const total = data.debts.reduce((sum, d) => sum + Number(d.amount), 0);
    if (!total || data.state !== "ACTIVE" || data.balance < total) return;
    authorize(
      "payAll",
      total,
      "Thanh toán " +
        data.debts.length +
        " hóa đơn trên tất cả các trang. Số dư sau thanh toán " +
        money(data.balance - total) +
        ".",
      (pinCode) => api("/wallet/pay-all", { method: "POST", body: { pin: pinCode, debtToken: data.debtToken } }),
      async () => {
        await loadWallet();
        showSuccess("Đã thanh toán tất cả", data.debts.length + " hóa đơn · " + money(total),
          data.debts.map(d=>({id:d.id,label:time(d.createdAt)+" · "+money(d.amount)+" · #"+d.id.slice(0,8)})));
      },
    );
  }

  function render(panel, data, deposit, quick) {
    const room=data.topupRemaining ?? 10000000;
    const canDeposit=room>=20000;
    if (outsideClickHandler) document.removeEventListener("click", outsideClickHandler);
    if (escKeyHandler) document.removeEventListener("keydown", escKeyHandler);
    if (resizeHandler) window.removeEventListener("resize", resizeHandler);

    const active = data.state === "ACTIVE",
      fresh = data.state === "NOT_ACTIVATED", closed = data.state === "CLOSED";
    const controls = active
      ? ["change", "reset", "lock", "close"]
      : data.state === "LOCKED"
        ? ["reset"]
        : data.state === "FROZEN"
          ? ["unlock"]
          : [];

    const securityMeta = {
      change: {
        icon: "key",
        tone: "teal",
        desc: "Cập nhật mã PIN 6 số mới bằng mã PIN hiện tại",
      },
      reset: {
        icon: "refresh",
        tone: "blue",
        desc: "Tạo lại mã PIN mới bằng mật khẩu tài khoản",
      },
      lock: {
        icon: "padlock",
        tone: "amber",
        desc: "Tạm ngưng chi tiêu và hoàn tiền cho đến khi mở lại",
      },
      unlock: {
        icon: "unlock",
        tone: "ok",
        desc: "Khôi phục hoạt động ví bằng mật khẩu tài khoản",
      },
      close: {
        icon: "closeWallet",
        tone: "danger",
        desc: "Đóng ví sau khi tất toán. Có thể kích hoạt lại ngay.",
      },
    };

    const openSecurityModal = () => {
      const regular = controls.filter((a) => a !== "close");
      const destructive = controls.filter((a) => a === "close");
      const makeOption = (action) => {
        const m = securityMeta[action] || { icon: "lock", tone: "teal", desc: "" };
        return h(
          "button",
          {
            type: "button",
            class: `w-sec-opt tone-${m.tone}`,
            onclick: () => {
              dialog.close();
              security(action);
            },
          },
          h("span", { class: `w-sec-icon tone-${m.tone}` }, symbol(m.icon)),
          h("span", { class: "w-sec-text" }, h("strong", {}, labels[action]), h("small", {}, m.desc)),
          symbol("chevronRight", "w-sec-arrow"),
        );
      };
      const dialog = modal("Bảo mật ví", [
        h("div", { class: "w-sec-list" }, ...regular.map(makeOption)),
        destructive.length ? h("div", { class: "w-sec-divider" }) : null,
        destructive.length ? h("div", { class: "w-sec-list" }, ...destructive.map(makeOption)) : null,
      ]);
    };

    // 1. Page Header (Option C: clean title + Refresh button; Security lives in sticky right rail)
    const refreshBtn = h(
      "button",
      {
        type: "button",
        class: "w-btn",
        onclick: () => {
          refreshBtn.classList.remove("is-spinning");
          void refreshBtn.offsetWidth;
          refreshBtn.classList.add("is-spinning");
          loadWallet();
        },
      },
      symbol("refresh"),
      "Làm mới",
    );
    const pageHead = h(
      "div",
      { class: "w-page-head" },
      h(
        "div",
        {},
        h("h1", {}, "Ví của tôi"),
        h("p", {}, "Quản lý số dư, tất toán hóa đơn sạc và theo dõi dòng tiền minh bạch."),
      ),
      h("div", { class: "w-head-actions" }, refreshBtn),
    );

    // 2. Right Sticky Rail — Block 3: Wallet Hero Card
    let heroCard;
    if (fresh || closed) {
      heroCard = h(
        "section",
        { class: "w-hero", "aria-label": closed ? labels.reactivate : "Kích hoạt Ví Trạm Sạc" },
        artwork(),
        h(
          "div",
          { class: "w-hero-body" },
          h("span", { class: "w-hero-status" }, h("span", { class: "w-live-dot" }), labels[data.state]),
          h("h2", { class: "w-hero-title" }, closed ? "Ví Trạm Sạc" : "Kích hoạt Ví Trạm Sạc"),
          h(
            "div",
            { class: "w-hero-sub" },
            closed ? "Bạn có thể kích hoạt lại ngay. Lịch sử giao dịch vẫn được giữ nguyên." : data.total
              ? "Số dư được giữ nguyên · " + money(data.total)
              : "Nạp qua Stripe Test, thanh toán phiên sạc một chạm và hoàn tiền về thẻ gốc.",
          ),
          h(
            "div",
            { class: "w-hero-actions" },
            h(
              "button",
              { type: "button", class: "w-hero-cta", onclick: () => security(closed ? "reactivate" : "activate") },
              symbol(closed ? "unlock" : "lock"),
              closed ? labels.reactivate : "Kích hoạt ví miễn phí",
            ),
          ),
        ),
      );
    } else {
      const valueEl = h(
        "div",
        { class: "w-hero-balance w-tabular" + (viewState.masked ? " is-masked" : "") },
        viewState.masked ? "••••••" : money(data.balance),
      );
      const breakdownEl = h(
        "div",
        { class: "w-hero-sub" },
        viewState.masked ? "Số dư đang được ẩn" : "Tổng " + money(data.total) + " · Tạm giữ " + money(data.held),
      );
      const eyeBtn = h(
        "button",
        {
          type: "button",
          class: "w-eye-btn",
          "aria-label": "Ẩn hoặc hiện số dư",
          onclick: () => {
            viewState.masked = !viewState.masked;
            valueEl.classList.toggle("is-masked", viewState.masked);
            valueEl.textContent = viewState.masked ? "••••••" : money(data.balance);
            breakdownEl.textContent = viewState.masked
              ? "Số dư đang được ẩn"
              : "Tổng " + money(data.total) + " · Tạm giữ " + money(data.held);
            eyeBtn.replaceChildren(symbol(viewState.masked ? "eyeOff" : "eye"));
          },
        },
        symbol(viewState.masked ? "eyeOff" : "eye"),
      );
      const statusBadge = h(
        "span",
        { class: "w-hero-status" + (active ? "" : " is-alert") },
        active ? h("span", { class: "w-live-dot" }) : null,
        labels[data.state] || data.state,
      );
      const depositBtn = h(
        "button",
        {
          type: "button",
          class: "w-hero-cta",
          disabled: !data.ready || !canDeposit,
          onclick: () => amountDialog(data, deposit, false),
        },
        symbol("deposit"),
        canDeposit ? "Nạp tiền" : "Đã chạm hạn mức",
      );
      const refundBtn = h(
        "button",
        {
          type: "button",
          class: "w-hero-cta secondary",
          disabled: !data.ready || !data.refundable || !!data.debts.length,
          onclick: () => amountDialog(data, deposit, true),
        },
        symbol("refund"),
        "Hoàn tiền",
      );

      heroCard = h(
        "section",
        { class: "w-hero", "aria-label": "Số dư ví" },
        artwork(),
        h(
          "div",
          { class: "w-hero-body" },
          h("div", { class: "w-hero-top" }, h("span", { class: "w-hero-label" }, "Số dư khả dụng"), eyeBtn, statusBadge),
          valueEl,
          breakdownEl,
          active && h("div", { class: "w-hero-actions" }, depositBtn, refundBtn),
          active &&
            !data.ready &&
            h("div", { class: "w-hero-note" }, "Stripe Test chưa sẵn sàng. Bạn vẫn có thể thanh toán bằng số dư ví."),
        ),
      );
    }

    // Mouse-follow specular sheen on Wallet Hero Card
    heroCard.addEventListener("mousemove", (e) => {
      const rect = heroCard.getBoundingClientRect();
      heroCard.style.setProperty("--mx", `${e.clientX - rect.left}px`);
      heroCard.style.setProperty("--my", `${e.clientY - rect.top}px`);
    });

    // 3. Right Sticky Rail — Block 4: Unpaid Bills Card
    const count = data.debts.length;
    const totalDue = data.debts.reduce((sum, d) => sum + Number(d.amount), 0);
    const dueCard = h(
      "section",
      { class: "w-card w-due-card" + (count ? " has-debt" : ""), "aria-label": "Hóa đơn chờ thanh toán" },
      h(
        "div",
        { class: "w-card-head" },
        h("h2", {}, "Hóa đơn chờ thanh toán"),
        h(
          "span",
          { class: "w-pill " + (count ? "warn" : "ok") },
          count ? h("span", { class: "w-live-dot" }) : null,
          count + " hóa đơn",
        ),
      ),
    );
    if (count) {
      const debtList = h("div", { class: "w-due-list" });
      const debtPages = Math.ceil(count / 2);
      let debtPage = 0;
      const posEl = h("span", { "aria-live": "polite" });
      const prevDebt = h(
        "button",
        { type: "button", class: "w-btn icon-sm", "aria-label": "Trang hóa đơn trước", onclick: () => showDebtPage(debtPage - 1) },
        "‹",
      );
      const nextDebt = h(
        "button",
        { type: "button", class: "w-btn icon-sm", "aria-label": "Trang hóa đơn sau", onclick: () => showDebtPage(debtPage + 1) },
        "›",
      );
      function showDebtPage(idx) {
        debtPage = Math.max(0, Math.min(debtPages - 1, idx));
        posEl.textContent = `${debtPage + 1} / ${debtPages}`;
        prevDebt.disabled = debtPage === 0;
        nextDebt.disabled = debtPage === debtPages - 1;
        debtList.replaceChildren(
          ...data.debts.slice(debtPage * 2, debtPage * 2 + 2).map((d) =>
            h(
              "div",
              { class: "w-due-item" },
              h(
                "div",
                { class: "w-due-item-meta" },
                h("strong", { class: "w-due-item-price w-tabular" }, money(d.amount)),
                h(
                  "small",
                  { class: "w-due-item-sub", title: "Mã hóa đơn · " + d.id },
                  time(d.createdAt) + " · #" + d.id.slice(0, 8),
                ),
              ),
              h(
                "button",
                {
                  type: "button",
                  class: "w-btn sm",
                  "aria-label": "Xem và thanh toán " + money(d.amount) + " · " + time(d.createdAt),
                  onclick: () => viewSession(d.sessionId),
                },
                "Thanh toán",
              ),
            ),
          ),
        );
      }
      showDebtPage(0);

      const missing = totalDue - data.balance;
      const limited = missing>0 && Math.max(20000,Math.ceil(missing/1000)*1000)>room;
      const direct = limited && data.ready && count===1 && totalDue>=20000;
      const topup = Math.min(5000000, Math.max(20000, Math.ceil(missing / 1000) * 1000));
      const batchAction = fresh || closed
        ? h("button", { type: "button", class: "w-btn sm", onclick: () => security(closed ? "reactivate" : "activate") }, closed ? "Kích hoạt lại ví" : "Kích hoạt ví để thanh toán")
        : !active
          ? null
          : limited
            ? direct ? h("button",{type:"button",class:"w-btn primary sm",
                onclick:()=>viewSession(data.debts[0].sessionId)},"Thanh toán qua thẻ") : null
          : missing > 0
            ? h(
                "button",
                {
                  type: "button",
                  class: "w-btn primary sm",
                  disabled: !data.ready,
                  onclick: () => deposit(topup, { batch: true, missing }),
                },
                "Nạp nhanh " + money(topup),
              )
            : h(
                "button",
                { type: "button", class: "w-btn primary sm", onclick: () => payAll(data) },
                symbol("checkAll"),
                "Thanh toán tất cả",
              );

      dueCard.append(
        h("div", { class: "w-due-batch" }, h("strong", { class: "w-due-total w-tabular" }, money(totalDue)), batchAction),
      );
      if (active && missing > 0) {
        dueCard.append(
          h(
            "p",
            { class: "w-due-shortage" },
            limited ? "Ví thiếu "+money(missing)+". Hạn mức nạp còn lại không đủ. "+
              (direct ? "Chọn Stripe Test để trả toàn bộ "+money(totalDue)+" bằng thẻ. Số dư ví giữ nguyên."
                : data.ready ? "Mở từng hóa đơn để xem phương thức thanh toán khả dụng." : "Stripe Test chưa sẵn sàng.") :
            "Còn thiếu " +
              money(missing) +
              (missing > 5000000 ? ". Tối đa 5.000.000 ₫ mỗi lần." : ". Nạp tối thiểu 20.000 ₫, theo bước 1.000 ₫.") +
              (data.ready ? "" : " Stripe chưa sẵn sàng."),
          ),
        );
      }
      dueCard.append(
        debtList,
        h(
          "div",
          { class: "w-due-foot" },
          h("span", {}, "Thanh toán trước lượt sạc tiếp theo."),
          debtPages > 1 ? h("div", { class: "w-due-pages" }, prevDebt, posEl, nextDebt) : null,
        ),
      );
    } else {
      dueCard.append(
        h("strong", { class: "w-due-total w-tabular" }, "0 ₫"),
        h("p", { class: "w-due-shortage" }, "Bạn đã thanh toán đầy đủ các hóa đơn phiên sạc."),
      );
    }

    // 4. Right Sticky Rail — Block 7: Security Quick Card
    const securityCard = controls.length
      ? h(
          "section",
          { class: "w-card w-security-card", "aria-label": "Bảo mật ví" },
          h(
            "div",
            { class: "w-security-copy" },
            h("strong", {}, "Bảo vệ bằng PIN 6 số"),
            h(
              "span",
              {},
              data.state === "LOCKED"
                ? "Ví đang tạm khóa — đặt lại PIN để mở lại."
                : data.state === "FROZEN"
                  ? "Ví đang tự khóa — mở khóa bằng mật khẩu."
                  : "Đổi PIN, đặt lại PIN hoặc tạm khóa ví",
            ),
          ),
          h("button", { type: "button", class: "w-btn sm", onclick: openSecurityModal }, symbol("lock"), "Bảo mật"),
        )
      : null;

    const railCol = h("aside", { class: "w-col-rail" }, heroCard, dueCard, securityCard);

    // 5. Left Column (65%) — Block 5: Monthly KPI Strip
    const types = ["deposit", "pay", "refund"];
    const todayIso = day(Date.now());
    const currentMonth = todayIso.slice(0, 7);
    const kpiTotals = types.map((t) => ({
      type: t,
      sum: data.items
        .filter((x) => x.status === "SUCCEEDED" && kind(x) === t && day(x.createdAt).startsWith(currentMonth))
        .reduce((a, x) => a + Math.abs(x.amount), 0),
    }));
    const maxKpi = Math.max(1, ...kpiTotals.map((k) => k.sum));
    const kpiSection = h(
      "section",
      { class: "w-kpi-grid", "aria-label": "Tổng quan tháng này" },
      ...kpiTotals.map((k) =>
        h(
          "div",
          { class: "w-kpi-card" },
          h(
            "div",
            { class: "w-kpi-top" },
            h("span", { class: "w-kpi-label" }, labels[k.type]),
            h("span", { class: "w-kpi-icon " + k.type }, symbol(k.type)),
          ),
          h("strong", { class: "w-kpi-val w-tabular" }, money(k.sum)),
          h(
            "div",
            { class: "w-kpi-track" },
            h("div", {
              class: "w-kpi-fill " + k.type,
              style: `transform:scaleX(${k.sum > 0 ? Math.max(0.08, k.sum / maxKpi) : 0})`,
            }),
          ),
        ),
      ),
    );

    // 6. Left Column (65%) — Block 6: Transaction Ledger with Animated Filters + Pagination
    const txDaysSet = new Set(data.items.map((x) => day(x.createdAt)));
    const sevenDaysAgo = day(Date.now() - 6 * 86400000);

    const statusOptions = [
      ["", "Mọi trạng thái"],
      ["SUCCEEDED", labels.SUCCEEDED],
      ["PENDING", labels.PENDING],
      ["PROCESSING", labels.PROCESSING],
      ["FAILED", labels.FAILED],
      ["CANCELED", labels.CANCELED],
    ];
    const datePresetLabels = {
      all: "Mọi ngày",
      today: "Hôm nay",
      week: "7 ngày qua",
      month: "Tháng này",
    };

    const segSlider = h("span", { class: "w-seg-slider", "aria-hidden": "true" });
    const segButtons = [
      ["", "Tất cả"],
      ["deposit", "Nạp tiền"],
      ["pay", "Thanh toán"],
      ["refund", "Hoàn tiền"],
    ].map(([val, text]) =>
      h(
        "button",
        {
          type: "button",
          class: "w-seg-btn",
          role: "tab",
          "aria-selected": String(viewState.type === val),
          onclick: () => {
            viewState.type = val;
            viewState.page = 1;
            updateSegUI();
            refreshLedger();
          },
        },
        text,
      ),
    );
    const segFilter = h("div", { class: "w-seg-filter", role: "tablist", "aria-label": "Loại giao dịch" }, segSlider, ...segButtons);

    function updateSegUI() {
      const vals = ["", "deposit", "pay", "refund"];
      segButtons.forEach((btn, idx) => {
        btn.setAttribute("aria-selected", String(viewState.type === vals[idx]));
      });
      requestAnimationFrame(() => {
        const activeBtn = segButtons.find((b) => b.getAttribute("aria-selected") === "true");
        if (!activeBtn || !activeBtn.offsetWidth) return;
        segSlider.style.width = `${activeBtn.offsetWidth}px`;
        segSlider.style.transform = `translateX(${activeBtn.offsetLeft - 4}px)`;
      });
    }

    // Custom Dropdown: Status
    const statusLabelSpan = h("span", {});
    const statusMenu = h("div", { class: "w-dd-menu", role: "listbox" });
    const statusDd = h(
      "div",
      { class: "w-dd-wrap", "data-open": "false" },
      h(
        "button",
        {
          type: "button",
          class: "w-dd-trigger",
          "aria-haspopup": "listbox",
          onclick: (e) => {
            e.stopPropagation();
            const open = statusDd.dataset.open === "true";
            dateDd.dataset.open = "false";
            statusDd.dataset.open = open ? "false" : "true";
          },
        },
        statusLabelSpan,
        symbol("chevron", "w-dd-chev"),
      ),
      statusMenu,
    );

    function renderStatusMenu() {
      const currentEntry = statusOptions.find(([v]) => v === viewState.status) || statusOptions[0];
      statusLabelSpan.textContent = currentEntry[1];
      statusMenu.replaceChildren(
        ...statusOptions.map(([val, lbl]) =>
          h(
            "button",
            {
              type: "button",
              class: "w-dd-opt",
              role: "option",
              "aria-selected": String(viewState.status === val),
              onclick: () => {
                viewState.status = val;
                viewState.page = 1;
                statusDd.dataset.open = "false";
                renderStatusMenu();
                refreshLedger();
              },
            },
            h("span", {}, lbl),
            viewState.status === val ? symbol("check") : null,
          ),
        ),
      );
    }

    // Custom Dropdown + Mini Calendar: Date
    const dateLabelSpan = h("span", {});
    const dateMenu = h("div", { class: "w-dd-menu", role: "dialog", "aria-label": "Lọc theo ngày" });
    const dateDd = h(
      "div",
      { class: "w-dd-wrap", "data-open": "false" },
      h(
        "button",
        {
          type: "button",
          class: "w-dd-trigger",
          "aria-haspopup": "dialog",
          onclick: (e) => {
            e.stopPropagation();
            const open = dateDd.dataset.open === "true";
            statusDd.dataset.open = "false";
            dateDd.dataset.open = open ? "false" : "true";
          },
        },
        symbol("calendar"),
        dateLabelSpan,
        symbol("chevron", "w-dd-chev"),
      ),
      dateMenu,
    );

    const nowParts = todayIso.split("-").map(Number);
    let calYear = nowParts[0];
    let calMonth = nowParts[1] - 1;

    function formatShortVi(isoDate) {
      const [y, m, d] = isoDate.split("-");
      return `${d}/${m}/${y}`;
    }

    function renderDateMenu() {
      dateLabelSpan.textContent =
        viewState.datePreset === "custom" && viewState.customDate
          ? formatShortVi(viewState.customDate)
          : datePresetLabels[viewState.datePreset] || "Mọi ngày";

      const presetButtons = Object.entries(datePresetLabels).map(([key, lbl]) =>
        h(
          "button",
          {
            type: "button",
            class: "w-dd-opt",
            "aria-selected": String(viewState.datePreset === key),
            onclick: () => {
              viewState.datePreset = key;
              viewState.customDate = "";
              viewState.page = 1;
              dateDd.dataset.open = "false";
              renderDateMenu();
              refreshLedger();
            },
          },
          h("span", {}, lbl),
          viewState.datePreset === key ? symbol("check") : null,
        ),
      );

      // Mini calendar for exact day picking
      const firstDow = (new Date(calYear, calMonth, 1).getDay() + 6) % 7; // Monday = 0
      const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
      const pad2 = (n) => String(n).padStart(2, "0");

      const calCells = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((d) => h("span", { class: "w-cal-dow" }, d));
      for (let i = 0; i < firstDow; i++) calCells.push(h("span", {}));
      for (let d = 1; d <= daysInMonth; d++) {
        const iso = `${calYear}-${pad2(calMonth + 1)}-${pad2(d)}`;
        const isSel = viewState.datePreset === "custom" && viewState.customDate === iso;
        const hasTx = txDaysSet.has(iso);
        calCells.push(
          h(
            "button",
            {
              type: "button",
              class: `w-cal-day${isSel ? " is-selected" : ""}${hasTx ? " has-tx" : ""}`,
              onclick: () => {
                viewState.datePreset = "custom";
                viewState.customDate = iso;
                viewState.page = 1;
                dateDd.dataset.open = "false";
                renderDateMenu();
                refreshLedger();
              },
            },
            String(d),
          ),
        );
      }

      const calBox = h(
        "div",
        { class: "w-mini-cal", onclick: (e) => e.stopPropagation() },
        h(
          "div",
          { class: "w-cal-head" },
          h(
            "button",
            {
              type: "button",
              class: "w-cal-nav",
              "aria-label": "Tháng trước",
              onclick: () => {
                calMonth--;
                if (calMonth < 0) {
                  calMonth = 11;
                  calYear--;
                }
                renderDateMenu();
              },
            },
            "‹",
          ),
          h("span", {}, `Tháng ${calMonth + 1}/${calYear}`),
          h(
            "button",
            {
              type: "button",
              class: "w-cal-nav",
              "aria-label": "Tháng sau",
              onclick: () => {
                calMonth++;
                if (calMonth > 11) {
                  calMonth = 0;
                  calYear++;
                }
                renderDateMenu();
              },
            },
            "›",
          ),
        ),
        h("div", { class: "w-cal-grid" }, ...calCells),
      );

      dateMenu.replaceChildren(...presetButtons, h("div", { class: "w-dd-sep" }), calBox);
    }

    outsideClickHandler = (e) => {
      if (!statusDd.contains(e.target)) statusDd.dataset.open = "false";
      if (!dateDd.contains(e.target)) dateDd.dataset.open = "false";
    };
    escKeyHandler = (e) => {
      if (e.key === "Escape") {
        statusDd.dataset.open = "false";
        dateDd.dataset.open = "false";
      }
    };
    document.addEventListener("click", outsideClickHandler);
    document.addEventListener("keydown", escKeyHandler);

    const resetBtn = h(
      "button",
      {
        type: "button",
        class: "w-btn sm ghost",
        hidden: true,
        onclick: () => resetFilters(),
      },
      "Đặt lại",
    );

    function resetFilters() {
      viewState.type = "";
      viewState.status = "";
      viewState.datePreset = "all";
      viewState.customDate = "";
      viewState.page = 1;
      updateSegUI();
      renderStatusMenu();
      renderDateMenu();
      refreshLedger();
    }

    const getFiltered = () =>
      data.items.filter((x) => {
        if (viewState.type && viewState.type !== kind(x)) return false;
        if (viewState.status && viewState.status !== x.status) return false;
        const itemDay = day(x.createdAt);
        if (viewState.datePreset === "today" && itemDay !== todayIso) return false;
        if (viewState.datePreset === "week" && itemDay < sevenDaysAgo) return false;
        if (viewState.datePreset === "month" && !itemDay.startsWith(currentMonth)) return false;
        if (viewState.datePreset === "custom" && viewState.customDate && itemDay !== viewState.customDate) return false;
        return true;
      });

    const csvBtn = h(
      "button",
      {
        type: "button",
        class: "w-btn sm",
        onclick: () =>
          download([
            ["Ngày", "Mã", "Loại", "VNĐ", "Trạng thái"],
            ...getFiltered().map((x) => [day(x.createdAt), x.id, labels[kind(x)], x.amount, labels[x.status]]),
          ]),
      },
      symbol("export"),
      "Sao kê CSV",
    );

    const listEl = h("div", { class: "w-tx-list" });
    const pagerEl = h("div", { class: "w-pager", hidden: true });
    const ledgerCard = h(
      "section",
      { class: "w-card w-ledger-card", "aria-label": "Lịch sử giao dịch" },
      h("div", { class: "w-ledger-head" }, h("h2", {}, "Lịch sử giao dịch"), csvBtn),
      h(
        "div",
        { class: "w-ledger-toolbar" },
        h("div", { class: "w-seg-wrap" }, segFilter),
        h("div", { class: "w-toolbar-right" }, statusDd, dateDd, resetBtn),
      ),
      listEl,
      pagerEl,
    );

    function openTxDetail(x) {
      const k = kind(x);
      const stLabel = labels[x.status] || x.status;
      const tone = statusTone(x.status);
      const detailRows = [
        ["Mã giao dịch", x.id],
        ["Thời gian", time(new Date(x.createdAt).toISOString())],
        x.originalId ? ["Lần nạp gốc", x.originalId] : null,
        x.invoiceId ? ["Hóa đơn", x.invoiceId] : null,
        x.reference ? ["Tham chiếu", x.reference] : null,
      ].filter(Boolean);

      modal(labels[k], [
        h("strong", { class: "fund-amount" }, (x.amount > 0 ? "+" : "−") + money(Math.abs(x.amount))),
        h("div", {}, h("span", { class: "w-pill " + tone }, stLabel)),
        h(
          "div",
          { class: "w-detail-list" },
          ...detailRows.map(([lbl, val]) => h("div", { class: "w-detail-row" }, h("span", {}, lbl), h("span", {}, val))),
        ),
        button(
          "Sao chép mã",
          async () => {
            await navigator.clipboard.writeText(x.id);
            notify("Đã sao chép mã.");
          },
          "secondary small",
        ),
      ]);
    }

    function refreshLedger(scrollToTop = false) {
      const items = getFiltered();
      const hasFilter = Boolean(viewState.type || viewState.status || viewState.datePreset !== "all");
      resetBtn.hidden = !hasFilter;
      csvBtn.disabled = items.length === 0;

      if (!items.length) {
        listEl.replaceChildren(
          h(
            "div",
            { class: "w-empty" },
            hasFilter ? "Chưa có giao dịch phù hợp với bộ lọc." : "Chưa có giao dịch nào trong ví.",
            hasFilter
              ? h("button", { type: "button", class: "w-empty-reset", onclick: resetFilters }, "Xóa lọc")
              : null,
          ),
        );
        pagerEl.hidden = true;
        pagerEl.replaceChildren();
        return;
      }

      const total = items.length;
      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      viewState.page = Math.min(Math.max(1, viewState.page), totalPages);
      const start = (viewState.page - 1) * PAGE_SIZE;
      const slice = items.slice(start, start + PAGE_SIZE);

      listEl.replaceChildren(
        ...slice.map((x, idx) => {
          const k = kind(x);
          const tone = statusTone(x.status);
          const isLive = tone === "warn";
          return h(
            "div",
            { class: "w-tx-row", style: `animation-delay:${Math.min(idx * 24, 160)}ms` },
            h("span", { class: "w-tx-icon " + k }, symbol(k)),
            h(
              "div",
              { class: "w-tx-main" },
              h(
                "div",
                { class: "w-tx-title-line" },
                h("span", { class: "w-tx-title" }, labels[k]),
                h("span", { class: "w-pill " + tone }, isLive ? h("span", { class: "w-live-dot" }) : null, labels[x.status] || x.status),
              ),
              h(
                "div",
                { class: "w-tx-meta" },
                time(new Date(x.createdAt).toISOString()) + " · #" + String(x.id).slice(0, 8),
              ),
            ),
            h(
              "div",
              { class: "w-tx-right" },
              h(
                "strong",
                { class: "w-tx-amount w-tabular" + (x.amount > 0 ? " credit" : "") },
                (x.amount > 0 ? "+" : "−") + money(Math.abs(x.amount)),
              ),
              x.url
                ? h(
                    "a",
                    { class: "w-btn soft sm", href: x.url, target: "_blank", rel: "noopener noreferrer" },
                    "Tiếp tục nạp",
                  )
                : null,
              h("button", { type: "button", class: "w-btn sm", onclick: () => openTxDetail(x) }, "Chi tiết"),
            ),
          );
        }),
      );

      // Pagination footer (small-controls.md: count on left, fixed 7-slot nav on right, hide nav if <= 1 page)
      pagerEl.hidden = false;
      const end = Math.min(total, start + slice.length);
      const infoEl = h(
        "p",
        { class: "w-pager-info" },
        totalPages > 1
          ? [h("span", { class: "w-pager-range-prefix" }, `${start + 1} tới ${end} trong `), `${total} giao dịch`]
          : `${total} giao dịch`,
      );

      if (totalPages <= 1) {
        pagerEl.replaceChildren(infoEl);
      } else {
        const go = (nextPage) => {
          viewState.page = Math.min(Math.max(1, nextPage), totalPages);
          refreshLedger(true);
        };
        const prevBtn = h(
          "button",
          {
            type: "button",
            class: "w-pager-btn",
            "aria-label": "Trang trước",
            disabled: viewState.page <= 1,
            onclick: () => go(viewState.page - 1),
          },
          "‹",
        );
        const nextBtn = h(
          "button",
          {
            type: "button",
            class: "w-pager-btn",
            "aria-label": "Trang sau",
            disabled: viewState.page >= totalPages,
            onclick: () => go(viewState.page + 1),
          },
          "›",
        );
        const windowNodes = buildPageWindow(viewState.page, totalPages).map((entry) =>
          entry === "…"
            ? h("span", { class: "w-pager-dots", "aria-hidden": "true" }, "…")
            : h(
                "button",
                {
                  type: "button",
                  class: "w-pager-btn w-pager-num",
                  "aria-current": entry === viewState.page ? "page" : null,
                  onclick: () => go(entry),
                },
                String(entry),
              ),
        );
        const compactLabel = h("span", { class: "w-pager-compact" }, `${viewState.page} / ${totalPages}`);
        const navEl = h("nav", { class: "w-pager-nav", "aria-label": "Phân trang lịch sử giao dịch" }, prevBtn, ...windowNodes, compactLabel, nextBtn);
        pagerEl.replaceChildren(infoEl, navEl);
      }

      if (scrollToTop) {
        ledgerCard.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
      }
    }

    renderStatusMenu();
    renderDateMenu();
    refreshLedger(false);

    const mainCol = h("div", { class: "w-col-main" }, kpiSection, ledgerCard);
    const layout = h("div", { class: "w-layout-c" }, mainCol, railCol);

    panel.replaceChildren(pageHead, layout);
    updateSegUI();
    resizeHandler = () => updateSegUI();
    window.addEventListener("resize", resizeHandler);

    if (active && quick && canDeposit && quick<=room) amountDialog(data, deposit, false, quick);
  }

  return { render, authorize, payAll };
}

function adminRowTone(row, tabName) {
  const locked = row.blocked_until > Date.now() && row.state === "ACTIVE";
  const st = locked ? "LOCKED" : row.state || row.status || "";
  const hasDisc = row.discrepancy != null && Number(row.discrepancy) !== 0;
  if (hasDisc || ["SUSPENDED", "FAILED", "CANCELED"].includes(st)) {
    return { tone: "tone-off", pill: "is-off", label: labels[st] || (hasDisc ? "Lệch đối soát" : "Cần kiểm tra") };
  }
  if (["LOCKED", "FROZEN", "PENDING", "PROCESSING"].includes(st) || tabName === "Công nợ") {
    return { tone: "tone-warn", pill: "is-warn", label: labels[st] || (tabName === "Công nợ" ? "Chờ thanh toán" : "Đang xử lý") };
  }
  if (["ACTIVE", "SUCCEEDED"].includes(st)) {
    return { tone: "tone-ok", pill: "is-ok", label: labels[st] };
  }
  if (["CLOSED", "NOT_ACTIVATED"].includes(st)) {
    return { tone: "tone-muted", pill: "is-muted", label: labels[st] };
  }
  if (tabName === "Nhật ký") {
    return { tone: "tone-muted", pill: "is-muted", label: row.action_type ? (labels[row.action_type] || row.action_type) : "Nhật ký" };
  }
  return {
    tone: "tone-muted",
    pill: "is-muted",
    label: row.balance != null ? "Chưa kích hoạt" : (labels[st] || "Đã ghi nhận"),
  };
}

function formatMinutesLabel(raw) {
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n % 1440 === 0) return `${n / 1440} ngày`;
  if (n % 60 === 0) return `${n / 60} giờ`;
  return `${n} phút`;
}

export async function walletAdmin(ctx) {
  const { h, api, button, target, money, notify } = ctx;
  const data = await api("/admin/wallets");
  const normal = (rows) => (rows || []).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v])));
  const users = normal(data.users);
  const entries = normal(data.entries);
  const debts = normal(data.debts);
  const logs = normal(data.logs);
  const datasets = {
    "Danh sách ví": users,
    "Giao dịch": entries,
    "Hoàn tiền": entries.filter((x) => x.original_id),
    "Công nợ": debts,
    "Đối soát": users.filter((x) => Number(x.discrepancy) !== 0),
    "Nhật ký": logs,
  };

  let activeTab = "Danh sách ví";
  let adminPage = 1;
  const ADMIN_PAGE_SIZE = 10;

  const totalBalance = users.reduce((sum, u) => sum + BigInt(u.balance ?? 0), 0n);
  const activeCount = users.filter((u) => u.state === "ACTIVE" && !(u.blocked_until > Date.now())).length;
  const totalDebt = debts.reduce((sum, d) => sum + BigInt(d.total_vnd ?? d.amount ?? 0), 0n);
  const issueCount = users.filter((u) => Number(u.discrepancy) !== 0 || u.state === "SUSPENDED").length;
  const debtTone = debts.length > 0 ? "warn" : "muted";
  const issueTone = issueCount > 0 ? "off" : "muted";

  const kpiGrid = h(
    "div",
    { class: "wa-kpis" },
    h(
      "div",
      { class: "state-card wa-kpi tone-ok" },
      h("div", { class: "wa-kpi-head" }, h("span", { class: "wa-kpi-label" }, "Tổng số ví"), h("span", { class: "status-pill is-ok" }, h("span", { class: "status-pill-dot" }), `${activeCount} hoạt động`)),
      h("strong", { class: "wa-kpi-val" }, String(users.length)),
      h("small", { class: "wa-kpi-sub" }, "Tài khoản khách hàng có ví"),
    ),
    h(
      "div",
      { class: "state-card wa-kpi tone-ok" },
      h("div", { class: "wa-kpi-head" }, h("span", { class: "wa-kpi-label" }, "Tổng số dư"), h("span", { class: "status-pill is-ok" }, h("span", { class: "status-pill-dot" }), "Khả dụng")),
      h("strong", { class: "wa-kpi-val" }, money(totalBalance.toString())),
      h("small", { class: "wa-kpi-sub" }, "Cộng dồn trên toàn hệ thống"),
    ),
    h(
      "div",
      { class: `state-card wa-kpi tone-${debtTone}` },
      h("div", { class: "wa-kpi-head" }, h("span", { class: "wa-kpi-label" }, "Công nợ chờ thu"), h("span", { class: `status-pill is-${debtTone}` }, h("span", { class: "status-pill-dot" }), `${debts.length} hóa đơn`)),
      h("strong", { class: "wa-kpi-val" }, money(totalDebt.toString())),
      h("small", { class: "wa-kpi-sub" }, debts.length ? "Cần nhắc khách thanh toán" : "Không có công nợ quá hạn"),
    ),
    h(
      "div",
      { class: `state-card wa-kpi tone-${issueTone}` },
      h("div", { class: "wa-kpi-head" }, h("span", { class: "wa-kpi-label" }, "Cần đối soát / đình chỉ"), h("span", { class: `status-pill is-${issueTone}` }, h("span", { class: "status-pill-dot" }), issueCount ? "Cần xử lý" : "Ổn định")),
      h("strong", { class: "wa-kpi-val" }, String(issueCount)),
      h("small", { class: "wa-kpi-sub" }, issueCount ? "Có ví lệch số dư hoặc bị đình chỉ" : "Tất cả số dư khớp sổ"),
    ),
  );

  const query = h("input", {
    class: "wa-search-input",
    type: "search",
    placeholder: "Tìm theo mã khách hàng, hóa đơn hoặc giao dịch…",
    "aria-label": "Tìm giao dịch",
  });
  const list = h("div", { class: "wa-grid" });
  const pager = h("div", { class: "w-pager", hidden: true });

  const tabBtns = Object.keys(datasets).map((name) => {
    const count = datasets[name].length;
    const isIssueTab = name === "Đối soát" && count > 0;
    const isDebtTab = name === "Công nợ" && count > 0;
    const btn = h(
      "button",
      {
        type: "button",
        class: `wa-tab${name === activeTab ? " is-active" : ""}${isIssueTab ? " has-alert" : ""}${isDebtTab ? " has-warn" : ""}`,
        "aria-pressed": String(name === activeTab),
        onclick: () => {
          activeTab = name;
          adminPage = 1;
          tabBtns.forEach((b, i) => {
            const selected = Object.keys(datasets)[i] === activeTab;
            b.classList.toggle("is-active", selected);
            b.setAttribute("aria-pressed", String(selected));
          });
          refresh();
        },
      },
      h("span", {}, name),
      h("span", { class: "wa-tab-count" }, String(count)),
    );
    return btn;
  });

  function refresh() {
    const q = query.value.trim().toLowerCase();
    const rows = datasets[activeTab].filter((x) =>
      !q || JSON.stringify(x).toLowerCase().includes(q),
    );
    list.replaceChildren();
    if (!rows.length) {
      const balanced = activeTab === "Đối soát" && !q;
      list.append(
        h(
          "div",
          { class: `state-card wa-empty ${balanced ? "tone-ok" : "tone-muted"}` },
          h("span", { class: `status-pill ${balanced ? "is-ok" : "is-muted"}` }, h("span", { class: "status-pill-dot" }), balanced ? "Khớp 100%" : "Trống"),
          h("p", {}, balanced ? "Số dư tất cả các ví khớp hoàn toàn với sổ giao dịch nội bộ." : "Không có dữ liệu phù hợp trong mục này."),
        ),
      );
      pager.hidden = true;
      pager.replaceChildren();
      return;
    }

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE));
    adminPage = Math.min(Math.max(1, adminPage), totalPages);
    const start = (adminPage - 1) * ADMIN_PAGE_SIZE;
    const slice = rows.slice(start, start + ADMIN_PAGE_SIZE);

    for (const x of slice) {
      const st = adminRowTone(x, activeTab);
      const when = x.created_at || x.recorded;
      const primaryTitle = x.customer_id || x.actor || x.entry_id || x.invoice_id || "Bản ghi ví";
      const metaParts = [
        x.entry_id && `GD: ${x.entry_id}`,
        x.invoice_id && `HĐ: ${x.invoice_id}`,
        x.original_id && `Gốc: ${x.original_id}`,
        x.provider_id && `Stripe: ${x.provider_id}`,
        x.payment_ref && `Ref: ${x.payment_ref}`,
        x.actor && x.customer_id && `Bởi: ${x.actor}`,
        x.reason,
        when && new Date(when).toLocaleString("vi-VN"),
      ].filter(Boolean);

      const metricLabel =
        x.balance != null ? "Số dư ví" : x.total_vnd != null ? "Số tiền nợ" : x.amount != null ? "Giá trị giao dịch" : null;
      const metricValue =
        x.balance != null ? money(x.balance) : x.total_vnd != null ? money(x.total_vnd) : x.amount != null ? money(x.amount) : null;
      const hasDiscrepancy = Number(x.discrepancy) !== 0 && x.discrepancy != null;

      const actions = [];
      let proofEl = null;
      if (x.entry_id && (x.original_id || x.amount > 0)) {
        proofEl = h("span", { class: "wa-proof-pill", role: "status", hidden: true });
        actions.push(
          button(
            "Đối soát Stripe",
            async () => {
              const check = await api("/admin/wallets/verify/" + encodeURIComponent(x.entry_id));
              const matched = Number(x.amount) === check.amount && x.status === check.status;
              proofEl.hidden = false;
              proofEl.className = `wa-proof-pill status-pill ${matched ? "is-ok" : "is-off"}`;
              proofEl.textContent = matched
                ? "Khớp số tiền & trạng thái"
                : `Chênh lệch · Stripe: ${money(check.amount)} · ${labels[check.status] || check.status}`;
            },
            "secondary small",
          ),
        );
      }
      if (["ACTIVE", "SUSPENDED"].includes(x.state)) {
        const suspend = x.state === "ACTIVE";
        actions.push(
          button(
            suspend ? "Đình chỉ" : "Gỡ đình chỉ",
            async () => {
              const reason = prompt("Nhập lý do cho tài khoản " + x.customer_id);
              if (!reason?.trim()) return;
              await api("/admin/wallets/status", { method: "POST", body: { user: x.customer_id, reason, suspend } });
              await walletAdmin(ctx);
            },
            suspend ? "secondary small wa-btn-danger" : "primary small",
          ),
        );
      }

      const card = h(
        "article",
        { class: `state-card wa-card ${st.tone}` },
        h(
          "div",
          { class: "wa-card-head" },
          h(
            "div",
            { class: "wa-card-title" },
            h("strong", {}, primaryTitle),
            metaParts.length
              ? h("div", { class: "wa-card-meta" }, metaParts.join(" · "))
              : null,
          ),
          h("span", { class: `status-pill ${st.pill}` }, h("span", { class: "status-pill-dot" }), st.label),
        ),
        metricLabel !== null || hasDiscrepancy
          ? h(
              "div",
              { class: "wa-metric-row" },
              metricLabel !== null
                ? h(
                    "div",
                    { class: "wa-metric-box" },
                    h("span", {}, metricLabel),
                    h("strong", {}, metricValue),
                  )
                : null,
              hasDiscrepancy
                ? h(
                    "div",
                    { class: "wa-metric-box is-alert" },
                    h("span", {}, "Chênh lệch đối soát"),
                    h("strong", {}, money(x.discrepancy)),
                  )
                : null,
            )
          : null,
        actions.length || proofEl
          ? h("div", { class: "wa-card-actions" }, ...actions, proofEl)
          : null,
      );
      list.append(card);
    }

    if (totalPages > 1) {
      pager.hidden = false;
      const end = Math.min(total, start + slice.length);
      const go = (p) => {
        adminPage = Math.min(Math.max(1, p), totalPages);
        refresh();
      };
      pager.replaceChildren(
        h("p", { class: "w-pager-info" }, `${start + 1} tới ${end} trong ${total} mục`),
        h(
          "nav",
          { class: "w-pager-nav", "aria-label": "Phân trang quản lý ví" },
          h("button", { type: "button", class: "w-pager-btn", disabled: adminPage <= 1, onclick: () => go(adminPage - 1) }, "‹"),
          ...buildPageWindow(adminPage, totalPages).map((entry) =>
            entry === "…"
              ? h("span", { class: "w-pager-dots" }, "…")
              : h(
                  "button",
                  {
                    type: "button",
                    class: "w-pager-btn w-pager-num",
                    "aria-current": entry === adminPage ? "page" : null,
                    onclick: () => go(entry),
                  },
                  String(entry),
                ),
          ),
          h("span", { class: "w-pager-compact" }, `${adminPage} / ${totalPages}`),
          h("button", { type: "button", class: "w-pager-btn", disabled: adminPage >= totalPages, onclick: () => go(adminPage + 1) }, "›"),
        ),
      );
    } else {
      pager.hidden = true;
      pager.replaceChildren();
    }
  }

  query.oninput = () => {
    adminPage = 1;
    refresh();
  };

  const minutes = h("input", {
    class: "wa-reminder-input",
    value: data.minutes,
    "aria-label": "Mốc nhắc nợ (phút)",
    placeholder: "Ví dụ: 15, 1440, 4320",
  });
  const reminderChips = h("div", { class: "wa-reminder-chips" });
  const renderChips = () => {
    const parts = String(minutes.value || "")
      .split(",")
      .map((s) => formatMinutesLabel(s))
      .filter(Boolean);
    reminderChips.replaceChildren(
      ...parts.map((text, idx) =>
        h("span", { class: "wa-reminder-chip" }, `Lần ${idx + 1}: sau ${text}`),
      ),
    );
  };
  minutes.addEventListener("input", renderChips);
  renderChips();

  refresh();
  target.replaceChildren(
    h(
      "div",
      { class: "wa-wrap" },
      kpiGrid,
      h(
        "section",
        { class: "wa-panel" },
        h(
          "div",
          { class: "wa-toolbar" },
          h("div", { class: "wa-tabs", role: "group", "aria-label": "Danh mục quản lý ví" }, ...tabBtns),
          h(
            "div",
            { class: "wa-search-row" },
            query,
            button("Làm mới", () => walletAdmin(ctx), "secondary"),
          ),
        ),
        list,
        pager,
      ),
      h(
        "section",
        { class: "state-card tone-warn wa-reminder-card" },
        h(
          "div",
          { class: "wa-card-head" },
          h(
            "div",
            { class: "wa-card-title" },
            h("h2", {}, "Nhắc thanh toán"),
            h("p", { class: "wa-card-meta" }, "Các mốc tính bằng phút kể từ khi lập hóa đơn, phân cách bằng dấu phẩy."),
          ),
          h("span", { class: "status-pill is-warn" }, h("span", { class: "status-pill-dot" }), "Lịch tự động"),
        ),
        reminderChips,
        h(
          "div",
          { class: "wa-reminder-bar" },
          minutes,
          button(
            "Lưu mốc nhắc",
            async () => {
              await api("/admin/wallets/reminders", { method: "POST", body: { minutes: minutes.value.replaceAll(" ", "") } });
              notify("Đã lưu lịch nhắc.");
              renderChips();
            },
            "primary",
          ),
        ),
      ),
    ),
  );
}
