// Jump height (the result). SI units: seconds and metres in, metres out.

export const G = 9.81; // m/s^2

// Flight-time height: the body leaves and returns to the same height, so it
// rises for half the flight time, t/2, and h = g (t/2)^2 / 2:
//   h = g * t_flight^2 / 8
export function heightFromFlight(tFlight, g = G) {
  return (g * tFlight * tFlight) / 8;
}

// Hip-rise height: peak mid-hip height minus mid-hip height at takeoff.
// Both come from the parabola fitted to the mid-hip in flight (y in m, up),
// so frame noise at the takeoff frame doesn't enter:
//   h_hip = y(t_peak) - y(t_takeoff)
export function heightFromHipRise(parabola, tTakeoff) {
  return parabola.at(parabola.vertex) - parabola.at(tTakeoff);
}

// Gravity from the hip parabola y = a t^2 + b t + c: y'' = 2a = -g, so
//   g_est = -2a
// With the wrong slow-motion factor the time axis is stretched by f and g
// reads f^2 off, so the factor that would make it right is
//   f = sqrt(g_est / 9.81)   (times the factor already applied)
export function gravityCheck(parabola, timeScale = 1) {
  const gEst = -2 * parabola.a;
  const ratio = gEst / G;
  const suggested = ratio > 0 ? timeScale / Math.sqrt(ratio) : NaN;
  return { gEst, ratio, ok: ratio > 0.8 && ratio < 1.25, suggestedTimeScale: suggested };
}

// Spike reach (optional): standing reach plus jump height.
export function spikeReach(standingReach, h) {
  return standingReach + h;
}
