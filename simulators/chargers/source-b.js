// Source B replays a ten-second meter trace, repeating the trace for longer sessions.
const samples = [
  [0, 0],
  [2000, 2],
  [5000, 4],
  [10000, 9],
];

export function energyWh(elapsedMilliseconds, speed) {
  const elapsed = elapsedMilliseconds * speed;
  const cycles = Math.floor(elapsed / 10000);
  const remainder = elapsed % 10000;
  let value = 0;
  for (const [at, wh] of samples) {
    if (at <= remainder) value = wh;
  }
  return String(cycles * 9 + value);
}
