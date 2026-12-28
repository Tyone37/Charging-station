// Google Maps API (Satellite Hybrid default) with automatic Google Satellite Hybrid tile fallback
let configPromise = null;
let googleSdkPromise = null;
let mapEngine = null; // "google" | "leaflet"
let currentMode = "hybrid"; // "hybrid" (satellite + labels) | "roadmap"

// Google Maps state
let gMap = null;
let gInfoWindow = null;
const gMarkers = new Map();

// Leaflet fallback state (uses Google Satellite Hybrid tiles)
let lMap = null;
let lTileLayer = null;
let lMarkerLayer = null;
let lUserMarker = null;
let lAccuracyCircle = null;
let deviceLocation = null;
let shouldFocusDeviceLocation = false;
let pickLocationMode = false;
let gUserMarker = null;
let gAccuracyCircle = null;
let mapResizeTimer;
const lMarkers = new Map();

let lastRenderArgs = null;
let googleAuthFailed = false;

window.gm_authFailure = () => {
  googleAuthFailed = true;
  if (lastRenderArgs) {
    const { container, stations, onSelectStation, center } = lastRenderArgs;
    gMap = null;
    gInfoWindow = null;
    gMarkers.clear();
    container.innerHTML = "";
    renderWithLeafletGoogleTiles(container, stations, onSelectStation, center);
  }
};

const STATION_PHOTOS = [
  "./assets/stations/station-1.jpg",
  "./assets/stations/station-2.jpg",
  "./assets/stations/station-3.jpg",
  "./assets/stations/station-4.png",
  "./assets/stations/station-5.jpg",
  "./assets/stations/station-6.jpg",
  "./assets/stations/station-7.jpg",
  "./assets/stations/station-8.jpg",
  "./assets/stations/station-9.jpg",
];

const STATION_PHOTO_MAP = {
  "station-1": STATION_PHOTOS[0],
  "station-qn-1": STATION_PHOTOS[1],
  "station-qn-2": STATION_PHOTOS[2],
  "station-qn-3": STATION_PHOTOS[3],
  "station-qn-4": STATION_PHOTOS[4],
  "station-qn-5": STATION_PHOTOS[5],
  "station-2": STATION_PHOTOS[6],
  "station-3": STATION_PHOTOS[7],
  "station-4": STATION_PHOTOS[8],
  "station-5": STATION_PHOTOS[0],
  "station-6": STATION_PHOTOS[4],
  "station-7": STATION_PHOTOS[7],
};

export function stationPhotoUrl(stationId, imageUrl) {
  if (imageUrl && typeof imageUrl === "string") return imageUrl;
  if (!stationId) return STATION_PHOTOS[0];
  if (STATION_PHOTO_MAP[stationId]) return STATION_PHOTO_MAP[stationId];
  let hash = 0;
  for (let i = 0; i < stationId.length; i++) {
    hash = (hash * 31 + stationId.charCodeAt(i)) >>> 0;
  }
  return STATION_PHOTOS[hash % STATION_PHOTOS.length];
}
export { STATION_PHOTOS };

const PILLAR_STATUS_META = {
  FIRE: { label: "Sự cố cháy", tone: "is-fault" },
  SHORT_CIRCUIT: { label: "Sự cố ngắn mạch", tone: "is-fault" },
  MAINTENANCE: { label: "Bảo trì", tone: "is-warn" },
  OUT_OF_SERVICE: { label: "Tạm ngừng", tone: "is-off" },
  BUSY: { label: "Đang kín cổng", tone: "is-warn" },
  AVAILABLE: { label: "Sẵn sàng", tone: "is-ok" },
};

function isFaultStation(station) {
  const eff = station?.effectiveStatus || station?.serviceStatus;
  return (
    eff === "FIRE" ||
    eff === "SHORT_CIRCUIT" ||
    station?.faultKind === "FIRE" ||
    station?.faultKind === "SHORT_CIRCUIT"
  );
}

function pinTone(station, showFaults = false) {
  if (showFaults && isFaultStation(station)) return "pin-fault";
  const eff = station?.effectiveStatus || station?.serviceStatus;
  if (eff === "FIRE" || eff === "SHORT_CIRCUIT" || eff === "MAINTENANCE" || eff === "OUT_OF_SERVICE") return "pin-off";
  if (eff && eff !== "AVAILABLE") return "pin-off";
  if (station.availablePorts === 0 && station.totalPorts > 0) return "pin-warn";
  return "pin-ok";
}

function pinHexColor(station, showFaults = false) {
  const tone = pinTone(station, showFaults);
  if (tone === "pin-fault") return "#dc2626";
  if (tone === "pin-off") return "#ef4444";
  if (tone === "pin-warn") return "#f59e0b";
  return "#10b981";
}

function moneyVnd(value) {
  try {
    return `${new Intl.NumberFormat("vi-VN").format(BigInt(value ?? "0"))} ₫`;
  } catch {
    return "—";
  }
}

function stationStateInfo(station, showFaults = false) {
  const eff = station?.effectiveStatus || station?.serviceStatus;
  if (showFaults && (eff === "FIRE" || station?.faultKind === "FIRE")) {
    return {
      cardTone: "tone-fault",
      pinClass: "pin-fault",
      pillTone: "is-fault",
      label: station?.faultLabel || "Sự cố cháy",
    };
  }
  if (showFaults && (eff === "SHORT_CIRCUIT" || station?.faultKind === "SHORT_CIRCUIT")) {
    return {
      cardTone: "tone-fault",
      pinClass: "pin-fault",
      pillTone: "is-fault",
      label: station?.faultLabel || "Sự cố ngắn mạch",
    };
  }
  if (eff && eff !== "AVAILABLE") {
    return {
      cardTone: "tone-off",
      pinClass: "pin-off",
      pillTone: "is-off",
      label: eff === "MAINTENANCE" ? "Đang bảo trì" : "Tạm ngừng phục vụ",
    };
  }
  if (station.availablePorts === 0 && station.totalPorts > 0) {
    return {
      cardTone: "tone-warn",
      pinClass: "pin-warn",
      pillTone: "is-warn",
      label: "Đang kín cổng",
    };
  }
  return {
    cardTone: "tone-ok",
    pinClass: "pin-ok",
    pillTone: "is-ok",
    label: "Còn cổng trống",
  };
}

const SVG_ICONS = {
  pin: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`,
  bolt: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>`,
  plug: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>`,
  route: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg>`,
  arrow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>`,
  nav: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>`,
};

function buildPopupNode(s, onSelectStation, opts = {}) {
  const showFaults = Boolean(opts.showFaults);
  const st = stationStateInfo(s, showFaults);
  const popupRoot = document.createElement("div");
  popupRoot.className = `state-card map-popup-card has-photo ${st.cardTone}`;

  const cover = document.createElement("div");
  cover.className = "map-popup-cover";
  const coverImg = document.createElement("img");
  coverImg.src = stationPhotoUrl(s.stationId, s.imageUrl);
  coverImg.alt = s.name || "Trạm sạc xe điện";
  coverImg.loading = "lazy";
  const pill = document.createElement("span");
  pill.className = `status-pill ${st.pillTone} map-popup-cover-pill`;
  pill.innerHTML = `<span class="status-pill-dot"></span><span>${st.label}</span>`;
  cover.append(coverImg, pill);

  const body = document.createElement("div");
  body.className = "map-popup-body";

  const head = document.createElement("div");
  head.className = "map-popup-head";

  const thumbWrap = document.createElement("div");
  thumbWrap.className = "map-popup-thumb-wrap";
  const thumb = document.createElement("img");
  thumb.src = "./assets/station-icon-3d.jpg";
  thumb.alt = "";
  thumb.className = "map-popup-thumb";
  thumbWrap.append(thumb);

  const headText = document.createElement("div");
  headText.className = "map-popup-head-text";

  const title = document.createElement("h4");
  title.textContent = s.name;

  headText.append(title);
  head.append(thumbWrap, headText);

  const addr = document.createElement("p");
  addr.className = "map-popup-addr";
  const addrText = document.createElement("span");
  addrText.textContent = s.address || "";
  addr.innerHTML = SVG_ICONS.pin;
  addr.append(addrText);

  let faultBanner = null;
  if (showFaults && (s.faultKind || s.faultReason)) {
    faultBanner = document.createElement("div");
    faultBanner.className = "map-popup-fault-banner";
    const strong = document.createElement("strong");
    strong.textContent =
      s.faultLabel ||
      (s.faultKind === "SHORT_CIRCUIT" ? "Cảnh báo ngắn mạch" : "Cảnh báo cháy");
    faultBanner.append(strong);
    if (s.faultReason) {
      const reason = document.createElement("span");
      reason.textContent = s.faultReason;
      faultBanner.append(reason);
    }
  }

  const infoGrid = document.createElement("div");
  infoGrid.className = "map-popup-info-grid";

  const priceVal = s.currentPriceVndPerKwh ?? s.priceVndPerKwh;
  const priceBox = document.createElement("div");
  priceBox.className = "map-popup-info-box is-price";
  priceBox.innerHTML = `<div class="map-popup-info-label">${SVG_ICONS.bolt}<span>Đơn giá sạc</span></div><strong>${moneyVnd(priceVal)}<small>/ kWh</small></strong>`;

  const total = Number(s.totalPorts ?? 0);
  const avail =
    st.pinClass === "pin-off" || st.pinClass === "pin-fault"
      ? 0
      : Number(s.availablePorts ?? 0);
  const ratio =
    st.pinClass === "pin-off" || st.pinClass === "pin-fault"
      ? 0
      : total > 0
        ? Math.round((avail / total) * 100)
        : 100;
  const portBox = document.createElement("div");
  portBox.className = "map-popup-info-box";
  const portsText = total > 0 ? `${avail} / ${total} <small>cổng</small>` : "Sẵn sàng";
  portBox.innerHTML = `<div class="map-popup-info-label">${SVG_ICONS.plug}<span>Cổng khả dụng</span></div><strong>${portsText}</strong><div class="map-popup-port-bar"><div class="map-popup-port-fill" style="width:${ratio}%"></div></div>`;

  infoGrid.append(priceBox, portBox);

  const meta = document.createElement("div");
  meta.className = "map-popup-meta";

  const ps = s.pillarsSummary;
  if (ps && ps.total > 0) {
    if (showFaults && ps.fault > 0) {
      const fChip = document.createElement("span");
      fChip.className = "map-popup-chip is-fault";
      fChip.innerHTML = `${SVG_ICONS.bolt}<span>${ps.fault}/${ps.total} trụ sự cố</span>`;
      meta.append(fChip);
    }
    if (ps.maintenance > 0 && st.pinClass !== "pin-off") {
      const pChip = document.createElement("span");
      pChip.className = "map-popup-chip is-warn";
      pChip.innerHTML = `${SVG_ICONS.bolt}<span>${ps.maintenance}/${ps.total} trụ bảo trì</span>`;
      meta.append(pChip);
    }
    const pausedCount = (ps.outOfService || 0) + (showFaults ? 0 : (ps.fault || 0));
    if (pausedCount > 0 && st.pinClass !== "pin-off") {
      const oChip = document.createElement("span");
      oChip.className = "map-popup-chip is-off";
      oChip.innerHTML = `${SVG_ICONS.bolt}<span>${pausedCount}/${ps.total} trụ tạm ngừng</span>`;
      meta.append(oChip);
    }
  }

  if (Number.isFinite(s.distanceKm)) {
    const dist = document.createElement("span");
    dist.className = "map-popup-chip";
    dist.innerHTML = `${SVG_ICONS.route}<span>${formatDistance(s.distanceKm)} · đường lái xe</span>`;
    meta.append(dist);
  }
  for (const ct of s.connectorTypes || []) {
    const c = document.createElement("span");
    c.className = "map-popup-chip";
    const span = document.createElement("span");
    span.textContent = ct;
    c.innerHTML = SVG_ICONS.plug;
    c.append(span);
    meta.append(c);
  }

  let pillarsList = null;
  if (showFaults && Array.isArray(s.pillars) && s.pillars.length > 0) {
    pillarsList = document.createElement("div");
    pillarsList.className = "map-popup-pillars";
    for (const pl of s.pillars.slice(0, 6)) {
      const pm = PILLAR_STATUS_META[pl.status] || {
        label: pl.status || "Sẵn sàng",
        tone: "is-ok",
      };
      const row = document.createElement("div");
      row.className = `map-popup-pillar-row ${pm.tone}`;
      const left = document.createElement("span");
      left.className = "map-popup-pillar-name";
      const dot = document.createElement("i");
      dot.className = `map-popup-pillar-dot ${pm.tone}`;
      const labelEl = document.createElement("span");
      labelEl.textContent = pl.label || pl.code || "Trụ sạc";
      left.append(dot, labelEl);
      const right = document.createElement("span");
      right.className = "map-popup-pillar-state";
      right.textContent = pl.faultLabel || pm.label;
      row.append(left, right);
      pillarsList.append(row);
    }
    if (s.pillars.length > 6) {
      const more = document.createElement("div");
      more.className = "map-popup-pillar-more";
      more.textContent = `+${s.pillars.length - 6} trụ khác`;
      pillarsList.append(more);
    }
  }

  const actions = document.createElement("div");
  actions.className = "map-popup-actions";

  const actionLabel =
    opts.actionLabel === undefined ? "Chọn cổng" : opts.actionLabel;
  if (actionLabel !== null && onSelectStation) {
    const bookBtn = document.createElement("button");
    bookBtn.type = "button";
    bookBtn.className = "map-popup-btn primary";
    const span = document.createElement("span");
    span.textContent = actionLabel;
    bookBtn.append(span);
    bookBtn.insertAdjacentHTML("beforeend", SVG_ICONS.arrow);
    bookBtn.addEventListener("click", () => onSelectStation(s.stationId));
    actions.append(bookBtn);
  }

  const dirLink = document.createElement("a");
  dirLink.className = "map-popup-btn secondary";
  dirLink.href = directionsUrl(s);
  dirLink.target = "_blank";
  dirLink.rel = "noopener noreferrer";
  dirLink.innerHTML = `${SVG_ICONS.nav}<span>Chỉ đường</span>`;
  actions.append(dirLink);

  body.append(head, addr);
  if (faultBanner) body.append(faultBanner);
  body.append(infoGrid, meta);
  if (pillarsList) body.append(pillarsList);
  body.append(actions);
  popupRoot.append(cover, body);
  return popupRoot;
}

async function getMapsConfig() {
  if (!configPromise) {
    configPromise = fetch("/maps-config", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : { googleMapsApiKey: "" }))
      .catch(() => ({ googleMapsApiKey: "" }));
  }
  return configPromise;
}

function loadGoogleMapsSdk(apiKey) {
  if (window.google?.maps?.Map) return Promise.resolve(window.google.maps);
  if (!googleSdkPromise) {
    googleSdkPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&language=vi&region=VN`;
      script.async = true;
      script.defer = true;
      script.onload = () => {
        if (window.google?.maps?.Map) resolve(window.google.maps);
        else reject(new Error("Google Maps SDK loaded without Map constructor"));
      };
      script.onerror = () => reject(new Error("Failed to load Google Maps SDK"));
      document.head.appendChild(script);
    });
  }
  return googleSdkPromise;
}

function setMapMode(mode) {
  currentMode = mode === "roadmap" ? "roadmap" : "hybrid";
  const hybridBtn = document.getElementById("map-mode-hybrid");
  const roadBtn = document.getElementById("map-mode-roadmap");
  if (hybridBtn && roadBtn) {
    hybridBtn.className = `button ${currentMode === "hybrid" ? "primary" : "secondary"} small`;
    roadBtn.className = `button ${currentMode === "roadmap" ? "primary" : "secondary"} small`;
  }
  if (mapEngine === "google" && gMap) {
    gMap.setMapTypeId(currentMode === "hybrid" ? "hybrid" : "roadmap");
  } else if (mapEngine === "leaflet" && lMap && window.L) {
    if (lTileLayer) lMap.removeLayer(lTileLayer);
    // Google Satellite Hybrid (lyrs=y) vs Google Street Roadmap (lyrs=m)
    const lyrs = currentMode === "hybrid" ? "y" : "m";
    lTileLayer = window.L.tileLayer(
      `https://mt{s}.google.com/vt/lyrs=${lyrs}&x={x}&y={y}&z={z}&hl=vi`,
      {
        subdomains: ["0", "1", "2", "3"],
        maxZoom: 20,
        attribution: "&copy; Google Maps",
      },
    ).addTo(lMap);
  }
}

let mapAnimation;
let mapPlaceholder;
let previousOverflow;
let mapTransitioning = false;

function toggleFullscreen(forceState) {
  const wrap = document.getElementById("stations-map-wrap");
  const btn = document.getElementById("map-fullscreen-btn");
  if (!wrap || !btn || mapTransitioning) return;
  const next =
    typeof forceState === "boolean"
      ? forceState
      : !wrap.classList.contains("is-fullscreen");
  if (next === wrap.classList.contains("is-fullscreen")) return;
  const center = lMap?.getCenter();
  const start = wrap.getBoundingClientRect();
  mapAnimation?.cancel();
  if (next) {
    previousOverflow = document.body.style.overflow;
    mapPlaceholder = document.createElement("div");
    mapPlaceholder.style.height = wrap.offsetHeight + "px";
    mapPlaceholder.style.margin = getComputedStyle(wrap).margin;
    wrap.before(mapPlaceholder);
  } else {
    mapPlaceholder?.remove();
  }
  wrap.classList.toggle("is-fullscreen", next);
  document.body.style.overflow = next ? "hidden" : previousOverflow;
  btn.title = next ? "Thu nhỏ bản đồ (Esc)" : "Phóng to bản đồ toàn màn hình";
  btn.setAttribute("aria-pressed", String(next));
  btn.textContent = next ? "✕ Thu nhỏ" : "⛶ Phóng to";
  btn.className = `button ${next ? "primary" : "secondary"} small`;
  const end = wrap.getBoundingClientRect();
  lMap?.invalidateSize({ animate: false, pan: false });
  if (center) lMap?.panTo(center, { animate: false });
  if (gMap && window.google?.maps?.event) {
    window.google.maps.event.trigger(gMap, "resize");
  }
  if (!wrap.animate || !end.width || !end.height ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const dx = start.left - end.left;
  const dy = start.top - end.top;
  mapTransitioning = true;
  wrap.style.willChange = "transform";
  wrap.style.isolation = "isolate";
  mapAnimation = wrap.animate([
    {
      transform: `translate(${dx}px, ${dy}px) scale(${start.width / end.width}, ${start.height / end.height})`,
      borderRadius: next ? "22px" : "0px",
    },
    { transform: "none", borderRadius: next ? "0px" : "22px" },
  ].map(frame => ({ ...frame, transformOrigin: "top left", zIndex: 2000 })), {
    duration: next ? 420 : 340,
    easing: "cubic-bezier(.22, .68, .25, 1)",
  });
  const finish = () => {
    mapTransitioning = false;
    wrap.style.willChange = "";
    wrap.style.isolation = "";
    mapAnimation = null;
    requestAnimationFrame(() => {
      lMap?.invalidateSize({ animate: false, pan: false });
      if (center) lMap?.panTo(center, { animate: false });
    });
  };
  mapAnimation.onfinish = finish;
  mapAnimation.oncancel = finish;
}

let modeButtonsWired = false;
function wireModeButtons() {
  if (modeButtonsWired) return;
  modeButtonsWired = true;
  document
    .getElementById("map-mode-hybrid")
    ?.addEventListener("click", () => setMapMode("hybrid"));
  document
    .getElementById("map-mode-roadmap")
    ?.addEventListener("click", () => setMapMode("roadmap"));
  document
    .getElementById("map-fullscreen-btn")
    ?.addEventListener("click", () => toggleFullscreen());
  document.addEventListener("keydown", (e) => {
    if (
      e.key === "Escape" &&
      document.getElementById("stations-map-wrap")?.classList.contains("is-fullscreen")
    ) {
      toggleFullscreen(false);
    }
  });
}

function renderWithGoogle(maps, container, stations, onSelectStation, center) {
  mapEngine = "google";
  const titleEl = document.getElementById("map-provider-title");
  if (titleEl) titleEl.textContent = "Bản đồ vệ tinh · Google Maps API";

  if (!gMap) {
    const startCenter = center
      ? { lat: center[0], lng: center[1] }
      : { lat: 13.7559, lng: 109.2155 };
    gMap = new maps.Map(container, {
      center: startCenter,
      zoom: 6,
      mapTypeId: currentMode,
      mapTypeControl: false,
      mapTypeControlOptions: {
        mapTypeIds: ["hybrid", "satellite", "roadmap", "terrain"],
      },
      streetViewControl: true,
      gestureHandling: "cooperative",
      fullscreenControl: false,
    });
    gInfoWindow = new maps.InfoWindow();
    gMap.addListener("click", (e) => {
      if (!pickLocationMode || !e.latLng) return;
      applyManualLocation(e.latLng.lat(), e.latLng.lng());
    });
  }

  for (const m of gMarkers.values()) m.setMap(null);
  gMarkers.clear();

  const bounds = new maps.LatLngBounds();
  let count = 0;

  for (const s of stations || []) {
    if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) continue;
    const pos = { lat: s.latitude, lng: s.longitude };
    const color = pinHexColor(s);
    const svgPin = {
      url:
        "data:image/svg+xml;charset=UTF-8," +
        encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="46" viewBox="0 0 38 46"><path d="M19 1C9.6 1 2 8.6 2 18c0 12.2 17 26.5 17 26.5S36 30.2 36 18C36 8.6 28.4 1 19 1z" fill="${color}" stroke="#ffffff" stroke-width="2.5"/><text x="19" y="23" text-anchor="middle" font-size="16" fill="#ffffff" font-family="Arial">⚡</text></svg>`,
        ),
      scaledSize: new maps.Size(36, 44),
      anchor: new maps.Point(18, 44),
    };

    const marker = new maps.Marker({
      position: pos,
      map: gMap,
      title: s.name,
      icon: svgPin,
    });

    marker.addListener("click", () => {
      gInfoWindow.setContent(buildPopupNode(s, onSelectStation));
      gInfoWindow.open({ anchor: marker, map: gMap });
    });

    gMarkers.set(s.stationId, { marker, station: s, onSelectStation });
    bounds.extend(pos);
    count++;
  }

  if (deviceLocation && shouldFocusDeviceLocation) {
    showDeviceLocation(true);
  } else {
    if (deviceLocation) showDeviceLocation(false);
    if (deviceLocation?.search && count) {
      bounds.extend({lat:deviceLocation.latitude,lng:deviceLocation.longitude});
      gMap.fitBounds(bounds,40);
    } else if (count === 1) {
      const only = [...gMarkers.values()][0].marker.getPosition();
      gMap.setCenter(only);
      gMap.setZoom(15);
    } else if (count > 1) {
      gMap.fitBounds(bounds, 40);
    } else if (center && Number.isFinite(center[0]) && Number.isFinite(center[1])) {
      gMap.setCenter({ lat: center[0], lng: center[1] });
      gMap.setZoom(13);
    }
  }
}

function installWheelHint(map) {
  const container = map.getContainer();
  const hint = document.createElement("div");
  hint.className = "map-wheel-hint";
  hint.textContent = "Giữ Ctrl và lăn chuột để phóng to hoặc thu nhỏ bản đồ";
  hint.hidden = true;
  container.append(hint);
  let timer;
  function onWheel(event) {
    clearTimeout(timer);
    hint.hidden = event.ctrlKey;
    if (event.ctrlKey) return;
    // Skip Leaflet's wheel handler while preserving native page scrolling.
    event.stopImmediatePropagation();
    timer = setTimeout(() => { hint.hidden = true; }, 1500);
  }
  container.addEventListener("wheel", onWheel, { capture: true, passive: true });
  map.once("unload", () => {
    container.removeEventListener("wheel", onWheel, true);
    clearTimeout(timer);
    hint.remove();
  });
}

function renderWithLeafletGoogleTiles(container, stations, onSelectStation, center) {
  if (typeof window.L === "undefined") return;
  mapEngine = "leaflet";
  const titleEl = document.getElementById("map-provider-title");
  if (titleEl) titleEl.textContent = "Bản đồ vệ tinh · Google Maps Satellite";

  if (!lMap) {
    const startCenter = center || [13.7559, 109.2155];
    lMap = window.L.map(container, {
      center: startCenter,
      zoom: 6,
      scrollWheelZoom: true,
      zoomControl: false,
    });
    installWheelHint(lMap);
    const LocateControl = window.L.Control.extend({
      options: { position: "bottomright" },
      onAdd() {
        const wrap = window.L.DomUtil.create("div", "leaflet-control map-locate-ctrl");
        const pickBtn = window.L.DomUtil.create("button", "map-locate-btn map-pick-btn", wrap);
        pickBtn.type = "button";
        pickBtn.title = "Chọn vị trí chính xác trên bản đồ";
        pickBtn.setAttribute("aria-label", "Chọn vị trí chính xác trên bản đồ");
        pickBtn.setAttribute("aria-pressed", "false");
        pickBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>`;
        const btn = window.L.DomUtil.create("button", "map-locate-btn", wrap);
        btn.type = "button";
        btn.title = "Định vị vị trí hiện tại của bạn";
        btn.setAttribute("aria-label", "Định vị vị trí hiện tại");
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/></svg>`;
        window.L.DomEvent.disableClickPropagation(wrap);
        pickBtn.addEventListener("click", () => setPickLocationMode(!pickLocationMode));
        btn.addEventListener("click", () => document.getElementById("locate")?.click());
        return wrap;
      },
    });
    new LocateControl().addTo(lMap);
    window.L.control.zoom({ position: "bottomright" }).addTo(lMap);
    setMapMode(currentMode);
    lMarkerLayer = window.L.layerGroup().addTo(lMap);
    lMap.on("click", (e) => {
      if (!pickLocationMode || !e.latlng) return;
      applyManualLocation(e.latlng.lat, e.latlng.lng);
    });


  }

  lMarkerLayer.clearLayers();
  lMarkers.clear();

  const bounds = [];
  for (const s of stations || []) {
    if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) continue;
    const st = stationStateInfo(s);
    const icon = window.L.divIcon({
      className: "",
      html: `<div class="ev-map-pin-3d ${st.pinClass}"><img src="./assets/station-icon-3d.jpg" alt="" /><span class="ev-map-pin-dot"></span></div>`,
      iconSize: [46, 54],
      iconAnchor: [23, 54],
      popupAnchor: [0, -50],
    });

    const marker = window.L.marker([s.latitude, s.longitude], { icon });
    marker.bindPopup(buildPopupNode(s, onSelectStation), {
      maxWidth: Math.min(360, lMap.getSize().x - 48),
      maxHeight: Math.max(120, lMap.getSize().y - 100),
      autoPan: true,
      autoPanPaddingTopLeft: [24, 24],
      autoPanPaddingBottomRight: [24, 64],
      keepInView: true,
      className: "cardloangmau-popup",
    });
    marker.on("popupopen", () => {
      const popup = marker.getPopup();
      const cover = popup.getElement()?.querySelector("img");
      if (cover && !cover.complete) cover.addEventListener("load", () => {
        if (marker.isPopupOpen()) popup.update();
      }, { once: true });
      requestAnimationFrame(() => {
        if (marker.isPopupOpen()) popup.update();
      });
    });
    marker.addTo(lMarkerLayer);
    lMarkers.set(s.stationId, marker);
    bounds.push([s.latitude, s.longitude]);
  }

  clearTimeout(mapResizeTimer);
  mapResizeTimer = setTimeout(() => {
    lMap?.invalidateSize({ pan: false });
    if (deviceLocation && shouldFocusDeviceLocation) {
      showDeviceLocation(true);
    } else {
      if (deviceLocation) showDeviceLocation(false);
      if (deviceLocation?.search) bounds.push([deviceLocation.latitude,deviceLocation.longitude]);
      if (bounds.length === 1) {
        lMap?.setView(bounds[0], 15);
      } else if (bounds.length > 1) {
        lMap?.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
      } else if (center && Number.isFinite(center[0]) && Number.isFinite(center[1])) {
        lMap?.setView(center, 13);
      }
    }
  }, 120);
}

export function formatDistance(km) {
  if (km === 0) return "Cùng điểm tìm kiếm";
  if (km < 1) return Math.round(km * 1000) + " m";
  return km.toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + " km";
}

export function directionsUrl(station) {
  const params = new URLSearchParams({
    api: "1", destination: [station.latitude, station.longitude].join(","), travelmode: "driving",
  });
  if (station.origin) params.set("origin", station.origin.join(","));
  return "https://www.google.com/maps/dir/?" + params;
}

export async function renderStationsMap(stations, { onSelectStation, center } = {}) {
  const container = document.getElementById("stations-map");
  if (!container) return;
  lastRenderArgs = { container, stations, onSelectStation, center };
  wireModeButtons();

  const cfg = await getMapsConfig();
  if (cfg.googleMapsApiKey && !googleAuthFailed) {
    try {
      const maps = await loadGoogleMapsSdk(cfg.googleMapsApiKey);
      if (!googleAuthFailed) {
        renderWithGoogle(maps, container, stations, onSelectStation, center);
        return;
      }
    } catch {
      // Fall back to Google Satellite Hybrid tiles if SDK fails
    }
  }
  renderWithLeafletGoogleTiles(container, stations, onSelectStation, center);
}

export function focusStationOnMap(stationId) {
  document
    .getElementById("stations-map-wrap")
    ?.scrollIntoView({ behavior: "smooth", block: "center" });

  if (mapEngine === "google" && gMap) {
    const entry = gMarkers.get(stationId);
    if (!entry) return;
    gMap.panTo(entry.marker.getPosition());
    gMap.setZoom(16);
    gInfoWindow.setContent(buildPopupNode(entry.station, entry.onSelectStation));
    gInfoWindow.open({ anchor: entry.marker, map: gMap });
    return;
  }

  if (mapEngine === "leaflet" && lMap) {
    const marker = lMarkers.get(stationId);
    if (!marker) return;
    lMap.closePopup();
    lMap.once("moveend", () => marker.openPopup());
    lMap.flyTo(marker.getLatLng(), 16, { duration: 0.7 });
  }
}

function zoomForAccuracy(accuracy, manual) {
  if (manual || !Number.isFinite(accuracy) || accuracy <= 100) return 16;
  if (accuracy <= 500) return 15;
  if (accuracy <= 2000) return 13;
  if (accuracy <= 10000) return 11;
  return 10;
}

function formatAccuracyText(accuracy) {
  if (!Number.isFinite(accuracy) || accuracy < 0) return "";
  if (accuracy >= 1000) {
    const km = accuracy / 1000;
    return `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
  }
  return `${Math.round(accuracy)} m`;
}

function clearDeviceLocationLayers() {
  if (gUserMarker) { gUserMarker.setMap(null); gUserMarker = null; }
  if (gAccuracyCircle) { gAccuracyCircle.setMap(null); gAccuracyCircle = null; }
  if (lMap && lUserMarker) { lMap.removeLayer(lUserMarker); lUserMarker = null; }
  if (lMap && lAccuracyCircle) { lMap.removeLayer(lAccuracyCircle); lAccuracyCircle = null; }
}

function setPickLocationMode(enabled) {
  pickLocationMode = Boolean(enabled);
  const mapEl = document.getElementById("stations-map");
  if (mapEl) mapEl.classList.toggle("is-picking-location", pickLocationMode);
  document.querySelectorAll(".map-pick-btn").forEach((btn) => {
    btn.classList.toggle("is-active", pickLocationMode);
    btn.setAttribute("aria-pressed", String(pickLocationMode));
  });
  window.dispatchEvent(new CustomEvent("map-pick-mode", { detail: { active: pickLocationMode } }));
}

function applyManualLocation(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return;
  deviceLocation = { latitude, longitude, accuracy: 0, manual: true };
  shouldFocusDeviceLocation = false;
  setPickLocationMode(false);
  showDeviceLocation(false);
  window.dispatchEvent(new CustomEvent("manual-location", { detail: { latitude, longitude } }));
}

function showDeviceLocation(recenter = true) {
  if (!deviceLocation) return;
  const { latitude, longitude, accuracy, manual } = deviceLocation;
  const label = deviceLocation.search ? "Điểm tìm kiếm · Kéo để chỉnh vị trí" : manual
    ? "Vị trí bạn đã chọn · Kéo chấm xanh để điều chỉnh"
    : `Vị trí thiết bị · Sai số khoảng ${formatAccuracyText(accuracy)} · Kéo để chỉnh chính xác`;
  const targetZoom = zoomForAccuracy(accuracy, manual);
  const showCircle = !manual && Number.isFinite(accuracy) && accuracy > 30;

  if (mapEngine === "google" && gMap) {
    if (gUserMarker) gUserMarker.setMap(null);
    if (gAccuracyCircle) { gAccuracyCircle.setMap(null); gAccuracyCircle = null; }
    if (showCircle) {
      gAccuracyCircle = new window.google.maps.Circle({
        map: gMap,
        center: { lat: latitude, lng: longitude },
        radius: Math.min(accuracy, 50000),
        fillColor: "#2563eb",
        fillOpacity: 0.12,
        strokeColor: "#2563eb",
        strokeOpacity: 0.45,
        strokeWeight: 1.5,
        clickable: false,
      });
    }
    gUserMarker = new window.google.maps.Marker({
      position: { lat: latitude, lng: longitude },
      map: gMap,
      title: label,
      draggable: true,
      icon: {
        path: window.google.maps.SymbolPath.CIRCLE,
        scale: 8,
        fillColor: "#2563eb",
        fillOpacity: 1,
        strokeColor: "#ffffff",
        strokeWeight: 3,
      },
      zIndex: 900,
    });
    gUserMarker.addListener("dragend", (e) => {
      if (e.latLng) applyManualLocation(e.latLng.lat(), e.latLng.lng());
    });
    if (recenter) {
      gMap.setCenter({ lat: latitude, lng: longitude });
      gMap.setZoom(targetZoom);
      shouldFocusDeviceLocation = false;
    }
    return;
  }
  if (!lMap || !window.L) return;
  if (lUserMarker) lMap.removeLayer(lUserMarker);
  if (lAccuracyCircle) { lMap.removeLayer(lAccuracyCircle); lAccuracyCircle = null; }
  if (showCircle) {
    lAccuracyCircle = window.L.circle([latitude, longitude], {
      radius: Math.min(accuracy, 50000),
      color: "#2563eb",
      weight: 1.5,
      opacity: 0.5,
      fillColor: "#2563eb",
      fillOpacity: 0.12,
      interactive: false,
    }).addTo(lMap);
  }
  lUserMarker = window.L.marker([latitude, longitude], {
    icon: window.L.divIcon({
      className: "",
      html: '<div class="user-loc-dot"></div>',
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    }),
    draggable: true,
    zIndexOffset: 900,
  })
    .bindTooltip(label)
    .addTo(lMap);
  lUserMarker.on("dragend", () => {
    const pos = lUserMarker.getLatLng();
    applyManualLocation(pos.lat, pos.lng);
  });
  if (recenter) {
    lMap.setView([latitude, longitude], targetZoom, { animate: false });
    shouldFocusDeviceLocation = false;
  }
}

window.addEventListener("device-location", ({ detail }) => {
  const { latitude, longitude, accuracy, manual = false } = detail || {};
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || !Number.isFinite(accuracy)) return;
  deviceLocation = { latitude, longitude, accuracy, manual };
  shouldFocusDeviceLocation = true;
  clearTimeout(mapResizeTimer);
  showDeviceLocation(true);
});

window.addEventListener("search-location-changed", ({ detail }) => {
  shouldFocusDeviceLocation = false;
  if (detail?.mode === "search") {
    const {latitude,longitude}=detail;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    deviceLocation={latitude,longitude,accuracy:0,manual:true,search:true};
    clearTimeout(mapResizeTimer);
    showDeviceLocation(false);
  } else if (detail?.mode === "all") {
    deviceLocation = null;
    clearDeviceLocationLayers();
  }
});

let routeLayer;
let routeVersion = 0;
let routeRequest;
export function clearDrivingRoute(){
  ++routeVersion;
  routeRequest?.abort();
  routeRequest=null;
  document.getElementById("driving-summary")?.remove();
  const layer=routeLayer;
  routeLayer=null;
  if(layer?.setMap)layer.setMap(null);
  else layer?.remove();
}
export async function showNearestRoute(station) {
  clearDrivingRoute();
  if (!station?.origin) return;
  const version=routeVersion;
  const resume=document.getElementById("resume-route");
  resume.hidden=true;
  const controller=new AbortController();
  routeRequest=controller;
  const summary = document.createElement("div");
  summary.id = "driving-summary";
  const text = document.createElement("span");
  text.setAttribute("role","status");
  text.textContent = "Đang tải tuyến đường…";
  const exit = document.createElement("button");
  exit.type = "button";
  exit.className = "button secondary";
  exit.textContent = "Thoát chỉ đường";
  exit.addEventListener("click", () => {
    clearDrivingRoute();
    resume.hidden=false;
    if(mapEngine==="leaflet")lMap?.stop();

    if (lastRenderArgs) {
      const stations = lastRenderArgs.stations;
      if (mapEngine === "leaflet" && stations.length) lMap.fitBounds(window.L.latLngBounds(stations.map(s=>[s.latitude,s.longitude])),{padding:[40,40],maxZoom:16});
      if (mapEngine === "google" && stations.length) {
        const bounds = new google.maps.LatLngBounds();
        stations.forEach(s=>bounds.extend({lat:s.latitude,lng:s.longitude}));
        gMap.fitBounds(bounds,40);
      }
    }
  });
  summary.append(text,exit);
  document.getElementById("stations-map").parentElement.append(summary);
  const timeout=setTimeout(()=>controller.abort(),16000);
  try {
    const q = new URLSearchParams({lng:station.origin[1],lat:station.origin[0],toLng:station.longitude,toLat:station.latitude});
    const r = await fetch("/api/v1/driving-route?" + q,{signal:controller.signal});
    if (!r.ok) throw new Error();
    const route = await r.json();
    if(version !== routeVersion) return;
    const points = route.geometry.coordinates.map(([lng,lat])=>({lat,lng}));
    text.textContent = "Đến " + station.name + " · " + formatDistance(route.distance/1000) + " · khoảng " + Math.max(1,Math.round(route.duration/60)) + " phút";
    if(mapEngine === "google") {
      routeLayer = new google.maps.Polyline({path:points,map:gMap,strokeColor:"#007eff",strokeWeight:6,strokeOpacity:.95});
      const bounds = new google.maps.LatLngBounds();
      points.forEach(p=>bounds.extend(p));gMap.fitBounds(bounds,60);
    } else if(lMap && window.L) {
      routeLayer = window.L.polyline(points.map(p=>[p.lat,p.lng]),{color:"#0084ff",weight:6,opacity:.95}).addTo(lMap);
      clearTimeout(mapResizeTimer);
      lMap.invalidateSize({pan:false});
      lMap.fitBounds(routeLayer.getBounds(),{padding:[45,65],maxZoom:17});
    }
  } catch {
    if(version !== routeVersion)return;
    text.textContent="Chưa tải được tuyến đường.";
    const retry=document.createElement("button");
    retry.type="button";
    retry.className="button secondary small";
    retry.textContent="Thử lại";
    retry.onclick=()=>showNearestRoute(station);
    summary.insertBefore(retry,exit);
  } finally {
    clearTimeout(timeout);
    if(routeRequest===controller)routeRequest=null;
  }
}

const PORT_STATUS_META = {
  AVAILABLE: { label: "Trống", tone: "is-ok" },
  BUSY: { label: "Đang sạc", tone: "is-busy" },
  MAINTENANCE: { label: "Bảo trì", tone: "is-warn" },
  OUT_OF_SERVICE: { label: "Ngừng", tone: "is-off" },
  OFFLINE: { label: "Mất tín hiệu", tone: "is-muted" },
  FIRE: { label: "Sự cố cháy", tone: "is-fault" },
  SHORT_CIRCUIT: { label: "Ngắn mạch", tone: "is-fault" },
};

function formatKw(ratedPowerW) {
  const w = Number(ratedPowerW);
  if (!Number.isFinite(w) || w <= 0) return "";
  const kw = w / 1000;
  return `${kw % 1 === 0 ? kw : kw.toFixed(1)} kW`;
}

export function mountStatusMap(
  hostEl,
  stations = [],
  { title = "Bản đồ trạng thái trạm & trụ sạc", height = 600, onSelectStation = null, actionLabel = "Cấu hình trạm" } = {},
) {
  const wrap = document.createElement("section");
  wrap.className = "map-section admin-status-map";
  wrap.setAttribute("aria-label", title);

  const toolbar = document.createElement("div");
  toolbar.className = "map-toolbar";
  const titleWrap = document.createElement("div");
  titleWrap.className = "map-toolbar-title";
  titleWrap.innerHTML = SVG_ICONS.pin;
  const titleText = document.createElement("span");
  titleText.textContent = title;
  titleWrap.append(titleText);

  const modeActions = document.createElement("div");
  modeActions.className = "actions";
  modeActions.style.gap = "6px";
  modeActions.setAttribute("role", "group");
  modeActions.setAttribute("aria-label", "Chế độ bản đồ");

  const hybridBtn = document.createElement("button");
  hybridBtn.type = "button";
  hybridBtn.className = "button primary small";
  hybridBtn.textContent = "Vệ tinh";

  const roadBtn = document.createElement("button");
  roadBtn.type = "button";
  roadBtn.className = "button secondary small";
  roadBtn.textContent = "Đường phố";

  const fsBtn = document.createElement("button");
  fsBtn.type = "button";
  fsBtn.className = "button secondary small";
  fsBtn.textContent = "⛶ Phóng to";
  fsBtn.title = "Phóng to bản đồ toàn màn hình";
  fsBtn.setAttribute("aria-pressed", "false");

  modeActions.append(hybridBtn, roadBtn, fsBtn);
  toolbar.append(titleWrap, modeActions);

  const stage = document.createElement("div");
  stage.className = "admin-status-map-stage";

  const canvas = document.createElement("div");
  canvas.className = "admin-status-map-canvas";
  canvas.style.height = `${height}px`;

  // Floating left drawer shown in fullscreen mode
  const drawer = document.createElement("aside");
  drawer.className = "asm-fs-drawer";
  drawer.setAttribute("aria-label", "Danh sách trạm, trụ và cổng sạc");

  const drawerHead = document.createElement("div");
  drawerHead.className = "asm-fs-head";
  const drawerTitleWrap = document.createElement("div");
  drawerTitleWrap.className = "asm-fs-title";
  const drawerTitle = document.createElement("strong");
  drawerTitle.textContent = "Trạm, trụ & cổng sạc";
  const drawerCount = document.createElement("span");
  drawerCount.className = "asm-fs-badge";
  drawerCount.textContent = "0";
  drawerTitleWrap.append(drawerTitle, drawerCount);

  const collapseBtn = document.createElement("button");
  collapseBtn.type = "button";
  collapseBtn.className = "asm-fs-close";
  collapseBtn.setAttribute("aria-label", "Thu gọn danh sách");
  collapseBtn.title = "Thu gọn danh sách";
  collapseBtn.textContent = "✕";
  drawerHead.append(drawerTitleWrap, collapseBtn);

  const drawerSearch = document.createElement("input");
  drawerSearch.type = "search";
  drawerSearch.className = "asm-fs-search";
  drawerSearch.placeholder = "Tìm trạm, địa chỉ, trụ, cổng…";
  drawerSearch.setAttribute("aria-label", "Tìm trạm, trụ hoặc cổng sạc");

  const drawerFilters = document.createElement("div");
  drawerFilters.className = "asm-fs-filters";
  drawerFilters.setAttribute("role", "group");
  drawerFilters.setAttribute("aria-label", "Lọc trạng thái trạm");

  const drawerList = document.createElement("div");
  drawerList.className = "asm-fs-list";

  drawer.append(drawerHead, drawerSearch, drawerFilters, drawerList);

  const reopenBtn = document.createElement("button");
  reopenBtn.type = "button";
  reopenBtn.className = "asm-fs-reopen";
  reopenBtn.hidden = true;
  reopenBtn.innerHTML = `${SVG_ICONS.pin}<span>Danh sách trạm &amp; trụ</span>`;

  stage.append(canvas, drawer, reopenBtn);

  const legend = document.createElement("div");
  legend.className = "map-legend";
  legend.setAttribute("role", "group");
  legend.setAttribute("aria-label", "Chú giải trạng thái trụ và trạm");
  legend.innerHTML = [
    '<span><i class="map-legend-dot ok"></i>Còn cổng trống</span>',
    '<span><i class="map-legend-dot warn"></i>Đang kín cổng</span>',
    '<span><i class="map-legend-dot off"></i>Bảo trì / tạm ngừng</span>',
    '<span><i class="map-legend-dot fault"></i>Sự cố cháy / ngắn mạch</span>',
    '<span class="map-zoom-guide" aria-label="Giữ Ctrl và lăn chuột để phóng to hoặc thu nhỏ bản đồ">Giữ <kbd>Ctrl</kbd> + lăn chuột để phóng to / thu nhỏ</span>',
  ].join("");

  wrap.append(toolbar, stage, legend);
  hostEl.replaceChildren(wrap);

  let mode = "hybrid";
  let tileLayer = null;
  let markersLayer = null;
  let map = null;
  let destroyed = false;
  let resizeTimer = null;
  let fitDone = false;
  let isFullscreen = false;
  let prevOverflow = "";
  let drawerCollapsed = false;
  let drawerQuery = "";
  let drawerFilter = "ALL";
  let expandedStationId = null;
  let currentStations = Array.isArray(stations) ? stations : [];
  const markers = new Map();

  const filterMeta = [
    ["ALL", "Tất cả"],
    ["AVAILABLE", "Hoạt động"],
    ["PAUSED", "Bảo trì"],
    ["FAULT", "Sự cố"],
  ];

  const popupOptions = () => {
    const size = map ? map.getSize() : { x: 900, y: height };
    const leftPad = isFullscreen && !drawerCollapsed && size.x > 640 ? 390 : 24;
    return {
      maxWidth: Math.min(350, Math.max(240, size.x - leftPad - 24)),
      maxHeight: Math.max(440, size.y - 56),
      autoPan: true,
      autoPanPaddingTopLeft: [leftPad, 24],
      autoPanPaddingBottomRight: [24, 36],
      keepInView: true,
      className: "cardloangmau-popup",
    };
  };

  const stationSelectHandler = onSelectStation
    ? (stationId) => {
        if (isFullscreen) setFullscreen(false);
        onSelectStation(stationId);
      }
    : null;

  const setDrawerCollapsed = (collapsed) => {
    drawerCollapsed = Boolean(collapsed);
    drawer.classList.toggle("is-collapsed", drawerCollapsed);
    reopenBtn.hidden = !isFullscreen || !drawerCollapsed;
  };

  collapseBtn.addEventListener("click", () => setDrawerCollapsed(true));
  reopenBtn.addEventListener("click", () => setDrawerCollapsed(false));

  const applyTiles = (nextMode) => {
    mode = nextMode === "roadmap" ? "roadmap" : "hybrid";
    hybridBtn.className = `button ${mode === "hybrid" ? "primary" : "secondary"} small`;
    roadBtn.className = `button ${mode === "roadmap" ? "primary" : "secondary"} small`;
    if (!map || !window.L) return;
    if (tileLayer) map.removeLayer(tileLayer);
    const lyrs = mode === "hybrid" ? "y" : "m";
    tileLayer = window.L.tileLayer(
      `https://mt{s}.google.com/vt/lyrs=${lyrs}&x={x}&y={y}&z={z}&hl=vi`,
      {
        subdomains: ["0", "1", "2", "3"],
        maxZoom: 20,
        attribution: "&copy; Google Maps",
      },
    ).addTo(map);
  };

  const setFullscreen = (next) => {
    const target = Boolean(next);
    if (target === isFullscreen) return;
    isFullscreen = target;
    if (isFullscreen) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      wrap.classList.add("is-fullscreen");
      setDrawerCollapsed(false);
      renderDrawer();
    } else {
      document.body.style.overflow = prevOverflow;
      wrap.classList.remove("is-fullscreen");
      reopenBtn.hidden = true;
    }
    fsBtn.textContent = isFullscreen ? "✕ Thu nhỏ" : "⛶ Phóng to";
    fsBtn.title = isFullscreen ? "Thu nhỏ bản đồ (Esc)" : "Phóng to bản đồ toàn màn hình";
    fsBtn.setAttribute("aria-pressed", String(isFullscreen));
    fsBtn.className = `button ${isFullscreen ? "primary" : "secondary"} small`;
    requestAnimationFrame(() => {
      if (destroyed || !map) return;
      map.invalidateSize({ animate: false, pan: false });
      for (const marker of markers.values()) {
        const popup = marker.getPopup();
        if (popup) Object.assign(popup.options, popupOptions());
        if (marker.isPopupOpen()) popup.update();
      }
    });
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape" && isFullscreen) setFullscreen(false);
  };
  document.addEventListener("keydown", onKeyDown);

  hybridBtn.addEventListener("click", () => applyTiles("hybrid"));
  roadBtn.addEventListener("click", () => applyTiles("roadmap"));
  fsBtn.addEventListener("click", () => setFullscreen(!isFullscreen));

  const stationEff = (s) => s?.faultKind || s?.effectiveStatus || s?.serviceStatus || "AVAILABLE";
  const matchesDrawerFilter = (s, key) => {
    const eff = stationEff(s);
    if (key === "AVAILABLE") return eff === "AVAILABLE";
    if (key === "PAUSED") return eff !== "AVAILABLE" && !isFaultStation(s);
    if (key === "FAULT") return isFaultStation(s);
    return true;
  };

  const focusStation = (stationId, { openPopup = true } = {}) => {
    if (destroyed || !map) return;
    const marker = markers.get(stationId);
    if (!marker) return;
    if (!isFullscreen) wrap.scrollIntoView({ behavior: "smooth", block: "center" });
    map.closePopup();
    if (openPopup) {
      map.once("moveend", () => {
        if (!destroyed && map) marker.openPopup();
      });
    }
    const targetLatLng = marker.getLatLng();
    const zoom = Math.max(map.getZoom(), 16);
    if (isFullscreen && !drawerCollapsed && map.getSize().x > 640) {
      const pt = map.project(targetLatLng, zoom);
      pt.x -= 185;
      map.flyTo(map.unproject(pt, zoom), zoom, { duration: 0.55 });
    } else {
      map.flyTo(targetLatLng, zoom, { duration: 0.55 });
    }
  };

  const renderDrawer = () => {
    const counts = {
      ALL: currentStations.length,
      AVAILABLE: currentStations.filter((s) => matchesDrawerFilter(s, "AVAILABLE")).length,
      PAUSED: currentStations.filter((s) => matchesDrawerFilter(s, "PAUSED")).length,
      FAULT: currentStations.filter((s) => matchesDrawerFilter(s, "FAULT")).length,
    };
    drawerCount.textContent = String(counts.ALL);

    drawerFilters.replaceChildren(
      ...filterMeta.map(([key, label]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `asm-fs-filter${drawerFilter === key ? " is-active" : ""}${key === "FAULT" && counts.FAULT > 0 ? " has-fault" : ""}`;
        b.textContent = `${label} (${counts[key]})`;
        b.addEventListener("click", () => {
          drawerFilter = key;
          renderDrawer();
        });
        return b;
      }),
    );

    const q = drawerQuery.trim().toLowerCase();
    const items = currentStations
      .filter((s) => {
        if (!matchesDrawerFilter(s, drawerFilter)) return false;
        if (!q) return true;
        const pillarHay = (s.pillars || [])
          .map((p) => {
            const portHay = (p.ports || [])
              .map((pt) => `${pt.label || ""} ${pt.code || ""} ${pt.connectorType || ""}`)
              .join(" ");
            return `${p.label || ""} ${p.code || ""} ${p.faultLabel || ""} ${portHay}`;
          })
          .join(" ");
        return `${s.name || ""} ${s.address || ""} ${s.faultLabel || ""} ${pillarHay}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
        const rank = (s) => (isFaultStation(s) ? 0 : stationEff(s) !== "AVAILABLE" ? 1 : 2);
        return rank(a) - rank(b) || (a.name || "").localeCompare(b.name || "");
      });

    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "asm-fs-empty";
      empty.textContent = "Không có trạm, trụ hoặc cổng khớp bộ lọc.";
      drawerList.replaceChildren(empty);
      return;
    }

    drawerList.replaceChildren(
      ...items.map((s) => {
        const st = stationStateInfo(s, true);
        const expanded = expandedStationId === s.stationId;
        const card = document.createElement("article");
        card.className = `state-card asm-fs-station ${st.cardTone}${expanded ? " is-expanded" : ""}`;

        const headBtn = document.createElement("button");
        headBtn.type = "button";
        headBtn.className = "asm-fs-station-btn";
        headBtn.setAttribute("aria-expanded", String(expanded));

        const topRow = document.createElement("div");
        topRow.className = "asm-fs-station-top";
        const nameEl = document.createElement("strong");
        nameEl.textContent = s.name || "Trạm sạc";
        const pill = document.createElement("span");
        pill.className = `status-pill ${st.pillTone}`;
        pill.textContent = st.label;
        topRow.append(nameEl, pill);

        const subEl = document.createElement("div");
        subEl.className = "asm-fs-station-sub";
        const avail = st.pinClass === "pin-off" || st.pinClass === "pin-fault" ? 0 : (s.availablePorts ?? 0);
        const total = s.totalPorts ?? 0;
        const pTotal = s.pillarsSummary?.total ?? (s.pillars || []).length;
        subEl.textContent = `${pTotal} trụ · ${avail}/${total} cổng trống`;

        const addrEl = document.createElement("div");
        addrEl.className = "asm-fs-station-addr";
        addrEl.textContent = s.address || "";

        headBtn.append(topRow, addrEl, subEl);
        headBtn.addEventListener("click", () => {
          expandedStationId = expanded ? null : s.stationId;
          renderDrawer();
          focusStation(s.stationId, { openPopup: true });
        });

        card.append(headBtn);

        if (expanded) {
          const detailBox = document.createElement("div");
          detailBox.className = "asm-fs-detail";

          if (s.faultReason) {
            const banner = document.createElement("div");
            banner.className = "map-popup-fault-banner";
            banner.style.marginBottom = "8px";
            const strong = document.createElement("strong");
            strong.textContent = s.faultLabel || "Cảnh báo sự cố";
            const span = document.createElement("span");
            span.textContent = s.faultReason;
            banner.append(strong, span);
            detailBox.append(banner);
          }

          const pillars = Array.isArray(s.pillars) ? s.pillars : [];
          if (!pillars.length) {
            const noPl = document.createElement("p");
            noPl.className = "asm-fs-empty";
            noPl.textContent = "Chưa có dữ liệu trụ sạc.";
            detailBox.append(noPl);
          } else {
            for (const pl of pillars) {
              const pm = PILLAR_STATUS_META[pl.status] || { label: pl.status || "Sẵn sàng", tone: "is-ok" };
              const plBox = document.createElement("div");
              plBox.className = `asm-fs-pillar ${pm.tone}`;

              const plHead = document.createElement("div");
              plHead.className = "asm-fs-pillar-head";
              const plName = document.createElement("strong");
              plName.textContent = pl.label || pl.code || "Trụ sạc";
              const plState = document.createElement("span");
              plState.className = `asm-port-pill ${pm.tone}`;
              plState.textContent = pl.faultLabel || pm.label;
              plHead.append(plName, plState);
              plBox.append(plHead);

              const ports = Array.isArray(pl.ports) ? pl.ports : [];
              if (ports.length) {
                const portList = document.createElement("div");
                portList.className = "asm-fs-ports";
                for (const pt of ports) {
                  const ptm = PORT_STATUS_META[pt.status] || { label: pt.status || "Trống", tone: "is-ok" };
                  const row = document.createElement("div");
                  row.className = "asm-fs-port-row";
                  const left = document.createElement("div");
                  left.className = "asm-fs-port-info";
                  const pLabel = document.createElement("span");
                  pLabel.className = "asm-fs-port-name";
                  pLabel.textContent = pt.label || pt.code || "Cổng sạc";
                  const pMeta = document.createElement("small");
                  pMeta.textContent = [pt.connectorType, formatKw(pt.ratedPowerW)].filter(Boolean).join(" · ");
                  left.append(pLabel, pMeta);
                  const badge = document.createElement("span");
                  badge.className = `asm-port-pill ${ptm.tone}`;
                  badge.textContent = ptm.label;
                  row.append(left, badge);
                  portList.append(row);
                }
                plBox.append(portList);
              } else {
                const summaryRow = document.createElement("div");
                summaryRow.className = "asm-fs-port-summary";
                summaryRow.textContent = `${pl.availablePorts ?? 0}/${pl.portCount ?? 0} cổng trống`;
                plBox.append(summaryRow);
              }
              detailBox.append(plBox);
            }
          }

          if (stationSelectHandler && actionLabel !== null) {
            const actBtn = document.createElement("button");
            actBtn.type = "button";
            actBtn.className = "button primary small asm-fs-action";
            actBtn.textContent = `${actionLabel} →`;
            actBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              stationSelectHandler(s.stationId);
            });
            detailBox.append(actBtn);
          }

          card.append(detailBox);
        }

        return card;
      }),
    );
  };

  drawerSearch.addEventListener("input", () => {
    drawerQuery = drawerSearch.value;
    renderDrawer();
  });

  if (typeof window.L !== "undefined") {
    map = window.L.map(canvas, {
      center: [13.7559, 109.2155],
      zoom: 6,
      scrollWheelZoom: true,
      zoomControl: false,
    });
    installWheelHint(map);
    window.L.control.zoom({ position: "bottomright" }).addTo(map);
    applyTiles(mode);
    markersLayer = window.L.layerGroup().addTo(map);
  }

  function renderMarkers(nextStations = [], { refit = false } = {}) {
    currentStations = Array.isArray(nextStations) ? nextStations : [];
    renderDrawer();
    if (destroyed || !map || !markersLayer || !window.L) return;
    markersLayer.clearLayers();
    markers.clear();
    const bounds = [];
    for (const s of currentStations) {
      if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) continue;
      const st = stationStateInfo(s, true);
      const icon = window.L.divIcon({
        className: "",
        html: `<div class="ev-map-pin-3d ${st.pinClass}" title="${String(s.name || "").replace(/"/g, "&quot;")}"><img src="./assets/station-icon-3d.jpg" alt="" /><span class="ev-map-pin-dot"></span></div>`,
        iconSize: [46, 54],
        iconAnchor: [23, 54],
        popupAnchor: [0, -50],
      });
      const marker = window.L.marker([s.latitude, s.longitude], { icon });
      marker.bindPopup(
        buildPopupNode(s, stationSelectHandler, { actionLabel, showFaults: true }),
        popupOptions(),
      );
      marker.on("popupopen", () => {
        const popup = marker.getPopup();
        Object.assign(popup.options, popupOptions());
        const cover = popup.getElement()?.querySelector("img");
        if (cover && !cover.complete) {
          cover.addEventListener("load", () => {
            if (marker.isPopupOpen()) popup.update();
          }, { once: true });
        }
        requestAnimationFrame(() => {
          if (marker.isPopupOpen()) popup.update();
        });
      });
      marker.addTo(markersLayer);
      markers.set(s.stationId, marker);
      bounds.push([s.latitude, s.longitude]);
    }
    if (refit || !fitDone) {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (destroyed || !map) return;
        map.invalidateSize({ pan: false });
        if (deviceLocation?.search) bounds.push([deviceLocation.latitude,deviceLocation.longitude]);
      if (bounds.length === 1) {
          map.setView(bounds[0], 15);
          fitDone = true;
        } else if (bounds.length > 1) {
          map.fitBounds(bounds, { padding: [38, 38], maxZoom: 14 });
          fitDone = true;
        }
      }, 120);
    }
  }

  renderMarkers(stations, { refit: true });

  return {
    update(nextStations = [], opts = {}) {
      renderMarkers(nextStations, { refit: Boolean(opts.refit) });
    },
    focus(stationId) {
      expandedStationId = stationId;
      renderDrawer();
      focusStation(stationId, { openPopup: true });
    },
    invalidate() {
      map?.invalidateSize({ pan: false });
    },
    destroy() {
      destroyed = true;
      clearTimeout(resizeTimer);
      document.removeEventListener("keydown", onKeyDown);
      if (isFullscreen) {
        isFullscreen = false;
        document.body.style.overflow = prevOverflow;
      }
      if (map) {
        map.remove();
        map = null;
      }
      markers.clear();
    },
  };
}
