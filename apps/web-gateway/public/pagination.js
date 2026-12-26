// Reusable client-side pagination bar for long lists
export function renderPagination({
  items,
  page = 1,
  pageSize = 6,
  target,
  pagerContainer,
  renderItem,
  unitLabel = "mục",
  scrollAnchor = null,
  onPageChange = null,
}) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), totalPages);
  onPageChange?.(current);
  const startIdx = (current - 1) * pageSize;
  const slice = items.slice(startIdx, startIdx + pageSize);

  target.replaceChildren(...slice.map(renderItem));

  if (!pagerContainer) return current;
  if (total <= pageSize) {
    pagerContainer.replaceChildren();
    pagerContainer.hidden = true;
    return current;
  }

  pagerContainer.hidden = false;
  const go = (nextPage) => {
    onPageChange?.(nextPage);
    renderPagination({
      items,
      page: nextPage,
      pageSize,
      target,
      pagerContainer,
      renderItem,
      unitLabel,
      scrollAnchor,
      onPageChange,
    });
    if (scrollAnchor) {
      scrollAnchor.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const nav = document.createElement("nav");
  nav.className = "pager-bar";
  nav.setAttribute("aria-label", "Phân trang");

  const info = document.createElement("span");
  info.className = "pager-info";
  info.textContent = `Đang xem ${startIdx + 1}–${Math.min(total, startIdx + slice.length)} / ${total} ${unitLabel}`;

  const controls = document.createElement("div");
  controls.className = "pager-controls";

  const makeBtn = (label, targetPage, { active = false, disabled = false } = {}) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pager-btn${active ? " is-active" : ""}`;
    btn.textContent = label;
    btn.disabled = disabled;
    if (active) btn.setAttribute("aria-current", "page");
    btn.addEventListener("click", () => go(targetPage));
    return btn;
  };

  controls.append(makeBtn("‹ Trước", current - 1, { disabled: current <= 1 }));

  const pagesToShow = [];
  for (let p = 1; p <= totalPages; p++) {
    if (
      p === 1 ||
      p === totalPages ||
      (p >= current - 1 && p <= current + 1)
    ) {
      pagesToShow.push(p);
    } else if (pagesToShow[pagesToShow.length - 1] !== "...") {
      pagesToShow.push("...");
    }
  }

  for (const p of pagesToShow) {
    if (p === "...") {
      const dots = document.createElement("span");
      dots.className = "pager-dots";
      dots.textContent = "…";
      controls.append(dots);
    } else {
      controls.append(makeBtn(String(p), p, { active: p === current }));
    }
  }

  controls.append(makeBtn("Sau ›", current + 1, { disabled: current >= totalPages }));

  nav.append(info, controls);
  pagerContainer.replaceChildren(nav);
  return current;
}
