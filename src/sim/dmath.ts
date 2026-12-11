/**
 * Deterministic maths for the simulation.
 *
 * JavaScript only guarantees bit-identical results for + - * / and Math.sqrt.
 * Math.sin / cos / atan2 / exp / pow can differ between Chrome, Firefox, Safari
 * and Node. Anything that feeds the physics sim (track geometry, steering,
 * arcade forces) must use these functions instead.
 */

export const PI = 3.141592653589793;
export const TAU = 6.283185307179586;
export const HALF_PI = 1.5707963267948966;

/** sin(x) using range reduction + an odd polynomial (max error ~1e-9). */
export function dsin(x: number): number {
  // reduce to [-PI, PI]
  let k = Math.floor((x + PI) / TAU);
  let r = x - k * TAU;
  // reduce to [-PI/2, PI/2] using sin(PI - r) = sin(r)
  if (r > HALF_PI) r = PI - r;
  else if (r < -HALF_PI) r = -PI - r;
  const r2 = r * r;
  // Taylor series to x^15 — plenty accurate on [-PI/2, PI/2]
  return (
    r *
    (1 +
      r2 *
        (-1 / 6 +
          r2 *
            (1 / 120 +
              r2 *
                (-1 / 5040 +
                  r2 * (1 / 362880 + r2 * (-1 / 39916800 + r2 * (1 / 6227020800 + r2 * (-1 / 1307674368000))))))))
  );
}

export function dcos(x: number): number {
  return dsin(x + HALF_PI);
}

/** atan for |x| <= 1 (max error ~1e-8). */
function datanUnit(x: number): number {
  // Reduce further with atan(x) = 2*atan(x / (1 + sqrt(1 + x^2)))
  const y = x / (1 + Math.sqrt(1 + x * x));
  const y2 = y * y;
  // series for |y| <= tan(PI/8) ~ 0.414
  let s = 0;
  let term = y;
  let n = 1;
  for (let i = 0; i < 14; i++) {
    s += term / n;
    term *= -y2;
    n += 2;
  }
  return 2 * s;
}

export function datan2(y: number, x: number): number {
  if (x === 0 && y === 0) return 0;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  let a: number;
  if (ay <= ax) a = datanUnit(ay / ax);
  else a = HALF_PI - datanUnit(ax / ay);
  if (x < 0) a = PI - a;
  if (y < 0) a = -a;
  return a;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Move `cur` toward `target` by at most `maxDelta`. */
export function approach(cur: number, target: number, maxDelta: number): number {
  if (cur < target) return Math.min(cur + maxDelta, target);
  return Math.max(cur - maxDelta, target);
}

/** Wrap angle to [-PI, PI]. */
export function wrapAngle(a: number): number {
  return a - TAU * Math.floor((a + PI) / TAU);
}

/** Seeded integer RNG (mulberry32). Deterministic everywhere. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit hash of a string, as 8 hex chars. */
export function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
