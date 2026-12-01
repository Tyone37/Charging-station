// Source A integrates the fixed 3.6 kW charging power over elapsed time.
export function energyWh(elapsedMilliseconds, speed) {
  return String(Math.floor((elapsedMilliseconds * 3600 * speed) / 3600000));
}
