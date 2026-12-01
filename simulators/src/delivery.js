export async function flushEvents(simulator, send) {
  for (const event of simulator.state.events.filter(
    (value) => !value.delivered,
  )) {
    const response = await send(event.body);
    if (response.status === 400 || response.status === 409) {
      // Retain rejected evidence for diagnosis and command queries while allowing other ports to progress.
      event.rejectedStatus = response.status;
    } else if (response.status < 200 || response.status >= 300) {
      break;
    }
    event.delivered = true;
    simulator.save();
  }
}
