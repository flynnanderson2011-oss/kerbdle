/**
 * Deterministic terrain: value-noise hills, carved creeks, and the ground
 * smoothly blended into the road. Pure arithmetic only (see dmath.ts) so the
 * collision mesh is bit-identical on every machine.
 */
import { dsin } from './dmath';
import type { Sample } from './track';

function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
export const smoothstep = (a: number, b: number, x: number) => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return smooth(t);
};

/** 2D value noise in [0,1]. */
export function vnoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = smooth(x - ix), fz = smooth(z - iz);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

export interface TerrainParams {
  seed: number;
  /** hill height in metres */
  amp: number;
  /** size of the big hills in metres */
  scale: number;
}

/** Raw hills before the road and creeks are cut in. */
export function baseHeight(p: TerrainParams, x: number, z: number): number {
  let h = 0, a = 1, f = 1 / p.scale, norm = 0;
  for (let o = 0; o < 4; o++) {
    h += (vnoise(x * f + 17.3 * o, z * f - 9.1 * o, p.seed + o * 101) - 0.5) * a;
    norm += a;
    a *= 0.45;
    f *= 2.1;
  }
  // a long gentle tilt so the map has a high side and a low side
  const tilt = (x * 0.012 + z * 0.006);
  return (h / norm) * 2 * p.amp + tilt;
}

export interface TerrainGrid {
  /** vertices per side */
  n: number;
  /** spacing in metres */
  cell: number;
  /** world coordinate of vertex 0 (both axes) */
  origin: number;
  heights: Float32Array;
  waterLevel: number;
  minHeight: number;
}

/**
 * Build the final height grid.
 *  - base hills
 *  - creeks: axis-aligned areas dug down below the water level, soft banks
 *  - the road: ground blended to sit just under the road surface
 *  - a ring of hills at the map edge so the world feels enclosed
 */
export function buildTerrain(
  p: TerrainParams,
  extent: number,
  samples: Sample[],
  roadBase: number[],
  water: [number, number, number, number][],
  waterLevel: number,
): TerrainGrid {
  const cell = 2.5;
  const n = Math.floor((extent * 2) / cell) + 1;
  const origin = -extent;
  const heights = new Float32Array(n * n);

  // bucket road samples for fast nearest lookups
  const B = 16;
  const buckets = new Map<number, number[]>();
  const key = (bx: number, bz: number) => (bx + 1000) * 4096 + (bz + 1000);
  samples.forEach((s, i) => {
    const k = key(Math.floor(s.x / B), Math.floor(s.z / B));
    let l = buckets.get(k);
    if (!l) buckets.set(k, (l = []));
    l.push(i);
  });

  let minH = 1e9;
  for (let j = 0; j < n; j++) {
    const z = origin + j * cell;
    for (let i = 0; i < n; i++) {
      const x = origin + i * cell;
      let h = baseHeight(p, x, z);

      // creeks
      for (const [x0, z0, x1, z1] of water) {
        const dx = Math.max(x0 - x, 0, x - x1);
        const dz = Math.max(z0 - z, 0, z - z1);
        const d = Math.sqrt(dx * dx + dz * dz);
        const inside = Math.min(x - x0, x1 - x, z - z0, z1 - z); // >0 inside
        const bed = waterLevel - 2.2;
        if (inside > 0) h = bed;
        else if (d < 9) {
          const t = smoothstep(0, 9, d);
          h = bed + (Math.max(h, waterLevel + 0.6) - bed) * t;
        }
      }

      // road blend
      const bx = Math.floor(x / B), bz = Math.floor(z / B);
      let best = -1, bestD = 1e18;
      for (let a = -2; a <= 2; a++)
        for (let b = -2; b <= 2; b++) {
          const l = buckets.get(key(bx + a, bz + b));
          if (!l) continue;
          for (const si of l) {
            const s = samples[si];
            const ddx = x - s.x, ddz = z - s.z;
            const dd = ddx * ddx + ddz * ddz;
            if (dd < bestD) { bestD = dd; best = si; }
          }
        }
      if (best >= 0 && !samples[best].gap) {
        const s = samples[best];
        const lat = (x - s.x) * s.rx + (z - s.z) * s.rz;
        const d = Math.abs(lat);
        const hw = s.w / 2;
        const inner = hw + 1.5, outer = hw + 18;
        if (d < outer) {
          const latC = lat < -hw ? -hw : lat > hw ? hw : lat;
          const roadY = roadBase[best] - dsin(s.bank) * latC - 0.14;
          const w = d <= inner ? 1 : 1 - smoothstep(inner, outer, d);
          h = h + (roadY - h) * w;
        }
      }

      // enclosing hills at the edge of the map
      const edge = Math.max(Math.abs(x), Math.abs(z));
      h += smoothstep(extent - 90, extent, edge) * 28;

      heights[j * n + i] = h;
      if (h < minH) minH = h;
    }
  }
  return { n, cell, origin, heights, waterLevel, minHeight: minH };
}

/** Ground height at (x, z), matching the collision mesh's triangles. */
export function heightAt(t: TerrainGrid, x: number, z: number): number {
  const fx = (x - t.origin) / t.cell, fz = (z - t.origin) / t.cell;
  let i = Math.floor(fx), j = Math.floor(fz);
  if (i < 0) i = 0; if (j < 0) j = 0;
  if (i > t.n - 2) i = t.n - 2; if (j > t.n - 2) j = t.n - 2;
  const u = fx - i, v = fz - j;
  const H = t.heights, n = t.n;
  const h00 = H[j * n + i], h10 = H[j * n + i + 1], h01 = H[(j + 1) * n + i], h11 = H[(j + 1) * n + i + 1];
  // quads are split along the 00–11 diagonal
  if (u >= v) return h00 + (h10 - h00) * u + (h11 - h10) * v;
  return h00 + (h11 - h01) * u + (h01 - h00) * v;
}

/** Triangle indices for the grid (shared by physics and rendering). */
export function terrainIndices(n: number): Uint32Array {
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n + 1, d = a + n;
      // upward-facing winding (y up, x right, z toward viewer)
      idx[k++] = a; idx[k++] = c; idx[k++] = b;
      idx[k++] = a; idx[k++] = d; idx[k++] = c;
    }
  return idx;
}
