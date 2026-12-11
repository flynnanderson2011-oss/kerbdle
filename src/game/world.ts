/**
 * Builds the visible world for any location: terrain, road, kerbs, hazards,
 * side routes, scenery (40+ prop types), landmarks, gates, obstacles, water,
 * sky and time-of-day / weather lighting. Cosmetic only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rng } from '../sim/dmath';
import { LOCATIONS, type HazardType, type RoadType, type TimeOfDay } from '../sim/locations';
import { heightAt, vnoise } from '../sim/terrain';
import { edgePoints, type Prop, type Sample, type TrackGeometry } from '../sim/track';

// ─────────────────────────────────── helpers ─────────────────────────────
export class Builder {
  parts: THREE.BufferGeometry[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private c = new THREE.Color();
  private hsl = { h: 0, s: 0, l: 0 };
  /**
   * Art direction for scenery: every colour is pulled into one soft, warm
   * palette (no clashing full-saturation colours), and each object darkens a
   * little towards its base. Together that makes all props read as one style.
   */
  constructor(private styled = false) {}
  add(g: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, yaw = 0, sx = 1, sy = 1, sz = 1, pitch = 0, roll = 0) {
    const geo = g.index ? g.toNonIndexed() : g.clone();
    this.e.set(pitch, yaw, roll, 'YXZ');
    this.q.setFromEuler(this.e);
    this.m.compose(new THREE.Vector3(x, y, z), this.q, new THREE.Vector3(sx, sy, sz));
    geo.applyMatrix4(this.m);
    this.c.setHex(color);
    if (this.styled) {
      this.c.getHSL(this.hsl);
      const h = this.hsl.h + (((0.09 - this.hsl.h + 1.5) % 1) - 0.5) * 0.05; // nudge every hue slightly warm
      this.c.setHSL((h + 1) % 1, Math.min(this.hsl.s, 0.62) * 0.86, 0.05 + this.hsl.l * 0.94);
    }
    const n = geo.attributes.position.count;
    const col = new Float32Array(n * 3);
    const pos = geo.attributes.position;
    let y0 = Infinity, y1 = -Infinity;
    if (this.styled) for (let i = 0; i < n; i++) { const py = pos.getY(i); if (py < y0) y0 = py; if (py > y1) y1 = py; }
    const span = y1 - y0;
    for (let i = 0; i < n; i++) {
      const k = this.styled && span > 0.3 ? 0.86 + 0.14 * Math.min(1, (pos.getY(i) - y0) / Math.min(span, 8)) : 1;
      col[i * 3] = this.c.r * k; col[i * 3 + 1] = this.c.g * k; col[i * 3 + 2] = this.c.b * k;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') geo.deleteAttribute(k);
    this.parts.push(geo);
  }
  build(mat: THREE.Material): THREE.Mesh | null {
    if (!this.parts.length) return null;
    const g = mergeGeometries(this.parts, false)!;
    g.computeVertexNormals();
    return new THREE.Mesh(g, mat);
  }
}

export const BOX = new THREE.BoxGeometry(1, 1, 1);
export const CYL = new THREE.CylinderGeometry(1, 1, 1, 8);
const CYL16 = new THREE.CylinderGeometry(1, 1, 1, 16);
export const CONE = new THREE.ConeGeometry(1, 1, 7);
export const ICO = new THREE.IcosahedronGeometry(1, 0);
export const ICO1 = new THREE.IcosahedronGeometry(1, 1);
const TORUS = new THREE.TorusGeometry(1, 0.04, 6, 32);

function prism(): THREE.BufferGeometry {
  // unit gable roof: width 1 (x), height 1, depth 1 (z), base at y=0
  const v = [
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5,
    0.5, 0, -0.5, -0.5, 0, -0.5, 0, 1, -0.5,
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0, 1, 0.5, -0.5, 0, -0.5, 0, 1, 0.5, 0, 1, -0.5,
    0.5, 0, 0.5, 0.5, 0, -0.5, 0, 1, -0.5, 0.5, 0, 0.5, 0, 1, -0.5, 0, 1, 0.5,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}
const PRISM = prism();

export function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, repeat = false): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** A strip along samples between lateral offsets a..b (+ = right). */
export function strip(S: Sample[], a: number | ((s: Sample) => number), b: number | ((s: Sample) => number), yAt: (s: Sample, lat: number, x: number, z: number) => number, skip: (s: Sample, i: number) => boolean, vScale: number): THREE.BufferGeometry {
  const A = typeof a === 'number' ? () => a : a;
  const Bf = typeof b === 'number' ? () => b : b;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let run = false;
  for (let i = 0; i < S.length; i++) {
    const s = S[i];
    if (skip(s, i)) { run = false; continue; }
    const c = Math.cos(s.bank);
    const base = pos.length / 3;
    const la = A(s), lb = Bf(s);
    for (const lat of [la, lb]) {
      const x = s.x + s.rx * lat * c, z = s.z + s.rz * lat * c;
      pos.push(x, yAt(s, lat, x, z), z);
      uv.push(lat === la ? 0 : 1, s.s / vScale);
    }
    if (run) {
      const p = base - 2;
      idx.push(p, base, p + 1, p + 1, base, base + 1);
    }
    run = true;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const n = g.attributes.normal;
  let sum = 0;
  for (let i = 0; i < n.count; i++) sum += n.getY(i);
  if (sum < 0) {
    const ix = g.index!.array as unknown as number[];
    for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
    g.index!.needsUpdate = true;
    g.computeVertexNormals();
  }
  return g;
}

// ─────────────────────────────────── lighting presets ────────────────────
export interface Look {
  skyTop: THREE.Color; skyHorizon: THREE.Color; fog: THREE.Color; fogNear: number; fogFar: number;
  sun: THREE.Color; sunIntensity: number; sunDir: THREE.Vector3;
  hemiSky: THREE.Color; hemiGround: THREE.Color; hemiIntensity: number; exposure: number;
  night: boolean; rain: boolean;
}

export function makeLook(track: TrackGeometry): Look {
  const def = track.def;
  const kit = LOCATIONS[def.location] ?? LOCATIONS.suburbs;
  const p = kit.palette;
  const tod: TimeOfDay = def.timeOfDay;
  const L: Look = {
    skyTop: new THREE.Color(p.skyTop), skyHorizon: new THREE.Color(p.skyHorizon), fog: new THREE.Color(p.fog), fogNear: 160, fogFar: 720,
    sun: new THREE.Color(0xfff1d6), sunIntensity: 2.6, sunDir: new THREE.Vector3(0.45, 0.75, 0.35).normalize(),
    hemiSky: new THREE.Color(0xdcecff), hemiGround: new THREE.Color(0x5f7a3e), hemiIntensity: 1.3, exposure: 1.08,
    night: false, rain: def.mutator === 'rain',
  };
  if (tod === 'morning') {
    L.skyTop.lerp(new THREE.Color(0x7fa9d8), 0.5); L.skyHorizon.lerp(new THREE.Color(0xf6dcc0), 0.6); L.fog.lerp(new THREE.Color(0xeedcc8), 0.6);
    L.sun.setHex(0xffe0b0); L.sunIntensity = 2.3; L.sunDir.set(0.75, 0.35, 0.4).normalize(); L.hemiIntensity = 1.2;
  } else if (tod === 'sunset') {
    L.skyTop.setHex(0x3c5f9e); L.skyHorizon.setHex(0xf6a46c); L.fog.setHex(0xe8a986);
    L.sun.setHex(0xffb070); L.sunIntensity = 2.0; L.sunDir.set(-0.8, 0.28, 0.3).normalize(); L.hemiSky.setHex(0xffd6bd); L.hemiIntensity = 1.15;
  } else if (tod === 'night') {
    L.night = true;
    if (def.location !== 'neon') { L.skyTop.setHex(0x070b1a); L.skyHorizon.setHex(0x1a2340); L.fog.setHex(0x111830); }
    L.sun.setHex(0x9fb4ff); L.sunIntensity = 0.75; L.sunDir.set(-0.3, 0.8, -0.4).normalize();
    L.hemiSky.setHex(def.location === 'neon' ? 0x7a5aa8 : 0x4a5a90); L.hemiGround.setHex(0x1a1f2a); L.hemiIntensity = 1.0; L.exposure = 1.45;
    L.fogNear = 60; L.fogFar = 420;
  }
  if (def.mutator === 'rain') {
    L.skyTop.lerp(new THREE.Color(0x6c7884), 0.75); L.skyHorizon.lerp(new THREE.Color(0xaab3bb), 0.75); L.fog.lerp(new THREE.Color(0x9ea7af), 0.8);
    L.sunIntensity *= 0.45; L.fogNear = 40; L.fogFar = 320; L.hemiIntensity *= 0.9;
  }
  if (def.mutator === 'fog') {
    L.fog.lerp(new THREE.Color(0xc9ced2), 0.85); L.skyHorizon.copy(L.fog); L.fogNear = 18; L.fogFar = 150; L.sunIntensity *= 0.6;
  }
  return L;
}

// ─────────────────────────────────── road textures ───────────────────────
export function roadTexture(type: RoadType, accent: string): THREE.CanvasTexture {
  const r = rng(77);
  return canvasTex(256, 1024, (c) => {
    const base: Record<RoadType, string> = { asphalt: '#4b5057', concrete: '#a7a59f', dirt: '#9a7b55', redDirt: '#b4532a', snow: '#aeb9c4', brick: '#8f4a37', boardwalk: '#a7825a' };
    c.fillStyle = base[type]; c.fillRect(0, 0, 256, 1024);
    const speck = (n: number, lo: number, span: number, alpha: number, sz = 2) => {
      for (let i = 0; i < n; i++) { const v = lo + r() * span; c.fillStyle = `rgba(${v},${v},${v},${alpha * (0.5 + r() * 0.5)})`; c.fillRect(r() * 256, r() * 1024, 1 + r() * sz, 1 + r() * sz); }
    };
    if (type === 'asphalt') {
      speck(9000, 60, 40, 0.5);
      for (let i = 0; i < 14; i++) { c.fillStyle = `rgba(30,33,38,${0.06 + r() * 0.08})`; c.beginPath(); c.ellipse(r() * 256, r() * 1024, 20 + r() * 50, 40 + r() * 120, 0, 0, 6.3); c.fill(); }
    } else if (type === 'concrete') {
      speck(6000, 140, 50, 0.35);
      c.fillStyle = 'rgba(60,60,60,0.35)';
      for (let y = 0; y < 1024; y += 128) c.fillRect(0, y, 256, 2);
      c.fillRect(127, 0, 2, 1024);
    } else if (type === 'dirt' || type === 'redDirt') {
      speck(12000, type === 'dirt' ? 90 : 120, 60, 0.35, 3);
      c.fillStyle = 'rgba(0,0,0,0.12)';
      c.fillRect(60, 0, 26, 1024); c.fillRect(170, 0, 26, 1024);
    } else if (type === 'snow') {
      speck(5000, 200, 55, 0.4);
      c.fillStyle = 'rgba(120,130,140,0.25)';
      c.fillRect(64, 0, 22, 1024); c.fillRect(170, 0, 22, 1024);
    } else if (type === 'brick') {
      for (let y = 0; y < 1024; y += 16) for (let x = -((y / 16) % 2) * 16; x < 256; x += 32) {
        const v = 120 + r() * 50; c.fillStyle = `rgb(${v + 20},${v * 0.55},${v * 0.45})`; c.fillRect(x + 1, y + 1, 30, 14);
      }
    } else if (type === 'boardwalk') {
      for (let y = 0; y < 1024; y += 20) { const v = 140 + r() * 40; c.fillStyle = `rgb(${v + 20},${v - 10},${v - 50})`; c.fillRect(0, y + 1, 256, 18); }
    }
    if (type === 'asphalt' || type === 'concrete') {
      const g = c.createLinearGradient(0, 0, 256, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.28, 'rgba(20,22,26,0.16)'); g.addColorStop(0.36, 'rgba(0,0,0,0)');
      g.addColorStop(0.64, 'rgba(0,0,0,0)'); g.addColorStop(0.72, 'rgba(20,22,26,0.16)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g; c.fillRect(0, 0, 256, 1024);
      c.fillStyle = type === 'concrete' ? '#ffd23f' : '#efede6';
      c.fillRect(8, 0, 6, 1024); c.fillRect(242, 0, 6, 1024);
      c.fillStyle = '#efede6';
      c.fillRect(125, 0, 6, 256); c.fillRect(125, 512, 6, 256);
    }
    void accent;
  }, true);
}

function hazardTexture(type: HazardType): THREE.CanvasTexture {
  const r = rng(type.length * 31);
  return canvasTex(128, 256, (c) => {
    const col: Record<HazardType, [number, number, number, number]> = {
      sand: [222, 198, 140, 0.92], gravel: [140, 136, 128, 0.85], wet: [30, 40, 52, 0.4], puddle: [70, 95, 120, 0.55], ice: [205, 230, 245, 0.6], dirt: [120, 88, 52, 0.75],
    };
    const [R, G, B, A] = col[type];
    for (let y = 0; y < 256; y++) for (let x = 0; x < 128; x++) {
      const edge = Math.min(x, 127 - x) / 18;
      const n = vnoise(x / 9, y / 9, 5) * 0.6 + vnoise(x / 3, y / 3, 9) * 0.4;
      let a = A * Math.min(1, edge) * (type === 'puddle' || type === 'wet' ? (n > 0.45 ? 1 : 0.25) : 0.7 + n * 0.3);
      if (type === 'gravel' && r() < 0.15) a = Math.min(1, a + 0.2);
      const v = (n - 0.5) * 30;
      c.fillStyle = `rgba(${R + v},${G + v},${B + v},${a})`;
      c.fillRect(x, y, 1, 1);
    }
  }, true);
}

// ─────────────────────────────────── props ───────────────────────────────
interface Ctx { solid: Builder; glow: Builder; night: boolean; walls: number[]; roofs: number[]; leaves: number[]; accent: number; hAt: (x: number, z: number) => number }

function addProp(p: Prop, C: Ctx) {
  const S = C.solid, G = C.glow;
  const v = p.variant;
  const { x, z, y, yaw } = p;
  const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const at = (f: number, rgt: number): [number, number] => [x + fx * f + rx * rgt, z + fz * f + rz * rgt];
  const wall = C.walls[v % C.walls.length];
  const roof = C.roofs[(v >> 3) % C.roofs.length];
  const leaf = C.leaves[v % C.leaves.length];
  const winC = C.night ? [0xffd98a, 0xffe7b0, 0xfff1c8][v % 3] : 0x2a3742;
  const FRAME = 0xf1ebdf;
  const win = (f: number, rgt: number, wy: number, w: number, h: number) => {
    const [a, b] = at(f, rgt);
    S.add(BOX, FRAME, a, wy, b, yaw, w + 0.28, h + 0.28, 0.05); // every window gets the same light frame
    (C.night ? G : S).add(BOX, winC, a, wy, b, yaw, w, h, 0.08);
    if (w > 1.2 && h > 0.9) S.add(BOX, FRAME, a, wy, b, yaw, 0.08, h, 0.1); // mullion
  };
  const plinth = (hx: number, hz: number) => S.add(BOX, 0x8d8378, x, y - 1.2, z, yaw, hx * 2 + 0.3, 3, hz * 2 + 0.3);
  const lighten = (c: number, k = 0.4) => { const r = (c >> 16) & 255, g = (c >> 8) & 255, bl = c & 255; return (Math.round(r + (255 - r) * k) << 16) | (Math.round(g + (255 - g) * k) << 8) | Math.round(bl + (255 - bl) * k); };
  const trim = (top: number, col = lighten(wall)) => S.add(BOX, col, x, top, z, yaw, p.hx * 2 + 0.3, 0.32, p.hz * 2 + 0.3);
  const awningCols = [C.accent, 0xf1ebdf, 0x5c6b73];
  const H = p.hy * 2;
  switch (p.kind) {
    case 'house': {
      plinth(p.hx, p.hz);
      S.add(BOX, wall, x, y + H / 2 + 0.3, z, yaw, p.hx * 2, H, p.hz * 2);
      trim(y + H + 0.15);
      const rh = 1.6 + (v % 5) * 0.3;
      S.add(PRISM, roof, x, y + H + 0.3, z, yaw + Math.PI / 2, p.hz * 2 + 0.9, rh, p.hx * 2 + 0.9);
      if (v % 4 === 1) { const [a, b] = at(0, p.hx * 0.5); S.add(BOX, 0x8c4a3a, a, y + H + rh * 0.8, b, yaw, 0.6, 1.6, 0.6); }
      const doorOff = ((v >> 2) % 3 - 1) * p.hx * 0.5;
      { const [a, b] = at(p.hz + 0.03, doorOff); S.add(BOX, [0x5a3e2b, 0x2f4f5f, 0x7a2f2f][v % 3], a, y + 1.35, b, yaw, 1, 2.1, 0.08); }
      for (const wo of [-0.62, 0.62]) if (Math.abs(wo * p.hx - doorOff) > 1.2) win(p.hz + 0.04, wo * p.hx, y + 1.85, 1.5, 1.1);
      if (p.hy > 3) for (const wo of [-0.5, 0.5]) win(p.hz + 0.04, wo * p.hx, y + 4.4, 1.4, 1);
      for (let k = 0; k < 7; k++) { const [a, b] = at(p.hz + 1 + k * 2, doorOff > 0 ? -p.hx * 0.55 : p.hx * 0.55); S.add(BOX, 0xd3cdc1, a, C.hAt(a, b) + 0.02, b, yaw, 3, 0.12, 2.05); }
      if (v % 4 === 0) { const [a, b] = at(p.hz + 10, p.hx * 0.35); S.add(BOX, 0x3f6e35, a, C.hAt(a, b) + 0.55, b, yaw, p.hx * 1.1, 1.1, 0.9); }
      break;
    }
    case 'shop': case 'pub': case 'roadhouse': case 'surfclub': {
      plinth(p.hx, p.hz);
      S.add(BOX, wall, x, y + H / 2 + 0.3, z, yaw, p.hx * 2, H, p.hz * 2);
      trim(y + H + 0.4, lighten(wall, 0.55));
      win(p.hz + 0.04, 0, y + 1.5, p.hx * 1.5, 1.8);
      { const [a, b] = at(p.hz + 1.2, 0); S.add(BOX, awningCols[v % 3], a, y + 3.1, b, yaw, p.hx * 1.8, 0.15, 2.4, -0.25); }
      if (p.kind === 'pub' || p.kind === 'roadhouse') { const [a, b] = at(p.hz + 2.2, 0); S.add(BOX, 0xefece6, a, y + 3.4, b, yaw, p.hx * 2, 0.15, 4.4); for (const o of [-0.9, 0, 0.9]) { const [c2, d2] = at(p.hz + 4.2, o * p.hx); S.add(BOX, 0xefece6, c2, y + 1.7, d2, yaw, 0.15, 3.4, 0.15); } }
      break;
    }
    case 'terrace': {
      plinth(p.hx, p.hz);
      S.add(BOX, wall, x, y + H / 2 + 0.3, z, yaw, p.hx * 2, H, p.hz * 2);
      trim(y + H + 0.45, lighten(wall, 0.55));
      for (let f = 0; f < Math.floor(H / 3); f++) win(p.hz + 0.04, 0, y + 1.8 + f * 3, p.hx * 1.2, 1.4);
      if (v % 2) { const [a, b] = at(p.hz + 0.6, 0); S.add(BOX, 0x22272e, a, y + H * 0.6, b, yaw, p.hx * 1.6, 0.1, 1); } // fire escape
      break;
    }
    case 'tower': case 'apartment': case 'neonblock': case 'lecture': case 'terminal': case 'mall': {
      plinth(p.hx, p.hz);
      const glassy = p.kind === 'tower' || p.kind === 'terminal';
      S.add(BOX, glassy ? [0x7f97ab, 0x5f7a91, 0x9fb4c4, 0x46607a][v % 4] : wall, x, y + H / 2 + 0.3, z, yaw, p.hx * 2, H, p.hz * 2);
      const floors = Math.floor(H / 3.4);
      if (p.kind !== 'mall' && p.kind !== 'terminal') for (let f = 0; f < floors; f++) {
        const wy = y + 2 + f * 3.4;
        for (const side of [1, -1]) {
          const [a, b] = at(side * (p.hz + 0.05), 0);
          (C.night ? G : S).add(BOX, C.night ? ((f + v) % 3 ? winC : 0x2a3742) : glassy ? 0xb9cfdd : 0x2a3742, a, wy, b, yaw, p.hx * 1.8, glassy ? 1.6 : 1.1, 0.06);
        }
      } else { win(p.hz + 0.05, 0, y + H * 0.5, p.hx * 1.8, H * 0.6); }
      trim(y + H + 0.3, glassy ? 0xd9dde0 : lighten(wall, 0.5));
      S.add(BOX, 0x5d636b, x, y + H + 0.9, z, yaw, p.hx * 1.2, 1.2, p.hz * 1.2);
      if (p.kind === 'neonblock') {
        const neon = [0xff2bd6, 0x00e5ff, 0xffe600, 0x7cff4f][v % 4];
        const [a, b] = at(p.hz + 0.3, 0);
        G.add(BOX, neon, a, y + 4 + (v % 3), b, yaw, p.hx * 1.4, 1.2, 0.15);
        G.add(BOX, neon, a, y + 1.2, b, yaw, p.hx * 1.9, 0.12, 0.12);
      }
      if (p.kind === 'lecture') { const [a, b] = at(p.hz + 1.6, 0); for (const o of [-0.7, -0.25, 0.25, 0.7]) { const [c2, d2] = at(p.hz + 1.6, o * p.hx); S.add(CYL, 0xefece6, c2, y + H * 0.4, d2, 0, 0.35, H * 0.8, 0.35); } S.add(BOX, 0xe7dcc4, a, y + H * 0.82, b, yaw, p.hx * 1.8, 0.4, 3); }
      break;
    }
    case 'warehouse': case 'shed': case 'barn': case 'hangar': {
      plinth(p.hx, p.hz);
      const col = p.kind === 'barn' ? 0xb35a3c : wall;
      S.add(BOX, col, x, y + H / 2 + 0.3, z, yaw, p.hx * 2, H, p.hz * 2);
      if (p.kind === 'hangar') S.add(CYL16, 0x9aa3ab, x, y + H + 0.3, z, yaw, p.hx, p.hz * 2, p.hz * 0.35, 0, Math.PI / 2);
      else S.add(PRISM, p.kind === 'barn' ? 0x7a7f86 : 0x8c969e, x, y + H + 0.3, z, yaw + Math.PI / 2, p.hz * 2 + 0.5, p.kind === 'barn' ? 3 : 1.2, p.hx * 2 + 0.5);
      trim(y + H + 0.2, p.kind === 'barn' ? 0xf1ebdf : lighten(col, 0.45));
      for (const o of [-0.5, 0.5]) { const [a, b] = at(p.hz + 0.05, o * p.hx); const dw = Math.min(4.5, p.hx * 0.7), dh = Math.min(H, 4) * 0.85; S.add(BOX, 0xf1ebdf, a, y + Math.min(H, 4) / 2 + 0.3, b, yaw, dw + 0.3, dh + 0.3, 0.05); S.add(BOX, p.kind === 'barn' ? 0x8c3f2c : 0xbfb9ad, a, y + Math.min(H, 4) / 2 + 0.3, b, yaw, dw, dh, 0.08); }
      break;
    }
    case 'container': {
      const stack = Math.round(p.hy / 1.3);
      for (let k = 0; k < stack; k++) {
        const c = [0xc94f3a, 0x2f6fa8, 0x3a8f5a, 0xe0a13a, 0x7a7f86, 0xd9d4c7][(v + k * 3) % 6];
        S.add(BOX, c, x, y + 1.3 + k * 2.6, z, yaw + (k % 2) * 0.04, p.hx * 2, 2.55, p.hz * 2);
      }
      break;
    }
    case 'lodge': {
      plinth(p.hx, p.hz);
      S.add(BOX, wall, x, y + H / 2 + 0.3, z, yaw, p.hx * 2, H, p.hz * 2);
      S.add(PRISM, roof, x, y + H + 0.3, z, yaw, p.hx * 2 + 1.4, 4.5, p.hz * 2 + 1);
      S.add(PRISM, 0xf3f6f8, x, y + H + 0.55, z, yaw, p.hx * 2 + 1.5, 4.4, p.hz * 2 + 1.1);
      win(p.hz + 0.04, 0, y + 1.8, p.hx, 1.4);
      break;
    }
    case 'parkedCar': {
      const col = [0xd7263d, 0x2f6fb5, 0xefece6, 0x22272e, 0x9aa3ab, 0x1f9e89, 0xe0a13a][v % 7];
      S.add(BOX, col, x, y + 0.55, z, yaw, 1.8, 0.7, 4);
      S.add(BOX, 0x1f2b36, x, y + 1.1, z, yaw, 1.6, 0.55, 2);
      break;
    }
    case 'carriage': {
      const col = [0xe0a13a, 0x2f6fa8, 0xc94f3a, 0xb9b4aa][v % 4];
      S.add(BOX, col, x, y + 2.2, z, yaw, 3.2, 3.2, 20);
      for (let k = -3; k <= 3; k++) { const [a, b] = at(k * 2.8, 1.62); S.add(BOX, 0x2a3742, a, y + 2.6, b, yaw, 0.06, 1, 1.6); const [c2, d2] = at(k * 2.8, -1.62); S.add(BOX, 0x2a3742, c2, y + 2.6, d2, yaw, 0.06, 1, 1.6); }
      S.add(BOX, 0x3f4449, x, y + 0.35, z, yaw, 2.6, 0.7, 19);
      break;
    }
    case 'platform': S.add(BOX, 0xbdb7ac, x, y + 0.3, z, yaw, p.hx * 2, 1.2, p.hz * 2); { const [_a, _b] = at(0, p.hx - 0.2); S.add(BOX, 0xffd23f, _a, y + 0.92, _b, yaw, 0.3, 0.04, p.hz * 2); } { for (const k of [-0.7, 0, 0.7]) { const [a, b] = at(k * p.hz, 0); S.add(CYL, 0x5d636b, a, y + 2.4, b, 0, 0.12, 4, 0.12); } const [a, b] = at(0, 0); S.add(BOX, 0x7a7f86, a, y + 4.4, b, yaw, p.hx * 2.2, 0.2, p.hz * 1.6); } break;
    case 'stall': {
      S.add(BOX, 0xefece6, x, y + 1, z, yaw, 3.6, 2, 3.6);
      S.add(PRISM, [0xd7263d, 0xffb000, 0x2f6bff, 0x06d6a0][v % 4], x, y + 2.1, z, yaw, 4.2, 1.3, 4.2);
      break;
    }
    case 'roadtrain': {
      { const [_a, _b] = at(15, 0); S.add(BOX, 0xd7263d, _a, y + 1.9, _b, yaw, 2.6, 3, 4); }
      { const [a, b] = at(15, 0); S.add(BOX, 0xd7263d, a, y + 1.9, b, yaw, 2.6, 3, 4); }
      for (const o of [6, -4, -14]) { const [a, b] = at(o, 0); S.add(BOX, [0xefece6, 0xb9b4aa, 0x9aa3ab][Math.abs(o) % 3], a, y + 2.1, b, yaw, 2.6, 3.2, 9.4); }
      break;
    }
    case 'lifeguard': for (const [a2, b2] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) S.add(BOX, 0xefece6, x + a2, y + 1.5, z + b2, 0, 0.15, 3, 0.15); S.add(BOX, 0xd7263d, x, y + 3.6, z, yaw, 2.6, 1.4, 2.6); S.add(PRISM, 0xffd23f, x, y + 4.3, z, yaw, 3, 1, 3); break;
    case 'castle': {
      S.add(BOX, 0xe7dcc4, x, y + 6, z, yaw, p.hx * 2, 12, p.hz * 2);
      for (const [a2, b2] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const [a, b] = at(b2 * p.hz, a2 * p.hx); S.add(CYL, 0xefece6, a, y + 9, b, 0, 2.6, 18, 2.6); S.add(CONE, [0x2f6bff, 0xd7263d][(a2 + 2) % 2], a, y + 20.5, b, 0, 3.2, 5, 3.2); }
      S.add(CONE, 0x2f6bff, x, y + 16, z, 0, 5, 8, 5);
      break;
    }
    case 'clocktower': S.add(BOX, 0xd9b48f, x, y + 14, z, yaw, 6, 28, 6); S.add(PRISM, 0x8c4a3a, x, y + 28, z, yaw, 6.6, 4, 6.6); { const [_a, _b] = at(3.05, 0); G.add(CYL, C.night ? 0xfff1c8 : 0xefece6, _a, y + 23, _b, 0, 1.6, 0.1, 1.6, Math.PI / 2); } { const [a, b] = at(3.05, 0); (C.night ? G : S).add(CYL, C.night ? 0xfff1c8 : 0xefece6, a, y + 23, b, yaw, 1.6, 0.1, 1.6, Math.PI / 2); } break;
    case 'pillar': S.add(CYL, 0xbdb7ac, x, y + 1.5, z, 0, p.hx, 3, p.hx); S.add(BOX, 0xffd23f, x, y + 0.5, z, 0, p.hx * 2.05, 0.3, p.hx * 2.05); break;
    case 'haybale': S.add(CYL16, 0xd9b45a, x, y + 0.9, z, yaw, 0.9, 1.6, 0.9, 0, Math.PI / 2); break;
    case 'cow': S.add(BOX, v % 2 ? 0x3a2a22 : 0xefece6, x, y + 0.9, z, yaw, 1, 0.9, 2); { const [_a, _b] = at(1.1, 0); S.add(BOX, 0x22272e, _a, y + 1.1, _b, yaw, 0.5, 0.5, 0.6); } { const [a, b] = at(1.2, 0); S.add(BOX, 0x22272e, a, y + 1.1, b, yaw, 0.55, 0.55, 0.6); } break;
    case 'windmill': S.add(CYL, 0x9aa3ab, x, y + 4, z, 0, 0.18, 8, 0.18); { const [a, b] = at(0.4, 0); for (let k = 0; k < 8; k++) S.add(BOX, 0xd9d4c7, a, y + 8, b, yaw, 0.15, 2.4, 0.04, 0, (k / 8) * Math.PI); { const [_a, _b] = at(-1.2, 0); S.add(BOX, 0x9aa3ab, _a, y + 8, _b, yaw, 0.05, 0.8, 1.6); } } break;
    case 'silo': S.add(CYL16, 0xc9cfd4, x, y + p.hy / 2, z, 0, p.hx, p.hy, p.hx); S.add(CONE, 0x9aa3ab, x, y + p.hy + 1.2, z, 0, p.hx, 2.4, p.hx); break;
    case 'chimney': S.add(CYL16, 0xb35a3c, x, y + 15, z, 0, 2, 30, 2); S.add(CYL16, 0xefece6, x, y + 27, z, 0, 2.05, 1.2, 2.05); S.add(BOX, 0x8c96a0, x + 6, y + 3, z, 0, 10, 6, 8); break;
    case 'stadium': {
      for (let k = 0; k < 3; k++) S.add(CYL16, [0xd9d4c7, 0xbfb9ad, 0x9fa6ad][k], x, y + 3 + k * 5, z, 0, 55 - k * 2, 6, 55 - k * 2);
      S.add(new THREE.TorusGeometry(52, 1.2, 6, 48), 0xefece6, x, y + 17, z, 0, 1, 1, 1, Math.PI / 2);
      for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + 0.7; S.add(CYL, 0x5d636b, x + Math.cos(a) * 58, y + 15, z + Math.sin(a) * 58, 0, 0.6, 30, 0.6); (C.night ? G : S).add(BOX, C.night ? 0xffffff : 0xe8edf0, x + Math.cos(a) * 58, y + 31, z + Math.sin(a) * 58, -a, 6, 3, 0.6); }
      break;
    }
    case 'tower:control': S.add(CYL16, 0xd9d4c7, x, y + 12, z, 0, 2.6, 24, 2.6); S.add(CYL16, 0x7f97ab, x, y + 26, z, 0, 5, 4, 5); S.add(CYL16, 0x5d636b, x, y + 28.4, z, 0, 5.4, 0.6, 5.4); break;
    case 'mesa': S.add(CYL, 0xb4532a, x, y + p.hy / 2, z, v, p.hx, p.hy, p.hx * 0.8); S.add(CYL, 0xc4683a, x, y + p.hy + 0.5, z, v, p.hx * 0.9, 1, p.hx * 0.72); break;
    case 'fountain': S.add(CYL16, 0xbdb7ac, x, y + 0.4, z, 0, 3, 0.8, 3); S.add(CYL16, 0x6fb4d6, x, y + 0.75, z, 0, 2.7, 0.1, 2.7); S.add(CYL, 0xbdb7ac, x, y + 1.6, z, 0, 0.4, 2.4, 0.4); break;
    case 'rock': case 'boulder': S.add(ICO, [0x8f8b84, 0x9a948a, 0x7f7a72][v % 3], x, y + p.hy * 0.4, z, v, p.hx, p.hy, p.hx * 0.85); break;
    case 'tree:round': {
      const h = p.hy;
      S.add(CYL, 0x6b4f3a, x, y + h * 0.3, z, 0, 0.22 + h * 0.02, h * 0.6, 0.22 + h * 0.02);
      const s1 = 1.4 + h * 0.22;
      S.add(ICO, leaf, x, y + h * 0.62, z, yaw, s1, s1 * 0.9, s1);
      S.add(ICO, leaf, x + 0.5, y + h * 0.85, z - 0.3, yaw + 1, s1 * 0.75, s1 * 0.7, s1 * 0.75);
      break;
    }
    case 'tree:gum': case 'tree:desert': {
      const h = p.hy * (p.kind === 'tree:gum' ? 1.4 : 1);
      S.add(CYL, 0xd8cfc0, x, y + h * 0.42, z, 0, 0.2, h * 0.84, 0.2);
      const lc = p.kind === 'tree:desert' ? 0x8a9a5a : [0x7d9a6a, 0x8aa77a, 0x6f8d5f][v % 3];
      for (let k = 0; k < 4; k++) { const a = k * 1.7 + yaw; S.add(ICO, lc, x + Math.cos(a) * 1.4, y + h * (0.72 + k * 0.07), z + Math.sin(a) * 1.4, a, 1.9, 0.9, 1.9); }
      break;
    }
    case 'tree:pine': case 'tree:snowpine': {
      const h = p.hy;
      S.add(CYL, 0x6b4f3a, x, y + 0.6, z, 0, 0.2, 1.2, 0.2);
      const c = [0x2f5e3a, 0x3a6b42][v % 2];
      S.add(CONE, c, x, y + h * 0.45 + 0.6, z, yaw, 1.9, h * 0.65, 1.9);
      S.add(CONE, c, x, y + h * 0.8 + 0.6, z, yaw, 1.3, h * 0.5, 1.3);
      if (p.kind === 'tree:snowpine') { S.add(CONE, 0xf3f6f8, x, y + h * 0.92 + 0.6, z, yaw, 0.9, h * 0.28, 0.9); S.add(CONE, 0xf3f6f8, x, y + h * 0.55 + 0.9, z, yaw, 1.6, h * 0.2, 1.6); }
      break;
    }
    case 'tree:palm': {
      const h = p.hy;
      for (let k = 0; k < 5; k++) S.add(CYL, 0x9c7b56, x + k * 0.08, y + (k + 0.5) * h / 5, z, 0, 0.25 - k * 0.02, h / 5 + 0.1, 0.25 - k * 0.02);
      for (let k = 0; k < 7; k++) { const a = k * 0.9 + yaw; S.add(BOX, 0x4f8f3e, x + 0.4 + Math.cos(a) * 1.6, y + h - 0.2, z + Math.sin(a) * 1.6, -a, 3.4, 0.12, 0.9, 0, 0.35); }
      break;
    }
    case 'tree:jungle': {
      const h = p.hy;
      S.add(CYL, 0x5a4532, x, y + h / 2, z, 0, 0.45, h, 0.45);
      for (let k = 0; k < 3; k++) { const a = k * 2.1 + yaw; S.add(ICO, C.leaves[(v + k) % C.leaves.length], x + Math.cos(a) * 2.2, y + h * (0.8 + (k % 2) * 0.12), z + Math.sin(a) * 2.2, a, 3.8, 2.3, 3.8); }
      break;
    }
    case 'bush': case 'fern': case 'spinifex': {
      const c = p.kind === 'spinifex' ? 0xa7a05a : p.kind === 'fern' ? 0x3f8a3a : leaf;
      S.add(ICO, c, x, y + 0.3, z, yaw, 1.1 + (v % 5) * 0.15, p.kind === 'fern' ? 0.8 : 0.7, 1.1 + (v % 4) * 0.15);
      break;
    }
    case 'snowbank': S.add(ICO1, 0xf3f6f8, x, y + 0.2, z, yaw, 3, 0.9, 1.3); break;
    case 'light': case 'floodlight': {
      const tall = p.kind === 'floodlight' ? 12 : 6;
      S.add(CYL, 0x5d636b, x, y + tall / 2, z, 0, 0.09, tall, 0.09);
      const [a, b] = at(1, 0);
      S.add(BOX, 0x5d636b, a, y + tall, b, yaw, 0.12, 0.12, 2);
      const [c2, d2] = at(1.9, 0);
      (C.night ? G : S).add(BOX, C.night ? 0xfff3c4 : 0xfdf6d8, c2, y + tall - 0.1, d2, yaw, 0.35, 0.12, 0.6);
      break;
    }
    case 'runwaylight': (C.night ? G : S).add(CYL, C.night ? [0x5ab4ff, 0xffffff][v % 2] : 0xd9d4c7, x, y + 0.2, z, 0, 0.15, 0.4, 0.15); break;
    case 'neonsign': { S.add(CYL, 0x22272e, x, y + 2.5, z, 0, 0.08, 5, 0.08); const neon = [0xff2bd6, 0x00e5ff, 0xffe600, 0x7cff4f][v % 4]; G.add(BOX, neon, x, y + 4.6, z, yaw, 2.4, 1, 0.12); break; }
    case 'billboard': { for (const o of [-3, 3]) { const [a, b] = at(0, o); S.add(CYL, 0x5d636b, a, y + 4, b, 0, 0.2, 8, 0.2); } (C.night ? G : S).add(BOX, [0xff2bd6, 0x00e5ff, 0xffb000, 0xff5a1f][v % 4], x, y + 9, z, yaw, 10, 4.5, 0.3); break; }
    case 'stringlight': G.add(BOX, 0xffe7b0, x, y + 4.2, z, yaw, 0.12, 0.12, 6); S.add(CYL, 0x22272e, x, y + 2.1, z, 0, 0.06, 4.2, 0.06); break;
    case 'trafficlight': S.add(CYL, 0x22272e, x, y + 2, z, 0, 0.1, 4, 0.1); S.add(BOX, 0x22272e, x, y + 4.3, z, yaw, 0.4, 1.1, 0.35); { const [_a, _b] = at(0.18, 0); G.add(BOX, [0xff3b3b, 0xffb000, 0x2fe06b][v % 3], _a, y + 4.3 + ((v % 3) - 1) * 0.32, _b, yaw, 0.22, 0.22, 0.05); } { const [a, b] = at(0.18, 0); G.add(BOX, [0xff3b3b, 0xffb000, 0x2fe06b][v % 3], a, y + 4.3 + (1 - (v % 3)) * 0.32, b, yaw, 0.22, 0.22, 0.05); } break;
    case 'busstop': S.add(BOX, 0x9fb4c4, x, y + 1.2, z, yaw, 3, 2.4, 0.05); S.add(BOX, 0x3f4449, x, y + 2.45, z, yaw, 3.2, 0.1, 1.4); break;
    case 'bench': S.add(BOX, 0x8c6a4a, x, y + 0.45, z, yaw, 1.8, 0.1, 0.5); { const [_a, _b] = at(-0.22, 0); S.add(BOX, 0x8c6a4a, _a, y + 0.75, _b, yaw, 1.8, 0.5, 0.08); } break;
    case 'bin': S.add(BOX, 0x2f5d3a, x, y + 0.5, z, yaw, 0.6, 1, 0.65); S.add(BOX, [0xc9302c, 0xe0b419, 0x2f6fb5][v % 3], x, y + 1.04, z, yaw, 0.64, 0.09, 0.7); break;
    case 'letterbox': S.add(BOX, 0xb9b3a6, x, y + 0.5, z, yaw, 0.25, 1, 0.25); S.add(BOX, [0xc9302c, 0x2f4f5f, 0xe7dcc4][v % 3], x, y + 1.1, z, yaw, 0.45, 0.32, 0.5); break;
    case 'crate': S.add(BOX, 0x9c7b56, x, y + 0.4, z, yaw + v, 0.8, 0.8, 0.8); break;
    case 'cone': S.add(CONE, 0xff6a1f, x, y + 0.35, z, 0, 0.25, 0.7, 0.25); break;
    case 'bollard': S.add(CYL, 0xffd23f, x, y + 0.5, z, 0, 0.15, 1, 0.15); break;
    case 'fence': for (let k = -1; k <= 1; k++) { const [a, b] = at(0, k * 1.4); S.add(BOX, 0x8c969e, a, y + 0.6, b, yaw, 0.08, 1.2, 0.08); } S.add(BOX, 0xbfc6cc, x, y + 0.7, z, yaw + Math.PI / 2, 3, 1, 0.03); break;
    case 'guardrail': S.add(BOX, 0xbfc6cc, x, y + 0.55, z, yaw + Math.PI / 2, 4, 0.3, 0.08); S.add(BOX, 0x8c969e, x, y + 0.3, z, 0, 0.12, 0.6, 0.12); break;
    case 'marker': case 'snowpole': S.add(CYL, p.kind === 'snowpole' ? 0xff5a1f : 0xefece6, x, y + 0.8, z, 0, 0.06, 1.6, 0.06); S.add(BOX, 0xff3b3b, x, y + 1.4, z, yaw, 0.1, 0.18, 0.1); break;
    case 'sign': S.add(CYL, 0x8c969e, x, y + 1.2, z, 0, 0.06, 2.4, 0.06); S.add(BOX, [0xffd23f, 0x2f8f4a, 0xefece6][v % 3], x, y + 2.3, z, yaw, 1, 0.8, 0.06); break;
    case 'trolleybay': S.add(BOX, 0x9aa3ab, x, y + 0.6, z, yaw, 0.1, 1.2, 5); S.add(BOX, 0x9aa3ab, x, y + 1.2, z, yaw, 1.6, 0.1, 5); break;
    case 'pallets': for (let k = 0; k < 1 + (v % 3); k++) S.add(BOX, 0xb08a5a, x, y + 0.2 + k * 0.4, z, yaw, 1.2, 0.3, 1.2); break;
    case 'bikerack': S.add(BOX, 0x9aa3ab, x, y + 0.45, z, yaw, 0.08, 0.9, 3); break;
    case 'queue': for (let k = -2; k <= 2; k++) { const [a, b] = at(k * 2, 0); S.add(CYL, 0xbfc6cc, a, y + 0.5, b, 0, 0.05, 1, 0.05); } S.add(BOX, 0xd7263d, x, y + 0.95, z, yaw, 0.06, 0.06, 10); break;
    case 'balloon': S.add(CYL, 0xefece6, x, y + 1.5, z, 0, 0.01, 3, 0.01); S.add(ICO1, [0xff6f61, 0xffd166, 0x06d6a0, 0x4cc9f0][v % 4], x, y + 3.3, z, 0, 0.5, 0.6, 0.5); break;
    case 'shelter': for (const [a2, b2] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const [a, b] = at(b2 * 2.5, a2 * 2.5); S.add(CYL, 0x8c6a4a, a, y + 1.3, b, 0, 0.12, 2.6, 0.12); } S.add(PRISM, 0x8c4a3a, x, y + 2.6, z, yaw, 6.4, 1.4, 6.4); S.add(BOX, 0x8c6a4a, x, y + 0.75, z, yaw, 1.2, 0.1, 3.2); break;
    case 'playground': S.add(BOX, 0xd9c08a, x, y + 0.03, z, yaw, 10, 0.06, 10); S.add(BOX, 0xd7263d, x, y + 1.5, z, yaw, 2, 3, 2); { const [_a, _b] = at(2.2, 0); S.add(BOX, 0xffd23f, _a, y + 1.2, _b, yaw, 1, 0.1, 3, 0.6); } { const [a, b] = at(2.4, 0); S.add(BOX, 0xffd23f, a, y + 1.4, b, yaw, 0.9, 0.1, 3, 0.6); } for (const o of [-3.5, -2]) { const [a, b] = at(-2.5, o); S.add(BOX, 0x2f6bff, a, y + 1.25, b, yaw, 0.1, 2.5, 0.1); } break;
    case 'plaza': S.add(BOX, 0xd3cdc1, x, y + 0.03, z, yaw, 20, 0.06, 20); S.add(CYL16, 0xbdb7ac, x, y + 0.5, z, 0, 3.5, 1, 3.5); S.add(BOX, 0x7f97ab, x, y + 2.5, z, yaw, 1, 4, 1); break;
    case 'lookout': S.add(BOX, 0x8c6a4a, x, y + 0.6, z, yaw, 8, 0.2, 6); { const [_a, _b] = at(3, 0); S.add(BOX, 0x5d636b, _a, y + 1.1, _b, yaw, 8, 1, 0.08); } break;
    case 'waterfall': S.add(BOX, 0x7f7a72, x, y + 10, z, yaw, 12, 20, 4); { const [_a, _b] = at(2.1, 0); S.add(BOX, 0xd9eef6, _a, y + 10, _b, yaw, 4, 20, 0.2); } { const [a, b] = at(2.1, 0); S.add(BOX, 0xd9eef6, a, y + 10, b, yaw, 4, 20, 0.3); } break;
    case 'oval': S.add(CYL16, 0x6fae4a, x, y + 0.04, z, 0, 30, 0.08, 22); S.add(new THREE.TorusGeometry(1, 0.012, 4, 48), 0xefece6, x, y + 0.1, z, 0, 28, 20, 28, Math.PI / 2); break;
    case 'footbridge': for (const o of [-1, 1]) { const [a, b] = at(o * 18, 0); S.add(BOX, 0xbdb7ac, a, y + 3.5, b, yaw, 3, 7, 3); } S.add(BOX, 0x9aa3ab, x, y + 7.2, z, yaw, 3, 0.4, 40); break;
    case 'crane': {
      const c = 0xff6a1f;
      for (const [a2, b2] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const [a, b] = at(b2 * 5, a2 * 5); S.add(BOX, c, a, y + 14, b, yaw, 0.6, 28, 0.6); }
      S.add(BOX, c, x, y + 28, z, yaw, 12, 2, 12);
      const [a, b] = at(18, 0); S.add(BOX, c, a, y + 29, b, yaw, 2, 1.6, 44);
      S.add(BOX, 0x22272e, x, y + 30.5, z, yaw, 4, 3, 5);
      break;
    }
    case 'ferris': {
      S.add(BOX, 0xbfc6cc, x, y + 10, z, yaw, 0.6, 20, 6, 0.0, 0);
      S.add(TORUS, 0xefece6, x, y + 20, z, yaw, 18, 18, 18);
      for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; const [cx2, cz2] = at(0, Math.cos(a) * 18); S.add(BOX, [0xff6f61, 0xffd166, 0x06d6a0, 0x4cc9f0][k % 4], cx2, y + 20 + Math.sin(a) * 18, cz2, yaw, 1.6, 1.6, 1.6); { const [_a, _b] = at(0, Math.cos(a) * 9); S.add(BOX, 0xbfc6cc, _a, y + 20 + Math.sin(a) * 9, _b, yaw, 0.15, 18, 0.15, 0, a + Math.PI / 2); } }
      break;
    }
    case 'coaster': {
      for (let k = 0; k < 16; k++) {
        const t = k / 16, a = t * Math.PI * 2;
        const hh = 6 + Math.sin(a * 2) * 5 + 4;
        const [px, pz] = at(Math.sin(a) * p.hz, Math.cos(a) * p.hx);
        S.add(CYL, 0x9aa3ab, px, y + hh / 2, pz, 0, 0.2, hh, 0.2);
        S.add(BOX, 0xd7263d, px, y + hh, pz, yaw + a, 0.8, 0.3, 6.5);
      }
      break;
    }
    case 'plane': {
      S.add(CYL16, 0xefece6, x, y + 3, z, yaw, 2, 30, 2, Math.PI / 2);
      S.add(BOX, 0xd9d4c7, x, y + 2.6, z, yaw, 30, 0.4, 5);
      { const [a, b] = at(-13, 0); S.add(BOX, 0x2f6fa8, a, y + 6, b, yaw, 0.4, 6, 4); S.add(BOX, 0xd9d4c7, a, y + 3.4, b, yaw, 10, 0.3, 2.4); }
      break;
    }
    case 'ferry': S.add(BOX, 0xefece6, x, y + 1.2, z, yaw, 7, 2.4, 26); S.add(BOX, 0x2f6fa8, x, y + 3.2, z, yaw, 6, 1.8, 14); S.add(BOX, 0xffd23f, x, y + 0.3, z, yaw, 7.2, 0.4, 26.2); break;
    case 'chairlift': for (let k = -2; k <= 2; k++) { const [a, b] = at(k * 30, 0); const gy = C.hAt(a, b); S.add(CYL, 0x5d636b, a, gy + 6, b, 0, 0.3, 12, 0.3); S.add(BOX, 0x5d636b, a, gy + 12, b, yaw, 4, 0.3, 0.3); } { const [_a, _b] = at(0, 1.8); S.add(BOX, 0x22272e, _a, y + 11.5, _b, yaw, 0.05, 0.05, 120); } break;
    case 'ride': S.add(CYL16, [0xff6f61, 0x4cc9f0][v % 2], x, y + 1, z, 0, 5, 2, 5); S.add(CONE, 0xffd166, x, y + 4, z, 0, 5.5, 3, 5.5); break;
    default: S.add(BOX, 0x9aa3ab, x, y + 0.5, z, yaw, 0.6, 1, 0.6);
  }
}

// ─────────────────────────────────── the world ───────────────────────────
export interface WorldHandles {
  gates: THREE.Group[];
  obstacles: THREE.Object3D[];
  rain: THREE.LineSegments | null;
  water: THREE.Mesh[];
  look: Look;
}

export function buildWorld(scene: THREE.Scene, track: TrackGeometry, quality: 'low' | 'medium' | 'high'): WorldHandles {
  const def = track.def;
  const kit = LOCATIONS[def.location] ?? LOCATIONS.suburbs;
  const pal = kit.palette;
  const look = makeLook(track);
  const T = track.terrain;
  const hAt = (x: number, z: number) => heightAt(T, x, z);
  const S = track.samples;
  const accent = new THREE.Color(def.accent);
  const flat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });

  // ── terrain ──
  {
    const n = T.n;
    const pos = new Float32Array(n * n * 3);
    const col = new Float32Array(n * n * 3);
    const cA = new THREE.Color(pal.grassA), cB = new THREE.Color(pal.grassB), cD = new THREE.Color(pal.grassDry);
    const cDirt = new THREE.Color(pal.dirt), cRock = new THREE.Color(0x8f8b84), cMud = new THREE.Color(0x6f6247), cSand = new THREE.Color(0xd8c690);
    const snowy = def.location === 'alpine';
    const tmp = new THREE.Color();
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const x = T.origin + i * T.cell, z = T.origin + j * T.cell;
        const y = T.heights[k];
        pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
        const hx = T.heights[j * n + Math.min(n - 1, i + 1)] - T.heights[j * n + Math.max(0, i - 1)];
        const hz = T.heights[Math.min(n - 1, j + 1) * n + i] - T.heights[Math.max(0, j - 1) * n + i];
        const slope = Math.sqrt(hx * hx + hz * hz) / (2 * T.cell);
        tmp.copy(cA).lerp(cB, vnoise(x / 38, z / 38, 11)).lerp(cD, Math.max(0, vnoise(x / 70, z / 70, 5) - 0.55) * 1.6);
        tmp.multiplyScalar(0.92 + vnoise(x / 9, z / 9, 23) * 0.14);
        if (slope > 0.35) tmp.lerp(snowy ? cRock : cDirt, Math.min(1, (slope - 0.35) * 2.2));
        if (slope > 0.8) tmp.lerp(cRock, Math.min(1, (slope - 0.8) * 2));
        if (T.waterLevel > -1e8) {
          if (y < T.waterLevel + 1.2) tmp.lerp(cSand, 0.75);
          if (y < T.waterLevel - 0.2) tmp.copy(cMud);
        }
        col[k * 3] = tmp.r; col[k * 3 + 1] = tmp.g; col[k * 3 + 2] = tmp.b;
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const idx: number[] = [];
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) { const a = j * n + i, b = a + 1, c = a + n + 1, d = a + n; idx.push(a, c, b, a, d, c); }
    g.setIndex(idx);
    g.computeVertexNormals();
    const ground = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
    ground.receiveShadow = true;
    scene.add(ground);
  }

  // ── water ──
  const water: THREE.Mesh[] = [];
  for (const [x0, z0, x1, z1] of def.water) {
    const pad = Math.min(14, (x1 - x0) * 0.4);
    const w = new THREE.Mesh(
      new THREE.PlaneGeometry(x1 - x0 + pad * 2, z1 - z0 + pad * 2).rotateX(-Math.PI / 2),
      new THREE.MeshPhongMaterial({ color: look.night ? 0x1a3a52 : def.location === 'beach' ? 0x2f9fc0 : 0x3a8fb0, shininess: 90, specular: 0x9fd4e8, transparent: true, opacity: 0.9 }),
    );
    w.position.set((x0 + x1) / 2, T.waterLevel, (z0 + z1) / 2);
    w.receiveShadow = true;
    scene.add(w);
    water.push(w);
  }

  // ── road (+ branches) ──
  const roadTex = roadTexture(track.roadType, def.accent);
  const wet = look.rain;
  const roadMat = wet ? new THREE.MeshPhongMaterial({ map: roadTex, color: 0xb8bcc2, shininess: 70, specular: 0x3a4048 }) : new THREE.MeshLambertMaterial({ map: roadTex });
  const roadY = (s: Sample, lat: number) => s.y - Math.sin(s.bank) * lat + 0.02;
  const roadStrip = (list: Sample[]) => {
    const g = strip(list, (s) => -s.w / 2, (s) => s.w / 2, roadY, (s) => s.gap, 12);
    const m = new THREE.Mesh(g, roadMat);
    m.receiveShadow = true;
    scene.add(m);
  };
  roadStrip(S);
  for (const B of track.branches) roadStrip(B);

  // kerbs on bends
  const heading = S.map((s) => Math.atan2(s.fx, s.fz));
  const curv = S.map((_, i) => { let d = heading[Math.min(S.length - 1, i + 3)] - heading[Math.max(0, i - 3)]; d = Math.atan2(Math.sin(d), Math.cos(d)); return d / 12; });
  const kerbTex = canvasTex(64, 128, (c) => { c.fillStyle = '#f3f1ec'; c.fillRect(0, 0, 64, 128); c.fillStyle = def.accent; c.fillRect(0, 0, 64, 64); c.fillStyle = 'rgba(0,0,0,0.12)'; c.fillRect(0, 60, 64, 4); c.fillRect(0, 124, 64, 4); }, true);
  const kerbMat = new THREE.MeshLambertMaterial({ map: kerbTex, polygonOffset: true, polygonOffsetFactor: -1 });
  if (track.roadType !== 'dirt' && track.roadType !== 'redDirt' && track.roadType !== 'snow')
    for (const side of [-1, 1]) {
      const g = strip(S, (s) => side * (s.w / 2 - 0.6), (s) => side * (s.w / 2 + 0.9), (s, lat, x, z) => Math.max(roadY(s, lat), hAt(x, z) + 0.05) + 0.03, (s, i) => s.gap || s.lift > 0.05 || !(Math.abs(curv[i]) > 0.012 && Math.sign(curv[i]) === -side), 2);
      const m = new THREE.Mesh(g, kerbMat); m.receiveShadow = true; scene.add(m);
    }

  // footpaths in built-up places
  const urban = ['suburbs', 'cbd', 'beach', 'countrytown', 'campus', 'neon', 'laneways', 'stadium'].includes(def.location);
  if (urban) {
    const pathMat = new THREE.MeshLambertMaterial({ color: def.location === 'neon' ? 0x3a4250 : 0xd3cdc1, polygonOffset: true, polygonOffsetFactor: -1 });
    for (const side of [-1, 1]) {
      const g = strip(S, (s) => side * (s.w / 2 + (def.location === 'laneways' ? 0.4 : 3.2)), (s) => side * (s.w / 2 + (def.location === 'laneways' ? 2 : 5.2)), (_s, _l, x, z) => hAt(x, z) + 0.06, (s, i) => s.gap || s.lift > 0.05 || i % 60 > 54, 4);
      const m = new THREE.Mesh(g, pathMat); m.receiveShadow = true; scene.add(m);
    }
  }

  // hazards
  for (const hz of track.hazards) {
    const i0 = Math.max(0, Math.round(hz.s0 / 2)), i1 = Math.min(S.length - 1, Math.round(hz.s1 / 2));
    const seg = S.slice(i0, i1 + 1);
    if (seg.length < 2) continue;
    const g = strip(seg, (s) => -s.w / 2 - 0.4, (s) => s.w / 2 + 0.4, (s, lat) => roadY(s, lat) + 0.025, (s) => s.gap, 8);
    const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: hazardTexture(hz.type), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    m.receiveShadow = true;
    scene.add(m);
  }

  // raised sides + jump end caps
  const struct = new Builder(true);
  for (let i = 0; i < S.length - 1; i++) {
    const a = S[i], b = S[i + 1];
    if (a.gap || (a.lift < 0.05 && b.lift < 0.05)) continue;
    const ea = edgePoints(a), eb = edgePoints(b);
    for (const side of [-1, 1]) {
      const ax = side < 0 ? ea.lx : ea.rx, ay = side < 0 ? ea.ly : ea.ry, az = side < 0 ? ea.lz : ea.rz;
      const bx = side < 0 ? eb.lx : eb.rx, by = side < 0 ? eb.ly : eb.ry, bz = side < 0 ? eb.lz : eb.rz;
      const len = Math.hypot(bx - ax, bz - az);
      const top = (ay + by) / 2, bottom = Math.min(hAt(ax, az), hAt(bx, bz)) - 1;
      struct.add(BOX, 0xbdb7ac, (ax + bx) / 2, (top + bottom) / 2, (az + bz) / 2, Math.atan2(bx - ax, bz - az), 0.4, top - bottom + 0.05, len + 0.05);
      struct.add(BOX, i % 4 < 2 ? accent.getHex() : 0xffffff, (ax + bx) / 2, top + 0.08, (az + bz) / 2, Math.atan2(bx - ax, bz - az), 0.45, 0.16, len + 0.05);
    }
    if (a.lift > 3 && i % 10 === 0) struct.add(BOX, 0xa9a49a, a.x, (a.y + hAt(a.x, a.z)) / 2 - 0.5, a.z, Math.atan2(a.fx, a.fz), a.w * 0.5, a.y - hAt(a.x, a.z) + 1, 1.2);
  }
  for (let i = 1; i < S.length - 1; i++) if (S[i].gap !== S[i - 1].gap) { const s = S[i]; const bottom = Math.min(hAt(s.x, s.z), T.waterLevel > -1e8 ? T.waterLevel : 1e9) - 3; struct.add(BOX, 0xbdb7ac, s.x, (s.y + bottom) / 2, s.z, Math.atan2(s.fx, s.fz), s.w + 0.8, s.y - bottom, 0.5); }
  const sm = struct.build(flat);
  if (sm) { sm.castShadow = true; sm.receiveShadow = true; scene.add(sm); }

  // ── scenery ──
  const solid = new Builder(true), glow = new Builder();
  const ctx: Ctx = { solid, glow, night: look.night, walls: pal.walls, roofs: pal.roofs, leaves: pal.leaves, accent: accent.getHex(), hAt };
  // small cosmetic props are thinned on lower quality settings
  const keep = quality === 'high' ? 1 : quality === 'medium' ? 0.55 : 0.25;
  const cosmetic = new Set(['bush', 'fern', 'spinifex', 'snowbank', 'cow', 'rock', 'balloon', 'crate', 'pallets', 'cone', 'bollard', 'marker', 'snowpole', 'runwaylight']);
  let ci = 0;
  for (const p of track.props) {
    if (cosmetic.has(p.kind) && !p.solid) { ci++; if ((ci * 0.6180339887) % 1 > keep) continue; }
    addProp(p, ctx);
  }
  const sceneryMesh = solid.build(flat);
  if (sceneryMesh) { sceneryMesh.castShadow = true; sceneryMesh.receiveShadow = true; scene.add(sceneryMesh); }
  const glowMesh = glow.build(glowMat);
  if (glowMesh) scene.add(glowMesh);

  // night: pools of light under street lights + headlight-lit road
  if (look.night) {
    const poolTex = canvasTex(64, 64, (c) => { const g = c.createRadialGradient(32, 32, 2, 32, 32, 32); g.addColorStop(0, 'rgba(255,220,150,0.55)'); g.addColorStop(1, 'rgba(255,220,150,0)'); c.fillStyle = g; c.fillRect(0, 0, 64, 64); });
    const poolMat = new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3 });
    const pools = track.props.filter((p) => p.kind === 'light' || p.kind === 'floodlight' || p.kind === 'neonsign').slice(0, 220);
    const inst = new THREE.InstancedMesh(new THREE.PlaneGeometry(12, 12).rotateX(-Math.PI / 2), poolMat, Math.max(1, pools.length));
    const m4 = new THREE.Matrix4();
    pools.forEach((p, i) => { m4.makeTranslation(p.x + Math.sin(p.yaw) * 2.5, hAt(p.x, p.z) + 0.12, p.z + Math.cos(p.yaw) * 2.5); inst.setMatrixAt(i, m4); });
    inst.count = pools.length;
    scene.add(inst);
  }

  // grass tufts (skip in snow/desert/city)
  if (!['alpine', 'cbd', 'neon', 'carpark', 'outback', 'airport'].includes(def.location) && quality !== 'low') {
    const tuft = new THREE.ConeGeometry(0.32, 0.32, 5);
    tuft.translate(0, 0.12, 0);
    const count = 4000;
    const inst = new THREE.InstancedMesh(tuft, new THREE.MeshLambertMaterial({ color: 0xffffff }), count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const base = new THREE.Color(pal.grassA).multiplyScalar(0.72);
    const tr = rng(def.scenerySeed ^ 0x2222);
    let placed = 0;
    for (let k = 0; k < count * 3 && placed < count; k++) {
      const s = S[Math.floor(tr() * S.length)];
      if (s.gap || s.lift > 0.05) continue;
      const side = tr() < 0.5 ? -1 : 1;
      const lat = side * (s.w / 2 + 0.8 + tr() * 14);
      if (urban && Math.abs(lat) > s.w / 2 + 3 && Math.abs(lat) < s.w / 2 + 5.5) continue;
      const x = s.x + s.rx * lat + (tr() - 0.5) * 2, z = s.z + s.rz * lat + (tr() - 0.5) * 2;
      const y = hAt(x, z);
      if (T.waterLevel > -1e8 && y < T.waterLevel + 0.6) continue;
      const sc = 0.7 + tr() * 0.9;
      q.setFromAxisAngle(up, tr() * 6);
      m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sc, sc * (0.6 + tr() * 0.6), sc));
      inst.setMatrixAt(placed, m);
      inst.setColorAt(placed, base.clone().multiplyScalar(0.85 + tr() * 0.35));
      placed++;
    }
    inst.count = placed;
    scene.add(inst);
  }

  // horizon hills
  const hills = new Builder();
  const hr = rng(def.scenerySeed ^ 0x77);
  const hillCol = def.location === 'alpine' ? [0xe6ecf1, 0xd5dde4] : def.location === 'outback' ? [0xb4643a, 0xc4784a] : def.location === 'neon' ? [0x161c2c, 0x1c2436] : [0x86a674, 0x93b283];
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    const R = def.extent + 140 + hr() * 120;
    const s = 70 + hr() * 90;
    const big = def.location === 'mountain' || def.location === 'alpine' ? 2 : 1;
    hills.add(ICO1, hillCol[i % 2], Math.cos(a) * R, -6, Math.sin(a) * R, hr() * 6, s, (30 + hr() * 55) * big, s);
    if (def.location === 'cbd' || def.location === 'neon') hills.add(BOX, def.location === 'neon' ? 0x10141f : 0x8a9aa8, Math.cos(a) * (R - 40), 30, Math.sin(a) * (R - 40), a, 30 + hr() * 30, 60 + hr() * 120, 30);
  }
  const hm = hills.build(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  if (hm) scene.add(hm);

  // ── gates ──
  const gates: THREE.Group[] = [];
  track.gates.forEach((g, i) => {
    const grp = new THREE.Group();
    const isStart = i === 0, isFinish = i === track.gates.length - 1;
    const mat = new THREE.MeshLambertMaterial({ color: isStart || isFinish ? 0x22272e : accent, flatShading: true });
    const hw = g.halfWidth;
    // posts run well below the road so they never show a floating bottom on slopes, banks or embankments
    for (const sd of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.55, 20, 0.55), mat);
      post.position.set(sd * -hw, 6.6 - 10, 0);
      grp.add(post);
    }
    const label = isStart ? 'START' : isFinish ? 'FINISH' : `${i}`;
    const tex = canvasTex(512, 64, (c) => {
      if (isStart || isFinish) {
        for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) { c.fillStyle = (x + y) % 2 ? '#111' : '#fff'; c.fillRect(x * 16, y * 16, 16, 16); }
        c.fillStyle = '#111'; c.fillRect(176, 8, 160, 48); c.fillStyle = '#fff';
      } else { c.fillStyle = '#fff'; c.fillRect(0, 0, 512, 64); c.fillStyle = '#111'; }
      c.font = 'bold 40px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(label, 256, 34);
    });
    const banner = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.55, 1.2, 0.3), [mat, mat, mat, mat, new THREE.MeshBasicMaterial({ map: tex }), new THREE.MeshBasicMaterial({ map: tex })]);
    banner.position.set(0, 6.0, 0);
    grp.add(banner);
    const lineTex = isStart || isFinish ? canvasTex(256, 32, (c) => { for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) { c.fillStyle = (x + y) % 2 ? '#111' : '#fff'; c.fillRect(x * 16, y * 16, 16, 16); } }) : null;
    const line = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2 - 4, isStart || isFinish ? 1.4 : 0.6).rotateX(-Math.PI / 2),
      lineTex ? new THREE.MeshLambertMaterial({ map: lineTex, polygonOffset: true, polygonOffsetFactor: -2 }) : new THREE.MeshBasicMaterial({ color: accent, polygonOffset: true, polygonOffsetFactor: -2 }));
    // lay the line on the road: follow its banking and slope
    const gi = Math.min(S.length - 2, Math.max(1, Math.round(g.s / 2)));
    const slope = Math.atan2(S[gi + 1].y - S[gi - 1].y, S[gi + 1].s - S[gi - 1].s);
    line.rotation.set(-slope, 0, S[gi].bank ?? 0); // positive bank raises the left edge (local +x)
    line.position.y = 0.09;
    grp.add(line);
    grp.position.set(g.x, g.y, g.z);
    grp.rotation.y = Math.atan2(g.fx, g.fz);
    grp.traverse((o) => { o.castShadow = true; });
    scene.add(grp);
    gates.push(grp);
  });

  // boost pads
  const chevron = canvasTex(128, 256, (c) => { c.fillStyle = '#1d232b'; c.fillRect(0, 0, 128, 256); c.strokeStyle = def.accent; c.lineWidth = 18; for (let k = 0; k < 3; k++) { const y = 200 - k * 70; c.beginPath(); c.moveTo(18, y); c.lineTo(64, y - 46); c.lineTo(110, y); c.stroke(); } });
  for (const b of track.boosts) {
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(b.width, b.length).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: chevron, polygonOffset: true, polygonOffsetFactor: -2 }));
    const smp = S[Math.min(S.length - 1, Math.round((b.s + b.length / 2) / 2))];
    pad.position.set(b.x + b.fx * b.length / 2, smp.y + 0.06, b.z + b.fz * b.length / 2);
    pad.rotation.y = Math.atan2(b.fx, b.fz) + Math.PI; // chevrons point the way you drive
    scene.add(pad);
  }

  // ── moving obstacles (posed every frame from the sim) ──
  const obstacles: THREE.Object3D[] = [];
  const stripeTex = canvasTex(256, 32, (c) => { for (let x = 0; x < 8; x++) { c.fillStyle = x % 2 ? '#f3f1ec' : '#d7263d'; c.fillRect(x * 32, 0, 32, 32); } });
  for (const o of track.obstacles) {
    const hw = o.w / 2;
    const yaw = Math.atan2(o.fx, o.fz);
    const toWorld = (lx: number, lz: number) => new THREE.Vector3(o.x + Math.cos(yaw) * lx + Math.sin(yaw) * lz, o.y, o.z - Math.sin(yaw) * lx + Math.cos(yaw) * lz);
    let mesh: THREE.Object3D;
    if (o.type === 'boomGate') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(o.w + 1.2, 0.24, 0.24), new THREE.MeshLambertMaterial({ map: stripeTex }));
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.4, 0.6), new THREE.MeshLambertMaterial({ color: 0xffd23f }));
      post.position.copy(toWorld(-(hw + 0.6), 0)).setY(o.y + 0.7);
      scene.add(post);
    } else if (o.type === 'slidingGate') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(o.w + 0.6, 1.8, 0.2), new THREE.MeshLambertMaterial({ color: 0x9aa3ab, transparent: true, opacity: 0.85 }));
    } else if (o.type === 'train') {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(68, 3.6, 3.2), new THREE.MeshLambertMaterial({ color: [0xe0a13a, 0x2f6fa8, 0xc94f3a][track.obstacles.indexOf(o) % 3] }));
      grp.add(body);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(68.2, 0.4, 3.3), new THREE.MeshLambertMaterial({ color: 0xf3f1ec }));
      stripe.position.y = 0.6; grp.add(stripe);
      mesh = grp;
      // rails across the road
      for (const off of [-0.75, 0.75]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(o.w + 60, 0.12, 0.12), new THREE.MeshLambertMaterial({ color: 0x8c969e }));
        rail.position.copy(toWorld(0, off)).setY(o.y + 0.08);
        rail.rotation.y = yaw;
        scene.add(rail);
      }
      for (const sd of [-1, 1]) {
        const sign = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 0.1), new THREE.MeshLambertMaterial({ color: 0xf3f1ec }));
        sign.position.copy(toWorld(sd * (hw + 1.5), -4)).setY(o.y + 2.6);
        sign.rotation.set(0, yaw, Math.PI / 4);
        scene.add(sign);
      }
    } else {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.4, 0.16), new THREE.MeshLambertMaterial({ color: [0xffd23f, 0xff2bd6, 0x00e5ff][track.obstacles.indexOf(o) % 3] }));
      const gantry = new THREE.Mesh(new THREE.BoxGeometry(o.w + 1, 0.3, 0.3), new THREE.MeshLambertMaterial({ color: 0x5d636b }));
      gantry.position.copy(toWorld(0, 0)).setY(o.y + 4.6);
      gantry.rotation.y = yaw;
      scene.add(gantry);
      for (const sd of [-1, 1]) { const pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4.6, 0.3), new THREE.MeshLambertMaterial({ color: 0x5d636b })); pole.position.copy(toWorld(sd * (hw + 0.5), 0)).setY(o.y + 2.3); scene.add(pole); }
    }
    mesh.traverse((m) => { m.castShadow = true; });
    scene.add(mesh);
    obstacles.push(mesh);
  }

  // ── rain ──
  let rain: THREE.LineSegments | null = null;
  if (look.rain) {
    const N = quality === 'low' ? 800 : 2200;
    const pos = new Float32Array(N * 6);
    for (let i = 0; i < N; i++) {
      const x = (Math.random() - 0.5) * 80, y = Math.random() * 40, z = (Math.random() - 0.5) * 80;
      pos.set([x, y, z, x + 0.1, y - 0.9, z], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xc9d3dc, transparent: true, opacity: 0.45 }));
    rain.frustumCulled = false;
    scene.add(rain);
  }

  return { gates, obstacles, rain, water, look };
}
