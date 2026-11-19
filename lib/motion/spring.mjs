// Damped spring: the SAME closed-form model as MOTION DESIGN lib/motion.js
// spring(t,k,d). Copied maths (never import from that folder, never edit
// it): unit-mass spring, x(0)=0, v(0)=0, target 1.
export function spring(t, k = 170, d = 26) {
  if (t <= 0) return 0;
  const w0 = Math.sqrt(k), z = d / (2 * w0);
  if (z < 1) {
    const wd = w0 * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + (z * w0 / wd) * Math.sin(wd * t));
  }
  return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
}

export const SPRING_PRESETS = { snappy: [320, 30], def: [170, 26], heavy: [110, 22], playful: [200, 14] };

// Analytic time derivative (velocity) of the spring model.
export function springVel(t, k = 170, d = 26) {
  if (t <= 0) return 0;
  const w0 = Math.sqrt(k), z = d / (2 * w0);
  if (z < 1) {
    const wd = w0 * Math.sqrt(1 - z * z);
    return Math.exp(-z * w0 * t) * Math.sin(wd * t) * w0 * w0 / wd;
  }
  return w0 * w0 * t * Math.exp(-w0 * t);
}
