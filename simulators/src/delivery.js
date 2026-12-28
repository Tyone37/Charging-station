const isNonFinalMeter = (entry) =>
  !entry?.rejectedStatus &&
  entry?.body?.eventType === "METER" &&
  !entry?.body?.final;

function compactEvents(events) {
  // Keep only the newest undelivered non-final METER per session, and drop it
  // if a final METER for the same session is already queued behind it.
  const hasFinalUndelivered = new Set();
  const latestNonFinalUndelivered = new Map();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.delivered || e.body?.eventType !== "METER" || !e.body?.sessionId) continue;
    if (e.body.final) hasFinalUndelivered.add(e.body.sessionId);
    else latestNonFinalUndelivered.set(e.body.sessionId, i);
  }
  const next = [];
  let removed = false;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (isNonFinalMeter(e)) {
      if (e.delivered) {
        removed = true;
        continue;
      }
      const sid = e.body.sessionId;
      if (sid && (hasFinalUndelivered.has(sid) || latestNonFinalUndelivered.get(sid) !== i)) {
        removed = true;
        continue;
      }
    }
    next.push(e);
  }
  return { events: next, changed: removed };
}

export async function flushEvents(simulator, send) {
  const compacted = compactEvents(simulator.state.events);
  let dirty = compacted.changed;
  if (compacted.changed) {
    simulator.state.events = compacted.events;
  }

  let deliveredSinceSave = 0;
  for (const event of simulator.state.events.filter(
    (value) => !value.delivered,
  )) {
    const response = await send(event.body);
    let bindingRejected = false;
    if (response.status === 403) {
      try {
        bindingRejected =
          (await response.json()).code === "SOURCE_BINDING_MISMATCH";
      } catch {
        /* An unrecognized or malformed authorization response remains retryable. */
      }
    }
    if (response.status === 400 || response.status === 409 || bindingRejected) {
      // Retain rejected evidence for diagnosis and command queries while allowing other ports to progress.
      event.rejectedStatus = response.status;
    } else if (response.status < 200 || response.status >= 300) {
      break;
    }
    event.delivered = true;
    dirty = true;
    deliveredSinceSave += 1;
    if (deliveredSinceSave >= 50) {
      simulator.save();
      deliveredSinceSave = 0;
      dirty = false;
    }
  }

  const pruned = compactEvents(simulator.state.events);
  if (pruned.changed) {
    simulator.state.events = pruned.events;
    dirty = true;
  }
  if (dirty) simulator.save();
}
