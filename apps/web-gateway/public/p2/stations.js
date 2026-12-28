import { updateReadout } from "../live-readout.js";
import { ui, list, enc, openingFields, openingBody } from "./common.js";
import { beginChange, quickStatusAction } from "./maintenance.js";
import { STATION_PHOTOS, stationPhotoUrl } from "../map-view.js?v=status7";
import { mountOpsMap } from "./ops-map.js?v=8";
import { renderPagination } from "../pagination.js";
import {
  requestDevicePosition,
  reviewPosition,
  formatAccuracy,
} from "../location.js";

const service = (value) =>
  ({
    AVAILABLE: "Đang phục vụ",
    OUT_OF_SERVICE: "Ngừng phục vụ",
    MAINTENANCE: "Đang bảo trì",
    DRAINING: "Đang xử lý phiên hiện có",
    FIRE: "Sự cố cháy",
    SHORT_CIRCUIT: "Sự cố ngắn mạch",
  })[value] || value;

const statusTone = (value) =>
  ({
    AVAILABLE: "is-ok",
    MAINTENANCE: "is-warn",
    DRAINING: "is-warn",
    OUT_OF_SERVICE: "is-off",
    FIRE: "is-fault",
    SHORT_CIRCUIT: "is-fault",
  })[value] || "is-muted";

const stationDisplayStatus = (st) =>
  st?.faultKind || st?.effectiveStatus || st?.serviceStatus || "AVAILABLE";

const isFault = (st) => {
  const ds = stationDisplayStatus(st);
  return ds === "FIRE" || ds === "SHORT_CIRCUIT";
};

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
  const canCreate = () => {
    const user = u.getUser();
    return user?.role === "MANAGER" && user.flags?.stationCreate === true;
  };
  const mapHost = h("div", { class: "cfg-map-host" });
  const records = h("div", { class: "cfg-station-grid" });
  const pager = h("div", { class: "pager-wrap", hidden: "" });
  let pollTimer = null;
  let statusMapCtrl = null;
  let allStations = [];
  let searchQuery = "";
  let statusFilter = "ALL";

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function destroyMap() {
    if (statusMapCtrl) {
      statusMapCtrl.destroy();
      statusMapCtrl = null;
    }
  }

  const pill = (text, tone = "is-muted") =>
    h("span", { class: `p2-status-pill ${tone}` }, text);

  const searchInput = h("input", {
    type: "search",
    class: "cfg-search-input",
    placeholder: "Tìm nhanh theo tên trạm…",
    "aria-label": "Tìm nhanh trạm sạc",
  });
  const countAll = h("span", { class: "cfg-tab-count" }, "0");
  const countOk = h("span", { class: "cfg-tab-count" }, "0");
  const countPaused = h("span", { class: "cfg-tab-count" }, "0");
  const countFault = h("span", { class: "cfg-tab-count" }, "0");

  const filterDefs = [
    ["ALL", "Tất cả", countAll],
    ["AVAILABLE", "Đang phục vụ", countOk],
    ["PAUSED", "Bảo trì / ngừng", countPaused],
    ["FAULT", "Sự cố cháy / ngắn mạch", countFault],
  ];
  const filterBtns = filterDefs.map(([key, labelText, badgeEl]) =>
    h(
      "button",
      {
        type: "button",
        class: `cfg-filter-pill${key === "ALL" ? " is-active" : ""}`,
        "data-filter": key,
        onclick: () => {
          statusFilter = key;
          filterBtns.forEach((b) =>
            b.classList.toggle("is-active", b.dataset.filter === key),
          );
          drawFiltered(1);
        },
      },
      h("span", {}, labelText),
      badgeEl,
    ),
  );

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    drawFiltered(1);
  });

  const toolbar = h(
    "div",
    { class: "cfg-toolbar" },
    h(
      "div",
      { class: "cfg-toolbar-left" },
      h("div", { class: "cfg-search-box" }, searchInput),
      h("div", { class: "cfg-filter-group" }, ...filterBtns),
    ),
    h(
      "div",
      { class: "cfg-toolbar-right" },
      u.button("Làm mới", refresh, "secondary"),
      canCreate()
        ? u.button("+ Thêm trạm", create, "primary")
        : null,
    ),
  );

  target.replaceChildren(toolbar, mapHost, records, pager);

  function ensureMap(stationsList) {
    if (!mapHost.isConnected) return;
    if (!statusMapCtrl) {
      statusMapCtrl = mountOpsMap(mapHost, stationsList, {
        title: "Bản đồ trạng thái các trạm quản lý",
        height: 560,
        actionLabel: "Cấu hình trạm",
        onEditStation: (stationId) => {
          destroyMap();
          detail(stationId);
        },
      });
    } else {
      statusMapCtrl.update(stationsList, { refit: true });
    }
  }

  function drawFiltered(page = 1) {
    const filtered = allStations.filter((st) => {
      const ds = stationDisplayStatus(st);
      if (statusFilter === "AVAILABLE" && ds !== "AVAILABLE")
        return false;
      if (statusFilter === "PAUSED" && (ds === "AVAILABLE" || isFault(st)))
        return false;
      if (statusFilter === "FAULT" && !isFault(st))
        return false;
      if (
        searchQuery &&
        !`${st.name || ""} ${st.address || ""}`
          .toLowerCase()
          .includes(searchQuery)
      )
        return false;
      return true;
    });
    ensureMap(filtered);
    if (!filtered.length) {
      pager.replaceChildren();
      pager.hidden = true;
      records.replaceChildren(
        u.note(
          allStations.length
            ? "Không tìm thấy trạm nào khớp với bộ lọc hiện tại."
            : "Chưa có trạm được phân công. Người quản trị có thể cấp quyền tại mục Tài khoản.",
        ),
      );
      return;
    }
    renderPagination({
      items: filtered,
      page,
      pageSize: 6,
      target: records,
      pagerContainer: pager,
      unitLabel: "trạm",
      scrollAnchor: toolbar,
      renderItem: (station) => {
        const ds = stationDisplayStatus(station);
        const stTone = statusTone(ds);
        const ps = station.pillarsSummary;
        const statusLabel = isFault(station)
          ? station.faultLabel || service(ds)
          : service(ds);
        const pillarMeta =
          ps && ps.total > 0
            ? `${ps.available}/${ps.total} trụ sẵn sàng${ps.fault > 0 ? ` · ${ps.fault} trụ sự cố` : ""}`
            : null;
        const card = h(
          "article",
          {
            class: `state-card cfg-station-card ${stTone.replace(/^is-/, "tone-")}`,
          },
          h(
            "div",
            { class: "cfg-station-top" },
            h(
              "div",
              { class: "cfg-station-thumb" },
              h("img", {
                src: stationPhotoUrl(station.stationId, station.imageUrl),
                alt: station.name,
                loading: "lazy",
              }),
            ),
            h(
              "div",
              { class: "cfg-station-meta" },
              h("h3", {}, station.name),
              h(
                "p",
                { class: "muted" },
                station.address || "Trạm được phân công quản lý",
              ),
              pill(statusLabel, stTone),
            ),
          ),
          h(
            "div",
            { class: "cfg-station-foot" },
            h(
              "div",
              { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap" },
              station.priceVndPerKwh
                ? h(
                    "span",
                    { class: "cfg-price-chip" },
                    `${u.money(station.priceVndPerKwh)} / kWh`,
                  )
                : h("span", { class: "muted", style: "font-size:.8rem" }, "Sẵn sàng cấu hình"),
              pillarMeta
                ? h("span", { class: "muted", style: "font-size:.78rem;font-weight:600" }, pillarMeta)
                : null,
            ),
            u.button(
              "Cấu hình trạm →",
              () => {
                destroyMap();
                detail(station.stationId);
              },
              "primary small",
            ),
          ),
        );
        return card;
      },
    });
  }

  async function refresh() {
    await u.load(records, async () => {
      const data = await u.api("/operator/stations");
      allStations = list(data);
      countAll.textContent = String(allStations.length);
      countOk.textContent = String(
        allStations.filter((s) => stationDisplayStatus(s) === "AVAILABLE").length,
      );
      countPaused.textContent = String(
        allStations.filter((s) => {
          const ds = stationDisplayStatus(s);
          return ds !== "AVAILABLE" && !isFault(s);
        }).length,
      );
      countFault.textContent = String(allStations.filter(isFault).length);
      drawFiltered(1);
    });
  }

  function slugifyCode(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
  }

  function buildImagePicker(initialUrl) {
    let selectedUrl = initialUrl || STATION_PHOTOS[0];
    const hiddenInput = h("input", {
      type: "hidden",
      name: "imageUrl",
      value: selectedUrl,
    });
    const previewImg = h("img", {
      src: selectedUrl,
      alt: "Ảnh xem trước trạm sạc",
    });
    const uploadStatus = h(
      "span",
      { class: "muted", style: "font-size:.78rem" },
      "Chọn ảnh từ máy tính hoặc chọn nhanh bên dưới",
    );
    const fileInput = h("input", {
      type: "file",
      accept: "image/png,image/jpeg,image/webp",
    });
    const galleryBtns = [];

    function selectPhoto(url) {
      selectedUrl = url;
      hiddenInput.value = url;
      previewImg.src = url;
      galleryBtns.forEach((b) =>
        b.classList.toggle("is-selected", b.dataset.url === url),
      );
    }

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > 3.5 * 1024 * 1024) {
        uploadStatus.style.color = "var(--danger, #dc2626)";
        uploadStatus.textContent = "Ảnh vượt quá 3.5 MB. Vui lòng chọn ảnh nhẹ hơn.";
        fileInput.value = "";
        return;
      }
      uploadStatus.style.color = "";
      uploadStatus.textContent = "Đang tải ảnh lên…";
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error("Không đọc được file ảnh."));
          reader.readAsDataURL(file);
        });
        const uploaded = await u.post("/operator/stations/upload-image", {
          dataUrl,
        });
        selectPhoto(uploaded.imageUrl);
        uploadStatus.style.color = "var(--forest, #0f766e)";
        uploadStatus.textContent = `Đã tải lên: ${file.name}`;
      } catch (err) {
        uploadStatus.style.color = "var(--danger, #dc2626)";
        uploadStatus.textContent = err.message || "Tải ảnh thất bại.";
      } finally {
        fileInput.value = "";
      }
    });

    const gallery = h(
      "div",
      { class: "st-gallery" },
      ...STATION_PHOTOS.map((url, idx) => {
        const btn = h(
          "button",
          {
            type: "button",
            class: `st-gallery-item${url === selectedUrl ? " is-selected" : ""}`,
            "data-url": url,
            title: `Ảnh mẫu trạm #${idx + 1}`,
            onclick: () => {
              selectPhoto(url);
              uploadStatus.textContent = `Đang dùng ảnh mẫu #${idx + 1}`;
            },
          },
          h("img", { src: url, alt: "", loading: "lazy" }),
        );
        galleryBtns.push(btn);
        return btn;
      }),
    );

    return h(
      "div",
      { class: "st-form-section" },
      h(
        "div",
        { class: "st-section-head" },
        h("span", { class: "st-section-num" }, "1"),
        h("h4", {}, "Ảnh đại diện trạm sạc"),
      ),
      hiddenInput,
      h("div", { class: "st-img-preview-box" }, previewImg),
      h(
        "div",
        { class: "st-img-upload-bar" },
        h(
          "label",
          { class: "button secondary small st-upload-btn" },
          "Tải ảnh từ máy (JPG/PNG)",
          fileInput,
        ),
        uploadStatus,
      ),
      gallery,
    );
  }

  function buildLocationPicker(station, stepNum = "3") {
    const startLat = Number(station?.latitude ?? 13.7559);
    const startLng = Number(station?.longitude ?? 109.2155);
    const addrField = u.field("Địa chỉ hiển thị", "address", station?.address || "", {
      maxlength: 300,
      placeholder: "Nhập địa chỉ hoặc bấm chọn trực tiếp trên bản đồ...",
    });
    const latField = u.field("Vĩ độ", "latitude", String(startLat), {
      type: "number",
      step: "any",
      min: -90,
      max: 90,
    });
    const lngField = u.field("Kinh độ", "longitude", String(startLng), {
      type: "number",
      step: "any",
      min: -180,
      max: 180,
    });
    const addrInput = addrField.querySelector("input");
    addrInput.setAttribute("autocomplete", "off");
    const latInput = latField.querySelector("input");
    const lngInput = lngField.querySelector("input");
    const suggestBox = h("div", { class: "st-geo-suggest", hidden: "" });
    const geoWrap = h("div", { class: "st-geo-wrap" }, addrField, suggestBox);
    const mapBox = h("div", { class: "st-picker-map" });
    const locStatus = h(
      "span",
      { class: "muted", style: "font-size:.78rem" },
      "Gõ địa chỉ để chọn nhanh từ gợi ý, hoặc nhấn/kéo ghim 3D trực tiếp trên bản đồ vệ tinh.",
    );

    let pickerMap = null;
    let pickerMarker = null;
    let pickerUserMarker = null;
    let pickerAccuracyCircle = null;
    let suggestTimer = null;
    let suggestSeq = 0;

    function showUserDotOnPicker(lat, lng, accuracy = 0) {
      if (!pickerMap || typeof window.L === "undefined") return;
      if (pickerUserMarker) pickerMap.removeLayer(pickerUserMarker);
      if (pickerAccuracyCircle) {
        pickerMap.removeLayer(pickerAccuracyCircle);
        pickerAccuracyCircle = null;
      }
      if (Number.isFinite(accuracy) && accuracy > 30) {
        pickerAccuracyCircle = window.L.circle([lat, lng], {
          radius: Math.min(accuracy, 50000),
          color: "#2563eb",
          weight: 1.5,
          opacity: 0.5,
          fillColor: "#2563eb",
          fillOpacity: 0.12,
          interactive: false,
        }).addTo(pickerMap);
      }
      const userIcon = window.L.divIcon({
        className: "",
        html: `<div class="user-loc-dot" title="Vị trí hiện tại của bạn"></div>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });
      const tip =
        Number.isFinite(accuracy) && accuracy > 0
          ? `Vị trí thiết bị (±${formatAccuracy(accuracy)})`
          : "Vị trí hiện tại của bạn";
      pickerUserMarker = window.L.marker([lat, lng], {
        icon: userIcon,
        zIndexOffset: 800,
      })
        .bindTooltip(tip, { direction: "top" })
        .addTo(pickerMap);
    }

    let revision = 0;
    async function setCoords(lat, lng, doReverse = false) {
      const request = ++revision;
      const fLat = Number(lat.toFixed(6));
      const fLng = Number(lng.toFixed(6));
      latInput.value = String(fLat);
      lngInput.value = String(fLng);
      if (pickerMarker) pickerMarker.setLatLng([fLat, fLng]);
      if (pickerMap) pickerMap.panTo([fLat, fLng]);
      if (doReverse) {
        locStatus.textContent = "Đang lấy địa chỉ từ tọa độ…";
        try {
          const r = await fetch(
            `/reverse-geocode?lat=${encodeURIComponent(fLat)}&lng=${encodeURIComponent(fLng)}`,
          );
          if (r.ok) {
            const d = await r.json();
            if (request !== revision) return;
            if (d.label) {
              addrInput.value = d.label;
              locStatus.textContent = `Đã chọn: ${d.label}`;
              return;
            }
          }
        } catch {}
        if (request !== revision) return;
        locStatus.textContent = `Đã chọn tọa độ (${fLat}, ${fLng})`;
      }
    }

    function pickSuggestion(item) {
      addrInput.value = item.label;
      suggestBox.hidden = true;
      suggestBox.replaceChildren();
      void setCoords(Number(item.lat), Number(item.lng), false);
      if (pickerMap) pickerMap.setView([Number(item.lat), Number(item.lng)], 17);
      locStatus.textContent = `Đã định vị: ${item.label}`;
    }

    async function fetchSuggestions(query) {
      const q = query.trim();
      if (q.length < 2) {
        suggestBox.hidden = true;
        suggestBox.replaceChildren();
        return;
      }
      const seq = ++suggestSeq;
      try {
        const r = await fetch(`/geocode?q=${encodeURIComponent(q)}`);
        if (seq !== suggestSeq || !r.ok) return;
        const d = await r.json();
        const items = d.items || [];
        if (!items.length) {
          suggestBox.hidden = true;
          suggestBox.replaceChildren();
          return;
        }
        suggestBox.replaceChildren(
          ...items.map((item) =>
            h(
              "button",
              {
                type: "button",
                class: "st-geo-item",
                onclick: () => pickSuggestion(item),
              },
              h("span", { class: "st-geo-pin", "aria-hidden": "true" }, "📍"),
              h("span", {}, item.label),
            ),
          ),
        );
        suggestBox.hidden = false;
      } catch {
        // Ignore transient geocode errors while typing
      }
    }

    addrInput.addEventListener("input", () => {
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => void fetchSuggestions(addrInput.value), 280);
    });
    addrInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") suggestBox.hidden = true;
    });
    document.addEventListener("click", (e) => {
      if (!geoWrap.contains(e.target)) suggestBox.hidden = true;
    });

    const myLocBtn = h("button", {
      type: "button",
      class: "button st-btn-highlight st-btn-locate",
      title: "Lấy tọa độ hiện tại từ thiết bị",
      onclick: async () => {
        if (!window.isSecureContext) {
          locStatus.textContent = "Định vị cần HTTPS hoặc localhost. Hãy kéo ghim 3D hoặc nhập địa chỉ trên bản đồ.";
          return;
        }
        if (!navigator.geolocation) {
          locStatus.textContent = "Trình duyệt chưa hỗ trợ định vị. Hãy kéo ghim 3D hoặc nhập địa chỉ.";
          return;
        }
        locStatus.textContent = "Đang lấy vị trí chính xác từ thiết bị…";
        try {
          const request = ++revision;
          const pos = await requestDevicePosition();
          const { latitude, longitude, accuracy } = pos.coords;
          if (request !== revision) return;
          const place = await reviewPosition(pos, () => request === revision);
          if (request !== revision) return;
          if (!place) {
            locStatus.textContent = "Giữ nguyên vị trí. Bạn có thể chọn ghim hoặc nhập địa chỉ.";
            return;
          }
          const zoom = accuracy <= 100 ? 17 : accuracy <= 500 ? 15 : accuracy <= 2000 ? 13 : 11;
          if (pickerMap) pickerMap.setView([latitude, longitude], zoom);
          showUserDotOnPicker(latitude, longitude, accuracy);
          void setCoords(latitude, longitude);
          addrInput.value = place;
          locStatus.textContent = "Đã chọn " + place + " (±" + formatAccuracy(accuracy) + ")";
        } catch (error) {
          if (error?.code === 1) {
            locStatus.textContent = "Yêu cầu vị trí bị từ chối. Hãy cấp quyền vị trí hoặc bấm/kéo ghim 3D trên bản đồ.";
          } else {
            locStatus.textContent = "Không thể lấy tọa độ từ thiết bị. Hãy kiểm tra Dịch vụ định vị hoặc bấm/kéo ghim 3D trên bản đồ.";
          }
        }
      },
    });
    myLocBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/></svg><span>Vị trí hiện tại</span>`;

    const findOnMapBtn = h("button", {
      type: "button",
      class: "button st-btn-highlight st-btn-search",
      onclick: async () => {
        const q = addrInput.value.trim();
        if (q.length < 2) return;
        locStatus.textContent = "Đang tìm trên bản đồ…";
        try {
          const r = await fetch(`/geocode?q=${encodeURIComponent(q)}`);
          if (r.ok) {
            const d = await r.json();
            const hit = d.items?.[0];
            if (hit) {
              pickSuggestion(hit);
              return;
            }
          }
        } catch {}
        locStatus.textContent = "Không tìm thấy địa chỉ này. Hãy bấm trực tiếp lên bản đồ.";
      },
    });
    findOnMapBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg><span>Tìm trên bản đồ</span>`;

    setTimeout(() => {
      if (!mapBox.isConnected || typeof window.L === "undefined") return;
      pickerMap = window.L.map(mapBox, {
        center: [startLat, startLng],
        zoom: 15,
        scrollWheelZoom: true,
      });
      window.L.tileLayer(
        "https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}&hl=vi",
        { subdomains: ["0", "1", "2", "3"], maxZoom: 20 },
      ).addTo(pickerMap);
      const pinIcon = window.L.divIcon({
        className: "",
        html: `<div class="ev-map-pin-3d pin-ok"><img src="./assets/station-icon-3d.jpg" alt="" /><span class="ev-map-pin-dot"></span></div>`,
        iconSize: [46, 54],
        iconAnchor: [23, 54],
      });
      pickerMarker = window.L.marker([startLat, startLng], {
        icon: pinIcon,
        draggable: true,
      }).addTo(pickerMap);
      showUserDotOnPicker(13.7559, 109.2155);
      pickerMap.on("click", (ev) => {
        suggestBox.hidden = true;
        void setCoords(ev.latlng.lat, ev.latlng.lng, true);
      });
      pickerMarker.on("dragend", () => {
        suggestBox.hidden = true;
        const p = pickerMarker.getLatLng();
        void setCoords(p.lat, p.lng, true);
      });
      setTimeout(() => pickerMap?.invalidateSize(), 150);
    }, 80);

    const sectionEl = h(
      "div",
      { class: "st-form-section" },
      h(
        "div",
        { class: "st-section-head" },
        h("span", { class: "st-section-num" }, stepNum),
        h("h4", {}, "Vị trí trạm trên Bản đồ vệ tinh"),
      ),
      h(
        "div",
        { class: "st-loc-toolbar" },
        geoWrap,
        h("div", { class: "st-loc-actions" }, findOnMapBtn, myLocBtn),
      ),
      mapBox,
      locStatus,
      h("div", { class: "form-grid", style: "margin-top:8px" }, latField, lngField),
    );
    sectionEl.refreshMap = () => {
      setTimeout(() => pickerMap?.invalidateSize(), 100);
    };
    return sectionEl;
  }

  function buildWizardForm(steps, submitLabel, onSubmit) {
    let current = 0;
    const counterEl = h("span", { class: "wiz-step-counter" });
    const pctEl = h("span", { class: "wiz-step-pct" });
    const errEl = h("div", { class: "wiz-err", hidden: "" });
    const segs = steps.map(() =>
      h("div", { class: "wiz-seg" }, h("div", { class: "wiz-seg-fill" })),
    );
    const stepBtns = steps.map((s, idx) =>
      h(
        "button",
        {
          type: "button",
          class: "wiz-step-btn",
          onclick: () => {
            if (idx <= current || validateStep(current)) goTo(idx);
          },
        },
        h("span", { class: "wiz-step-num" }, String(idx + 1)),
        h("span", {}, s.label),
      ),
    );
    const stepper = h(
      "div",
      { class: "wiz-stepper", style: `--wiz-count:${steps.length}` },
      h("div", { class: "wiz-stepper-top" }, counterEl, pctEl),
      h("div", { class: "wiz-segments" }, ...segs),
      h("div", { class: "wiz-steps" }, ...stepBtns),
    );
    const panes = steps.map((s) => h("div", { class: "wiz-pane" }, s.node));

    const prevBtn = h(
      "button",
      {
        type: "button",
        class: "button secondary",
        onclick: () => goTo(current - 1),
      },
      "← Quay lại",
    );
    const nextBtn = h(
      "button",
      {
        type: "button",
        class: "button primary",
        onclick: () => {
          if (validateStep(current)) goTo(current + 1);
        },
      },
      "Tiếp tục →",
    );
    const submitBtn = h(
      "button",
      { type: "submit", class: "button primary" },
      submitLabel,
    );

    const formEl = h(
      "form",
      { class: "p2-form" },
      stepper,
      ...panes,
      errEl,
      h(
        "div",
        { class: "wiz-footer" },
        prevBtn,
        h("div", { class: "wiz-footer-right" }, nextBtn, submitBtn),
      ),
    );

    function validateStep(idx) {
      errEl.hidden = true;
      errEl.textContent = "";
      const fn = steps[idx]?.validate;
      if (fn) {
        const msg = fn(formEl);
        if (msg) {
          errEl.textContent = msg;
          errEl.hidden = false;
          return false;
        }
      }
      return true;
    }

    function goTo(idx, animate = true) {
      const prevIdx = current;
      current = Math.max(0, Math.min(steps.length - 1, idx));
      const dirClass = current >= prevIdx ? "anim-next" : "anim-prev";
      errEl.hidden = true;
      counterEl.textContent = `Bước ${current + 1} / ${steps.length}`;
      pctEl.textContent = steps[current]?.label || "";
      segs.forEach((seg, i) => {
        seg.classList.toggle("is-done", i < current);
        seg.classList.toggle("is-active", i === current);
      });
      stepBtns.forEach((b, i) => {
        b.classList.toggle("is-active", i === current);
        b.classList.toggle("is-done", i < current);
        b.querySelector(".wiz-step-num").textContent =
          i < current ? "✓" : String(i + 1);
      });
      panes.forEach((p, i) => {
        p.classList.remove("anim-next", "anim-prev");
        p.hidden = i !== current;
        if (i === current && animate) {
          void p.offsetWidth;
          p.classList.add(dirClass);
        }
      });
      prevBtn.hidden = current === 0;
      const isLast = current === steps.length - 1;
      nextBtn.hidden = isLast;
      submitBtn.hidden = !isLast;
      steps[current]?.onEnter?.();
    }

    formEl.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!validateStep(current)) return;
      context.withBusyButton(submitBtn, () => onSubmit(formEl), (err) => {
        errEl.textContent = err.message || "Không thể lưu dữ liệu.";
        errEl.hidden = false;
      });
    });

    goTo(0, false);
    return formEl;
  }

  const metadata = (f) => ({
    name: u.value(f, "name"),
    address: u.value(f, "address"),
    latitude: Number(u.value(f, "latitude")),
    longitude: Number(u.value(f, "longitude")),
    imageUrl: u.value(f, "imageUrl") || null,
  });

  function create() {
    if (!canCreate()) return;
    stopPoll();
    const nameField = u.field("Tên trạm sạc", "name", "", {
      maxlength: 200,
      placeholder: "VD: Trạm sạc VinFast Bãi Biển Quy Nhơn",
    });
    const codeField = u.field("Mã trạm (tự động tạo từ tên)", "code", "", {
      maxlength: 80,
      placeholder: "VD: tram-bai-bien-qn",
    });
    const nameInput = nameField.querySelector("input");
    const codeInput = codeField.querySelector("input");
    let codeTouched = false;
    codeInput.addEventListener("input", () => {
      codeTouched = true;
    });
    nameInput.addEventListener("input", () => {
      if (!codeTouched) codeInput.value = slugifyCode(nameInput.value);
    });

    const priceField = u.field("Đơn giá ban đầu (VND/kWh)", "price", "3.500", {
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
    const pricePresets = h(
      "div",
      { class: "st-preset-row" },
      ...["3.400", "3.500", "3.800", "4.200"].map((p) =>
        h(
          "button",
          {
            type: "button",
            class: "st-preset-chip",
            onclick: () => {
              priceInput.value = p;
            },
          },
          `${p} ₫/kWh`,
        ),
      ),
    );

    const imageSection = buildImagePicker(STATION_PHOTOS[0]);
    const infoSection = h(
      "div",
      { class: "st-form-section" },
      h(
        "div",
        { class: "st-section-head" },
        h("span", { class: "st-section-num" }, "2"),
        h("h4", {}, "Thông tin cơ bản & đơn giá"),
      ),
      h("div", { class: "form-grid" }, nameField, codeField),
      h("div", { style: "margin-top:8px" }, priceField, pricePresets),
    );
    const locationSection = buildLocationPicker(null, "3");
    const openingSection = h(
      "div",
      { class: "st-form-section" },
      h(
        "div",
        { class: "st-section-head" },
        h("span", { class: "st-section-num" }, "4"),
        h("h4", {}, "Lịch & giờ mở cửa hàng tuần"),
      ),
      ...openingFields(u),
      h("div", { style: "margin-top:12px" }, u.reason("Khai báo trạm sạc mới")),
    );

    u.dialog(
      "Thêm trạm sạc mới",
      u.note(
        "Hoàn tất 4 bước ngắn gọn để tạo trạm mới, sau đó thêm trụ & cổng sạc để bật phục vụ trên bản đồ.",
      ),
      buildWizardForm(
        [
          { label: "Ảnh trạm", node: imageSection },
          {
            label: "Thông tin & giá",
            node: infoSection,
            validate: (f) => {
              if (!u.value(f, "name")) return "Vui lòng nhập tên trạm sạc.";
              if (!u.value(f, "code")) return "Vui lòng nhập mã trạm.";
              if (!u.value(f, "price").replace(/\D/g, ""))
                return "Vui lòng nhập đơn giá ban đầu.";
              return null;
            },
          },
          {
            label: "Vị trí bản đồ",
            node: locationSection,
            onEnter: () => locationSection.refreshMap?.(),
            validate: (f) =>
              !u.value(f, "address")
                ? "Vui lòng nhập hoặc chọn địa chỉ trên bản đồ."
                : null,
          },
          {
            label: "Giờ mở cửa",
            node: openingSection,
            validate: (f) =>
              !u.value(f, "reason") ? "Vui lòng nhập lý do khởi tạo." : null,
          },
        ],
        "Tạo trạm sạc",
        async (f) => {
          if (!canCreate()) return;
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
          u.notify("Đã tạo trạm sạc mới thành công!", "success");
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
        [u.reason("Đã kiểm tra và phục vụ lại")],
        "Xác nhận",
        async (f) => {
          await u.post(`/operator/maintenance/${enc(job.jobId)}/restore`, {
            expectedVersion: job.version,
            reason: u.value(f, "reason") || "Đã kiểm tra và phục vụ lại",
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
    const owner = u.getUser();
    const current = () => owner?.role === "MANAGER" && owner === u.getUser() && target.isConnected;
    const root = h("div", { class: "p2-list" });

    function renderHardwareBoard(d) {
      const s = d.session;
      const sensor = (title, value, on, off, alert = false) =>
        h(
          "div",
          { class: "esp-sensor" + (alert && d.online && value ? " alarm" : "") },
          h("span", { class: "hint" }, title),
          h("strong", {}, !d.online || value == null ? "—" : value ? on : off),
        );
      return h(
        "article",
        { class: "esp-board" },
        h(
          "div",
          { class: "card-top" },
          h("h3", {}, `Giám sát trực tiếp · ${d.port}`),
          h(
            "strong",
            { class: d.online ? "esp-on" : "esp-off" },
            d.online ? "● Đang kết nối" : "○ Mất kết nối",
          ),
        ),
        h(
          "p",
          { class: "hint" },
          `${d.device} · ${d.updatedAt ? "Cập nhật " + new Date(d.updatedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "Chưa nhận dữ liệu"}`,
        ),
        d.locked ? u.note("Cổng đang khóa do sự cố.", true) : null,
        h(
          "div",
          { class: "esp-grid" },
          h(
            "section",
            {},
            h("h4", {}, "Phiên sạc"),
            s ? context.badge(s.status) : h("strong", {}, "Không có phiên đang mở"),
            s
              ? context.details([
                  ["Mã phiên", s.id],
                  ["Bắt đầu", s.start ? context.time(s.start) : "Chờ xác nhận"],
                  ["Hạn kết thúc", context.time(s.end)],
                  ["Đơn giá", context.money(s.tariff) + " / kWh"],
                  ["Điện năng đã sạc", context.energy(s.energyWh)],
                  ["Phí tạm tính", context.money(s.fee)],
                ])
              : null,
          ),
          h(
            "section",
            {},
            h("h4", {}, "Đầu ra sạc"),
            h(
              "strong",
              { class: "esp-value" },
              d.online ? (d.enabled ? "Đang cấp điện" : "Đã ngắt") : "—",
            ),
            h("p", {}, "Công suất " + (!d.online ? "—" : d.enabled ? "7 kW" : "0 kW")),
            h("p", { class: "hint" }, "Ghi nhận sản lượng điện theo thời gian cấp nguồn thực tế."),
          ),
        ),
        h("h4", {}, "Cảm biến và đầu đọc"),
        h(
          "div",
          { class: "esp-sensors" },
          sensor("Cảm biến lửa", d.flame, "Phát hiện lửa", "Không phát hiện", true),
          sensor("Bảo vệ ngắn mạch", d.short, "Phát hiện ngắn mạch", "Bình thường", true),
          sensor("Tín hiệu đầy", d.full, "Đã đầy", "Chưa kích hoạt"),
          sensor("Cảm ứng", d.touch, "Đang chạm", d.touchRecent ? "Vừa chạm" : "Đang chờ"),
          sensor("RC522", d.reader, d.scan ? "Vừa quét thẻ" : "Sẵn sàng", "Không phản hồi"),
        ),
      );
    }

    function renderDetail(station, liveDevices = []) {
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
        u.button("Sửa thông tin & ảnh", () => {
          stopPoll();
          const imageSection = buildImagePicker(
            stationPhotoUrl(station.stationId, station.imageUrl),
          );
          const nameSection = h(
            "div",
            { class: "st-form-section" },
            h(
              "div",
              { class: "st-section-head" },
              h("span", { class: "st-section-num" }, "2"),
              h("h4", {}, "Tên hiển thị & lý do cập nhật"),
            ),
            u.field("Tên trạm sạc", "name", station.name || "", { maxlength: 200 }),
            h("div", { style: "margin-top:8px" }, u.reason("Cập nhật thông tin trạm")),
          );
          const locationSection = buildLocationPicker(station, "3");
          u.dialog(
            "Cập nhật thông tin & ảnh trạm",
            u.actions(
              u.button("← Quay lại chi tiết", () => detail(id), "secondary small"),
            ),
            buildWizardForm(
              [
                { label: "Ảnh trạm", node: imageSection },
                {
                  label: "Tên & lý do",
                  node: nameSection,
                  validate: (f) => {
                    if (!u.value(f, "name")) return "Vui lòng nhập tên trạm.";
                    if (!u.value(f, "reason")) return "Vui lòng nhập lý do cập nhật.";
                    return null;
                  },
                },
                {
                  label: "Vị trí bản đồ",
                  node: locationSection,
                  onEnter: () => locationSection.refreshMap?.(),
                  validate: (f) =>
                    !u.value(f, "address")
                      ? "Vui lòng chọn hoặc nhập địa chỉ trạm."
                      : null,
                },
              ],
              "Lưu thay đổi",
              async (f) => {
                await u.post(`/operator/stations/${enc(id)}/update`, {
                  expectedVersion: station.configVersion,
                  ...metadata(f),
                  reason: u.value(f, "reason"),
                });
                await refresh();
                await detail(id);
                u.notify("Đã cập nhật thông tin & ảnh trạm.", "success");
              },
            ),
          );
        }),
        u.button("Thêm trụ", () => addPillar(station)),
        u.button("Đổi giờ mở cửa", () => {
          stopPoll();
          beginChange(
            context,
            {
              type: "STATION",
              id,
              version: station.configVersion,
              stationId: id,
              openingWindows: station.openingWindows,
              hasOpenJob: Boolean(stationJob),
              onlyConfig: true,
            },
            async () => {
              await refresh();
              await detail(id);
            },
            () => detail(id),
          );
        }),
        !stationJob && station.serviceStatus === "AVAILABLE"
          ? u.button(
              "Bảo trì trạm",
              () => {
                stopPoll();
                quickStatusAction(
                  context,
                  {
                    type: "STATION",
                    id,
                    version: station.configVersion,
                    label: station.name,
                  },
                  "MAINTENANCE",
                  async () => {
                    await refresh();
                    await detail(id);
                  },
                  () => detail(id),
                );
              },
              "warn",
            )
          : null,
        !stationJob && station.serviceStatus === "AVAILABLE"
          ? u.button(
              "Vô hiệu hóa trạm",
              () => {
                stopPoll();
                quickStatusAction(
                  context,
                  {
                    type: "STATION",
                    id,
                    version: station.configVersion,
                    label: station.name,
                  },
                  "DEACTIVATE",
                  async () => {
                    await refresh();
                    await detail(id);
                  },
                  () => detail(id),
                );
              },
              "danger-soft",
            )
          : null,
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
                "Đổi thông số cổng",
                () => {
                  stopPoll();
                  beginChange(
                    context,
                    {
                      type: "PORT",
                      id: port.portId,
                      version: port.version,
                      stationId: id,
                      hasOpenJob: Boolean(portJob),
                      parentBlocked: Boolean(stationJob || pillarJob || parentPaused),
                      onlyConfig: true,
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
              !portJob && !parentPaused && port.serviceStatus === "AVAILABLE"
                ? u.button(
                    "Bảo trì",
                    () => {
                      stopPoll();
                      quickStatusAction(
                        context,
                        {
                          type: "PORT",
                          id: port.portId,
                          version: port.version,
                          label: port.label || port.code,
                        },
                        "MAINTENANCE",
                        async () => {
                          await refresh();
                          await detail(id);
                        },
                        () => detail(id),
                      );
                    },
                    "warn small",
                  )
                : null,
              !portJob && !parentPaused && port.serviceStatus === "AVAILABLE"
                ? u.button(
                    "Vô hiệu hóa",
                    () => {
                      stopPoll();
                      quickStatusAction(
                        context,
                        {
                          type: "PORT",
                          id: port.portId,
                          version: port.version,
                          label: port.label || port.code,
                        },
                        "DEACTIVATE",
                        async () => {
                          await refresh();
                          await detail(id);
                        },
                        () => detail(id),
                      );
                    },
                    "danger-soft small",
                  )
                : null,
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

        const needsActivePort = !pillar.ports?.some(port => port.serviceStatus === "AVAILABLE");
        const activationHint = pillar.ports?.length
          ? "Chờ thiết bị kết nối, chọn “Bật phục vụ cổng” cho ít nhất một cổng, sau đó bật phục vụ trụ."
          : "Thêm cổng sạc và bật phục vụ cổng trước khi bật trụ.";
        const pillarCard = u.card(
          pillar.label || pillar.code,
          `${(pillar.ports || []).length} cổng sạc`,
          !pillarJob && pillar.serviceStatus !== "AVAILABLE" && needsActivePort
            ? u.note(activationHint) : null,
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
                    needsActivePort ? { disabled: true, title: activationHint } : {},
                  )
                : null,
            u.button("Thêm cổng", () => addPort(station, pillar)),
            u.button("Sửa tên trụ", () =>
              rename("pillars", pillar.pillarId, pillar, () => detail(id)),
            ),
            !pillarJob &&
            !stationJob &&
            !stationPaused &&
            pillar.serviceStatus === "AVAILABLE"
              ? u.button(
                  "Bảo trì trụ",
                  () => {
                    stopPoll();
                    quickStatusAction(
                      context,
                      {
                        type: "PILLAR",
                        id: pillar.pillarId,
                        version: pillar.version,
                        label: pillar.label || pillar.code,
                      },
                      "MAINTENANCE",
                      async () => {
                        await refresh();
                        await detail(id);
                      },
                      () => detail(id),
                    );
                  },
                  "warn",
                )
              : null,
            !pillarJob &&
            !stationJob &&
            !stationPaused &&
            pillar.serviceStatus === "AVAILABLE"
              ? u.button(
                  "Vô hiệu hóa trụ",
                  () => {
                    stopPoll();
                    quickStatusAction(
                      context,
                      {
                        type: "PILLAR",
                        id: pillar.pillarId,
                        version: pillar.version,
                        label: pillar.label || pillar.code,
                      },
                      "DEACTIVATE",
                      async () => {
                        await refresh();
                        await detail(id);
                      },
                      () => detail(id),
                    );
                  },
                  "danger-soft",
                )
              : null,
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
          u.note("Chưa có trụ. Thêm trụ rồi khai báo cổng để kết nối thiết bị."),
        );

      updateReadout(root,
        ...[
          syncBar,
          stationJob
            ? u.note(
                `Trạm đang trong hồ sơ bảo trì: ${stationJob.reason || "Chưa ghi lý do"}.`,
                true,
              )
            : null,
          stationActions,
          ...liveDevices.map(renderHardwareBoard),
          ...pillarNodes,
        ].filter(Boolean),
      );
    }

    async function fetchDetail() {
      const [fresh, monitor] = await Promise.all([
        u.api(`/operator/stations/${enc(id)}/config`),
        u.api("/iot/monitor").catch(() => ({ items: [] })),
      ]);
      const liveDevices = (monitor?.items || []).filter((d) => d.stationId === id);
      return { fresh, liveDevices };
    }

    async function syncNow() {
      const { fresh, liveDevices } = await fetchDetail();
      if (current() && root.isConnected) renderDetail(fresh, liveDevices);
      return { fresh, liveDevices };
    }

    const { fresh: initial, liveDevices: initialLive } = await fetchDetail();
    if (!current()) return;
    u.dialog(initial.name, root);
    renderDetail(initial, initialLive);

    pollTimer = setInterval(async () => {
      if (!current() || !root.isConnected) {
        stopPoll();
        return;
      }
      try {
        if (!document.hidden && !root.querySelector('button[aria-busy="true"]')) await syncNow();
      } catch {
        // Bỏ qua lỗi mạng tạm thời trong lần đồng bộ nền.
      }
    }, initialLive.length ? 3000 : 5000);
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
        "Chọn nguồn thiết bị và mã thiết bị duy nhất. Nguồn sẽ tự nhận cấu hình mới.",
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
            "Nguồn thiết bị",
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
