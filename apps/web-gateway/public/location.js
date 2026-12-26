// Request a fresh, highest-accuracy device position. Never substitute a saved or IP position.
export const HIGH_ACCURACY_TARGET_METERS = 50;
export const LOW_ACCURACY_WARNING_METERS = 500;
export const VERY_LOW_ACCURACY_WARNING_METERS = 2000;
export const MAX_POSITION_AGE_MS = 60_000;

export function classifyLocationAccuracy(accuracy) {
  if (!Number.isFinite(accuracy) || accuracy < 0) return { level: "unknown", meters: null };
  if (accuracy <= HIGH_ACCURACY_TARGET_METERS) return { level: "high", meters: Math.round(accuracy) };
  if (accuracy <= LOW_ACCURACY_WARNING_METERS) return { level: "medium", meters: Math.round(accuracy) };
  if (accuracy <= VERY_LOW_ACCURACY_WARNING_METERS) return { level: "low", meters: Math.round(accuracy) };
  return { level: "very_low", meters: Math.round(accuracy) };
}

export function formatAccuracy(accuracy) {
  if (!Number.isFinite(accuracy) || accuracy < 0) return "không rõ";
  if (accuracy >= 1000) {
    const km = accuracy / 1000;
    return `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
  }
  return `${Math.round(accuracy)} m`;
}

export function isValidDevicePosition(position, { now = Date.now(), maxAgeMs = MAX_POSITION_AGE_MS } = {}) {
  const { latitude, longitude, accuracy } = position?.coords || {};
  if (
    ![latitude, longitude, accuracy].every(Number.isFinite) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180 ||
    accuracy <= 0
  ) {
    return false;
  }
  // Reject "Null Island" (0, 0) which some broken OS/browser providers emit on failure.
  if (latitude === 0 && longitude === 0) return false;
  return Number.isFinite(position.timestamp) && position.timestamp > 0 &&
    position.timestamp <= now && now - position.timestamp <= maxAgeMs;
}

function validateOrThrow(position, options) {
  if (!isValidDevicePosition(position, options)) {
    throw Object.assign(new Error("Tọa độ thiết bị không hợp lệ hoặc đã cũ."), { code: 2 });
  }
  return position;
}

function watchBestPosition(geo, { enableHighAccuracy, timeoutMs, refineMs, desiredAccuracyMeters, maxAgeMs, now }) {
  return new Promise((resolve, reject) => {
    let watchId;
    let finished = false;
    let best = null;
    let refineTimer = null;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (refineTimer) clearTimeout(refineTimer);
      if (watchId !== undefined) geo.clearWatch(watchId);
    };

    const finish = (callback, value) => {
      if (finished) return;
      finished = true;
      cleanup();
      callback(value);
    };

    const timeoutTimer = setTimeout(() => {
      if (best) finish(resolve, best);
      else finish(reject, { code: 3 });
    }, timeoutMs);

    watchId = geo.watchPosition(
      (pos) => {
        if (!isValidDevicePosition(pos, { now: now(), maxAgeMs })) return;
        if (!best || pos.coords.accuracy < best.coords.accuracy) {
          best = pos;
        }
        // Stop immediately once we reach GPS/high-accuracy precision.
        if (best.coords.accuracy <= desiredAccuracyMeters) {
          finish(resolve, best);
          return;
        }
        // Otherwise give the OS/browser a short window to refine a coarse cell/IP fix.
        if (!refineTimer) {
          refineTimer = setTimeout(() => {
            if (best) finish(resolve, best);
          }, refineMs);
        }
      },
      (err) => {
        if (best) {
          finish(resolve, best);
        } else {
          finish(reject, err);
        }
      },
      { enableHighAccuracy, maximumAge: 0, timeout: timeoutMs },
    );

    if (finished) cleanup();
  });
}

async function isPermissionGranted(permissions) {
  if (!permissions?.query) return false;
  try {
    return (await permissions.query({ name: "geolocation" })).state === "granted";
  } catch {
    return false;
  }
}

export async function requestDevicePosition(
  geo = navigator.geolocation,
  permissions = navigator.permissions,
  options = {},
) {
  const {
    timeoutMs = 12_000,
    refineMs = 4_000,
    desiredAccuracyMeters = HIGH_ACCURACY_TARGET_METERS,
    maxAgeMs = MAX_POSITION_AGE_MS,
    now = () => Date.now(),
  } = options;

  const singleRequest = (enableHighAccuracy) =>
    new Promise((resolve, reject) => {
      geo.getCurrentPosition(resolve, reject, {
        enableHighAccuracy,
        timeout: timeoutMs,
        maximumAge: 0,
      });
    });

  let position;
  try {
    if (typeof geo.watchPosition === "function" && typeof geo.clearWatch === "function") {
      position = await watchBestPosition(geo, {
        enableHighAccuracy: true,
        timeoutMs,
        refineMs,
        desiredAccuracyMeters,
        maxAgeMs,
        now,
      });
    } else {
      position = await singleRequest(true);
    }
  } catch (error) {
    if (error?.code === 1) {
      if (!(await isPermissionGranted(permissions))) throw error;
    } else if (![2, 3].includes(error?.code)) {
      throw error;
    }

    try {
      position = await singleRequest(false);
    } catch (fallbackError) {
      const granted = await isPermissionGranted(permissions);
      if (!granted || typeof geo.watchPosition !== "function" || typeof geo.clearWatch !== "function") {
        throw fallbackError;
      }
      position = await watchBestPosition(geo, {
        enableHighAccuracy: false,
        timeoutMs,
        refineMs: Math.min(refineMs, 2500),
        desiredAccuracyMeters,
        maxAgeMs,
        now,
      });
    }
  }

  return validateOrThrow(position, { now: now(), maxAgeMs });
}

export function needsLocationReview({ accuracy, latitude, longitude }, countryCode) {
  // The search catalogue covers Vietnam. A bounding box alone cannot verify the country.
  return accuracy > HIGH_ACCURACY_TARGET_METERS || countryCode?.toUpperCase() !== "VN" ||
    latitude < 8 || latitude > 24 || longitude < 102 || longitude > 110;
}

export async function reviewPosition(position, isCurrent) {
  const { latitude, longitude, accuracy } = position.coords;
  let address;
  try {
    const response = await fetch(`/reverse-geocode?lat=${latitude}&lng=${longitude}`);
    if (response.ok) address = await response.json();
  } catch { /* Coordinates can still be verified manually. */ }
  if (!isCurrent()) return null;
  const coordinates = latitude.toFixed(5) + ", " + longitude.toFixed(5);
  if (!address?.label || needsLocationReview(position.coords, address.countryCode)) {
    const place = address?.label ? address.label + "\n" : "";
    if (!window.confirm("Thiết bị ước tính vị trí của bạn ở\n" + place + coordinates +
      "\nSai số ước tính ±" + formatAccuracy(accuracy) +
      "\n\nDùng vị trí này? Nếu sai, chọn Hủy rồi nhập địa chỉ hoặc đặt ghim trên bản đồ.")) return null;
  }
  return address?.label || coordinates;
}
