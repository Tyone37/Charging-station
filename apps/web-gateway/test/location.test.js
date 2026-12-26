import test from "node:test";
import assert from "node:assert/strict";
import {
  requestDevicePosition,
  classifyLocationAccuracy,
  formatAccuracy,
  isValidDevicePosition,
} from "../public/location.js";

test("requestDevicePosition resolves immediately on high-accuracy watch fix and clears watcher", async () => {
  let clearedId = null;
  const geo = {
    watchPosition(onSuccess) {
      queueMicrotask(() =>
        onSuccess({
          coords: { latitude: 13.7559, longitude: 109.2155, accuracy: 18 },
          timestamp: Date.now(),
        }),
      );
      return 42;
    },
    clearWatch(id) {
      clearedId = id;
    },
    getCurrentPosition() {
      throw new Error("should not call getCurrentPosition when watchPosition succeeds");
    },
  };

  const pos = await requestDevicePosition(geo, undefined, { refineMs: 200, timeoutMs: 500 });
  assert.equal(pos.coords.latitude, 13.7559);
  assert.equal(pos.coords.accuracy, 18);
  assert.equal(clearedId, 42);
});

test("requestDevicePosition refines an initial coarse fix to a sharper subsequent fix", async () => {
  let cleared = false;
  const geo = {
    watchPosition(onSuccess) {
      setTimeout(() => {
        onSuccess({
          coords: { latitude: 10.77, longitude: 106.7, accuracy: 15000 },
          timestamp: Date.now(),
        });
      }, 5);
      setTimeout(() => {
        onSuccess({
          coords: { latitude: 13.756, longitude: 109.215, accuracy: 28 },
          timestamp: Date.now(),
        });
      }, 25);
      return 7;
    },
    clearWatch() {
      cleared = true;
    },
    getCurrentPosition() {
      throw new Error("unexpected fallback");
    },
  };

  const pos = await requestDevicePosition(geo, undefined, { refineMs: 150, timeoutMs: 500 });
  assert.equal(pos.coords.latitude, 13.756);
  assert.equal(pos.coords.accuracy, 28);
  assert.equal(cleared, true);
});

test("requestDevicePosition keeps the lowest-accuracy-error reading when refine window expires", async () => {
  const geo = {
    watchPosition(onSuccess) {
      setTimeout(() => {
        onSuccess({
          coords: { latitude: 13.75, longitude: 109.21, accuracy: 800 },
          timestamp: Date.now(),
        });
      }, 5);
      setTimeout(() => {
        onSuccess({
          coords: { latitude: 13.756, longitude: 109.216, accuracy: 180 },
          timestamp: Date.now(),
        });
      }, 15);
      setTimeout(() => {
        onSuccess({
          coords: { latitude: 13.74, longitude: 109.2, accuracy: 600 },
          timestamp: Date.now(),
        });
      }, 25);
      return 9;
    },
    clearWatch() {},
    getCurrentPosition() {},
  };

  const pos = await requestDevicePosition(geo, undefined, { refineMs: 60, timeoutMs: 500 });
  assert.equal(pos.coords.latitude, 13.756);
  assert.equal(pos.coords.accuracy, 180);
});

test("requestDevicePosition rejects Null Island (0, 0) and stale timestamps", () => {
  const now = 1_700_000_000_000;
  assert.equal(
    isValidDevicePosition(
      { coords: { latitude: 0, longitude: 0, accuracy: 10 }, timestamp: now },
      { now },
    ),
    false,
  );
  assert.equal(
    isValidDevicePosition(
      { coords: { latitude: 13.75, longitude: 109.21, accuracy: 10 }, timestamp: now - 120_000 },
      { now, maxAgeMs: 60_000 },
    ),
    false,
  );
  assert.equal(
    isValidDevicePosition(
      { coords: { latitude: 13.75, longitude: 109.21, accuracy: 10 }, timestamp: now - 5_000 },
      { now, maxAgeMs: 60_000 },
    ),
    true,
  );
});

test("requestDevicePosition falls back to low-accuracy getCurrentPosition on code 2/3 error", async () => {
  const calls = [];
  const geo = {
    watchPosition(_ok, onErr) {
      queueMicrotask(() => onErr({ code: 2 }));
      return 1;
    },
    clearWatch() {},
    getCurrentPosition(onSuccess, _onErr, opts) {
      calls.push(opts.enableHighAccuracy);
      onSuccess({
        coords: { latitude: 13.7559, longitude: 109.2155, accuracy: 350 },
        timestamp: Date.now(),
      });
    },
  };

  const pos = await requestDevicePosition(geo, undefined, { refineMs: 50, timeoutMs: 300 });
  assert.deepEqual(calls, [false]);
  assert.equal(pos.coords.accuracy, 350);
});

test("classifyLocationAccuracy and formatAccuracy report clear tiers", () => {
  assert.equal(classifyLocationAccuracy(25).level, "high");
  assert.equal(classifyLocationAccuracy(250).level, "medium");
  assert.equal(classifyLocationAccuracy(1200).level, "low");
  assert.equal(classifyLocationAccuracy(15000).level, "very_low");
  assert.equal(formatAccuracy(42.4), "42 m");
  assert.equal(formatAccuracy(1500), "1.5 km");
  assert.equal(formatAccuracy(15400), "15 km");
});
test("Require review of wrong-country, uncertain and coarse positions", async () => {
  const { needsLocationReview } = await import("../public/location.js");
  const local = { latitude: 13.7559, longitude: 109.2155, accuracy: 12 };
  assert.equal(needsLocationReview(local, "vn"), false);
  assert.equal(needsLocationReview(local, "CN"), true);
  assert.equal(needsLocationReview(local), true);
  assert.equal(needsLocationReview({ ...local, accuracy: 250 }, "VN"), true);
  assert.equal(needsLocationReview({ ...local, latitude: 39.9, longitude: 116.3 }, "VN"), true);
  assert.equal(isValidDevicePosition({ coords: local }), false);
  assert.equal(isValidDevicePosition({ coords: { ...local, accuracy: 0 }, timestamp: Date.now() }), false);
});
