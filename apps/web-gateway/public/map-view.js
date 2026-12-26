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

function pinTone(station) {
  if (station.serviceStatus && station.serviceStatus !== "AVAILABLE") return "pin-off";
  if (station.availablePorts === 0 && station.totalPorts > 0) return "pin-warn";
  return "pin-ok";
}

function pinHexColor(station) {
  const tone = pinTone(station);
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

function stationStateInfo(station) {
  if (station.serviceStatus && station.serviceStatus !== "AVAILABLE") {
    return {
      cardTone: "tone-off",
      pinClass: "pin-off",
      pillTone: "is-off",
      label: station.serviceStatus === "MAINTENANCE" ? "Đang bảo trì" : "Ngừng phục vụ",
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
    label: "Sẵn sàng phục vụ",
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

function buildPopupNode(s, onSelectStation) {
  const st = stationStateInfo(s);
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

  const infoGrid = document.createElement("div");
  infoGrid.className = "map-popup-info-grid";

  const priceBox = document.createElement("div");
  priceBox.className = "map-popup-info-box is-price";
  priceBox.innerHTML = `<div class="map-popup-info-label">${SVG_ICONS.bolt}<span>Đơn giá sạc</span></div><strong>${moneyVnd(s.currentPriceVndPerKwh)}<small>/ kWh</small></strong>`;

  const avail = Number(s.availablePorts ?? 0);
  const total = Number(s.totalPorts ?? 0);
  const ratio = total > 0 ? Math.round((avail / total) * 100) : 100;
  const portBox = document.createElement("div");
  portBox.className = "map-popup-info-box";
  const portsText = total > 0 ? `${avail} / ${total} <small>cổng</small>` : "Sẵn sàng";
  portBox.innerHTML = `<div class="map-popup-info-label">${SVG_ICONS.plug}<span>Cổng khả dụng</span></div><strong>${portsText}</strong><div class="map-popup-port-bar"><div class="map-popup-port-fill" style="width:${ratio}%"></div></div>`;

  infoGrid.append(priceBox, portBox);

  const meta = document.createElement("div");
  meta.className = "map-popup-meta";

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

  const actions = document.createElement("div");
  actions.className = "map-popup-actions";

  const bookBtn = document.createElement("button");
  bookBtn.type = "button";
  bookBtn.className = "map-popup-btn primary";
  bookBtn.innerHTML = `<span>Chọn cổng</span>${SVG_ICONS.arrow}`;
  bookBtn.addEventListener("click", () => {
    if (onSelectStation) onSelectStation(s.stationId);
  });

  const dirLink = document.createElement("a");
  dirLink.className = "map-popup-btn secondary";
  dirLink.href = directionsUrl(s);
  dirLink.target = "_blank";
  dirLink.rel = "noopener noreferrer";
  dirLink.innerHTML = `${SVG_ICONS.nav}<span>Chỉ đường</span>`;

  actions.append(bookBtn, dirLink);
  body.append(head, addr, infoGrid, meta, actions);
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
    if (count === 1) {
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
  const label = manual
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
  if (detail?.mode === "all") {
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
