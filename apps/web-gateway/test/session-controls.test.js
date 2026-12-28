import test from "node:test";
import assert from "node:assert/strict";
import { sessionControls } from "../public/session-controls.js";

const startedAt = "2026-12-03T01:00:00Z";

test("STOP remains available during contradictory meter verification when the server allows it", () => {
  const controls = sessionControls({
    status: "VERIFY_PENDING",
    startedAt,
    pendingReason: "METER_BACKWARD",
    needsReview: true,
    canRequestStop: true,
    stopRequested: false,
  });
  assert.equal(controls.canRequestStop, true);
  assert.match(controls.notice, /Số đo đang được xác minh/);
  assert.match(controls.notice, /vẫn có thể yêu cầu dừng sạc/);
  assert.doesNotMatch(controls.notice, /đã được tiếp nhận/);
});

test("STOP visibility follows the server capability, without inferring it from status or reason", () => {
  const cases = [
    { status: "CHARGING", startedAt, canRequestStop: true },
    { status: "START_PENDING", canRequestStop: false },
    { status: "VERIFY_PENDING", canRequestStop: false },
    {
      status: "VERIFY_PENDING",
      startedAt,
      canRequestStop: false,
      stopRequested: true,
    },
    {
      status: "VERIFY_PENDING",
      startedAt,
      endedAt: startedAt,
      canRequestStop: false,
    },
    {
      status: "STOP_PENDING",
      startedAt,
      canRequestStop: false,
      stopRequested: true,
    },
    { status: "COMPLETED", startedAt, canRequestStop: false },
    { status: "INTERRUPTED", startedAt, canRequestStop: false },
    { status: "START_FAILED", canRequestStop: false },
    { status: "CHARGING", startedAt },
    { status: "VERIFY_PENDING", startedAt, pendingReason: "METER_BACKWARD" },
    { status: "VERIFY_PENDING", startedAt, canRequestStop: "true" },
  ];
  for (const session of cases) {
    assert.equal(
      sessionControls(session).canRequestStop,
      session.canRequestStop === true,
      JSON.stringify(session),
    );
  }
});

test("verification copy distinguishes uncertain start, accepted STOP, and verified stop", () => {
  const unstarted = sessionControls({
    status: "VERIFY_PENDING",
    canRequestStop: false,
  });
  assert.match(unstarted.notice, /đang xác minh thiết bị đã bắt đầu/);
  assert.doesNotMatch(unstarted.notice, /dừng sạc đã được tiếp nhận/);

  const stopping = sessionControls({
    status: "VERIFY_PENDING",
    startedAt,
    stopRequested: true,
    canRequestStop: false,
  });
  assert.match(stopping.notice, /Yêu cầu dừng sạc đã được tiếp nhận/);
  assert.match(stopping.notice, /không cần gửi yêu cầu mới/);

  for (const stopRequested of [false, true]) {
    const stopped = sessionControls({
      status: "VERIFY_PENDING",
      startedAt,
      endedAt: startedAt,
      stopRequested,
      canRequestStop: false,
    });
    assert.match(stopped.notice, /đã xác nhận dừng sạc/);
    assert.match(stopped.notice, /số đo cuối.*bằng chứng bàn giao/);
    assert.doesNotMatch(stopped.notice, /chờ thiết bị xác nhận dừng/);
  }
});

test("charging and terminal sessions do not display a pending STOP acknowledgement", () => {
  for (const status of [
    "CHARGING",
    "START_PENDING",
    "START_FAILED",
    "COMPLETED",
    "INTERRUPTED",
  ]) {
    assert.equal(sessionControls({ status, stopRequested: true }).notice, null);
  }
});
