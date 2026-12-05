export async function flushEvents(simulator, send) {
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
    simulator.save();
  }
}
