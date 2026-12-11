/**
 * Three.js renderer: builds the scene from TrackGeometry and draws the car
 * interpolated between physics ticks. Everything here is cosmetic — it never
 * feeds back into the sim.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rng } from '../sim/dmath';
import type { Q4, V3, WheelView } from '../sim/sim';
import { WHEEL_POS } from '../sim/sim';
import type { TrackGeometry } from '../sim/track';
import { Builder, buildWorld, ICO1, makeLook, type Look } from './world';
import type { Settings } from './settings';

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void, repeat = false): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return t;
}

// ── effects ──────────────────────────────────────────────────────────────
class SkidMarks {
  mesh: THREE.Mesh;
  private max = 1600;
  private pos: Float32Array;
  private alpha: Float32Array;
  private head = 0;
  private last: (THREE.Vector3 | null)[] = [null, null];
  constructor(scene: THREE.Scene) {
    this.pos = new Float32Array(this.max * 6 * 3);
    this.alpha = new Float32Array(this.max * 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('a', new THREE.BufferAttribute(this.alpha, 1));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
      vertexShader: 'attribute float a; varying float vA; void main(){ vA=a; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader: 'varying float vA; void main(){ gl_FragColor=vec4(0.08,0.08,0.09,vA*0.55);}',
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }
  clear() { this.alpha.fill(0); this.last = [null, null]; (this.mesh.geometry.attributes.a as THREE.BufferAttribute).needsUpdate = true; }
  add(i: number, p: THREE.Vector3 | null, side: THREE.Vector3, strength: number) {
    const prev = this.last[i];
    this.last[i] = p ? p.clone() : null;
    if (!p || !prev || prev.distanceToSquared(p) < 0.04 || prev.distanceToSquared(p) > 9) return;
    const w = 0.14;
    const k = this.head % this.max;
    const P = [
      prev.x - side.x * w, prev.y, prev.z - side.z * w, prev.x + side.x * w, prev.y, prev.z + side.z * w, p.x - side.x * w, p.y, p.z - side.z * w,
      prev.x + side.x * w, prev.y, prev.z + side.z * w, p.x + side.x * w, p.y, p.z + side.z * w, p.x - side.x * w, p.y, p.z - side.z * w,
    ];
    this.pos.set(P, k * 18);
    for (let j = 0; j < 6; j++) this.alpha[k * 6 + j] = strength;
    this.head++;
    const g = this.mesh.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.a as THREE.BufferAttribute).needsUpdate = true;
  }
}

class Smoke {
  points: THREE.Points;
  private n = 160;
  private pos: Float32Array;
  private vel: Float32Array;
  private life: Float32Array;
  private size: Float32Array;
  private i = 0;
  constructor(scene: THREE.Scene) {
    this.pos = new Float32Array(this.n * 3);
    this.vel = new Float32Array(this.n * 3);
    this.life = new Float32Array(this.n);
    this.size = new Float32Array(this.n);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('life', new THREE.BufferAttribute(this.life, 1));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 600 } },
      vertexShader: 'attribute float life; attribute float size; uniform float scale; varying float vL; void main(){ vL=life; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_PointSize = size*scale/-mv.z; gl_Position=projectionMatrix*mv; }',
      fragmentShader: 'varying float vL; void main(){ vec2 c=gl_PointCoord-0.5; float d=dot(c,c); if(d>0.25) discard; gl_FragColor=vec4(0.93,0.93,0.92,(0.25-d)*1.6*vL); }',
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }
  emit(p: THREE.Vector3, v: THREE.Vector3) {
    const k = this.i++ % this.n;
    this.pos[k * 3] = p.x; this.pos[k * 3 + 1] = p.y + 0.2; this.pos[k * 3 + 2] = p.z;
    this.vel[k * 3] = v.x * 0.25 + (Math.random() - 0.5); this.vel[k * 3 + 1] = 0.8 + Math.random(); this.vel[k * 3 + 2] = v.z * 0.25 + (Math.random() - 0.5);
    this.life[k] = 0.7;
    this.size[k] = 0.8;
  }
  update(dt: number) {
    for (let k = 0; k < this.n; k++) {
      if (this.life[k] <= 0) continue;
      this.life[k] -= dt * 0.9;
      this.size[k] += dt * 2.6;
      this.pos[k * 3] += this.vel[k * 3] * dt;
      this.pos[k * 3 + 1] += this.vel[k * 3 + 1] * dt;
      this.pos[k * 3 + 2] += this.vel[k * 3 + 2] * dt;
    }
    const g = this.points.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.life as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.size as THREE.BufferAttribute).needsUpdate = true;
  }
  clear() { this.life.fill(0); }
}

export const PAINTS: { id: string; name: string; body: number; roof: number; stripe: number }[] = [
  { id: 'harbour', name: 'Harbour Blue', body: 0x2f7fe0, roof: 0xf3f1ec, stripe: 0xf3f1ec },
  { id: 'ember', name: 'Ember', body: 0xe0482b, roof: 0x1d232b, stripe: 0x1d232b },
  { id: 'wattle', name: 'Wattle', body: 0xf2c230, roof: 0x1d232b, stripe: 0x1d232b },
  { id: 'eucalypt', name: 'Eucalypt', body: 0x5f8f6e, roof: 0xe9e4d8, stripe: 0xe9e4d8 },
  { id: 'chalk', name: 'Chalk', body: 0xeeebe4, roof: 0x22272e, stripe: 0xff5a1f },
  { id: 'night', name: 'Night Shift', body: 0x22272e, roof: 0x22272e, stripe: 0xf2c230 },
  { id: 'surf', name: 'Surf Club', body: 0x1fb3b0, roof: 0xf3f1ec, stripe: 0xe0482b },
  { id: 'clay', name: 'Red Clay', body: 0xb35a3c, roof: 0xe7dcc4, stripe: 0xe7dcc4 },
];

export interface PaintSpec { body: string | number; roof: string | number; stripe: string | number; livery?: string | null }
/** Shop paints (from the server) by id; built-ins are used when missing. */
export const paintCatalog = new Map<string, PaintSpec>();
/** Where each car panel sits on the 512×512 livery image. */
export const LIVERY_TEMPLATE = {
  left: { x: 0, y: 0, w: 512, h: 76 },
  right: { x: 0, y: 92, w: 512, h: 76 },
  bonnet: { x: 0, y: 184, w: 240, h: 170 },
  roof: { x: 272, y: 184, w: 240, h: 202 },
};

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(68, 1, 0.1, 1600);
  private sun = new THREE.DirectionalLight(0xfff1d6, 2.6);
  private hemi = new THREE.HemisphereLight(0xdcecff, 0x5f7a3e, 1.15);
  private car = new THREE.Group();
  private carBody = new THREE.Group();
  private wheels: THREE.Object3D[] = [];
  private blob!: THREE.Mesh;
  private gates: THREE.Group[] = [];
  private accent = new THREE.Color(0xff5a1f);
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camYaw = 0;
  private shake = 0;
  private fovKick = 0;
  private boostKick = 0;
  private sky!: THREE.Mesh;
  private clouds = new THREE.Group();
  private water: THREE.Mesh | null = null;
  private skids!: SkidMarks;
  private smoke!: Smoke;
  private paintMats: { body: THREE.MeshStandardMaterial; roof: THREE.MeshStandardMaterial; stripe: THREE.MeshStandardMaterial } | null = null;
  private brakeMat = new THREE.MeshBasicMaterial({ color: 0x8a1518 });
  private time = 0;
  speedLines: HTMLCanvasElement;

  constructor(canvasParent: HTMLElement, private settings: () => Settings) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.domElement.className = 'gl';
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    canvasParent.appendChild(this.renderer.domElement);
    this.speedLines = document.createElement('canvas');
    this.speedLines.className = 'speedlines';
    canvasParent.appendChild(this.speedLines);
    window.addEventListener('resize', () => this.resize());
    this.applyQuality();
  }

  applyQuality() {
    const q = this.settings().quality;
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(q === 'low' ? Math.min(dpr, 1) * 0.8 : q === 'medium' ? Math.min(dpr, 1.5) : Math.min(dpr, 2));
    this.renderer.shadowMap.enabled = q !== 'low';
    this.renderer.shadowMap.type = q === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.sun.castShadow = q !== 'low';
    const size = q === 'high' ? 4096 : 1536;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    }
    if (this.blob) this.blob.visible = q === 'low';
    this.clouds.visible = q !== 'low';
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.speedLines.width = Math.round(w / 2);
    this.speedLines.height = Math.round(h / 2);
  }

  // ─────────────────────────────── scene build ────────────────────────
  buildTrack(track: TrackGeometry) {
    const scene = this.scene;
    scene.clear();
    const def = track.def;
    this.accent = new THREE.Color(def.accent);
    document.documentElement.style.setProperty('--accent', def.accent);
    const look = makeLook(track);
    this.look = look;
    scene.background = new THREE.Color(look.skyHorizon);
    scene.fog = new THREE.Fog(look.fog, look.fogNear, look.fogFar);
    this.renderer.toneMappingExposure = look.exposure;
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: look.skyTop }, bottom: { value: look.skyHorizon }, sunDir: { value: look.sunDir.clone() }, night: { value: look.night ? 1 : 0 } },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 bottom; uniform vec3 sunDir; uniform float night; varying vec3 vP;
        float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164)))*43758.5453); }
        void main(){ float t = clamp(vP.y*1.4, 0.0, 1.0); vec3 c = mix(bottom, top, pow(t, 0.6));
        float s = max(dot(normalize(vP), sunDir), 0.0);
        c += mix(vec3(1.0,0.92,0.75), vec3(0.8,0.85,1.0), night) * (pow(s, 600.0)*1.5 + pow(s, 12.0)*0.18*(1.0-night*0.7));
        if (night > 0.5 && vP.y > 0.05) { vec3 q = floor(normalize(vP)*300.0); if (h(q) > 0.9975) c += vec3(0.8); }
        gl_FragColor = vec4(c, 1.0); }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1400, 32, 16), skyMat);
    this.sky.frustumCulled = false;
    scene.add(this.sky);
    this.hemi.color.copy(look.hemiSky);
    this.hemi.groundColor.copy(look.hemiGround);
    this.hemi.intensity = look.hemiIntensity;
    scene.add(this.hemi);
    this.sun.color.copy(look.sun);
    this.sun.intensity = look.sunIntensity;
    const sc = this.sun.shadow.camera;
    sc.left = -70; sc.right = 70; sc.top = 70; sc.bottom = -70; sc.near = 1; sc.far = 400;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.sun, this.sun.target);

    this.trackRef = track;
    const w = buildWorld(scene, track, this.settings().quality);
    this.gates = w.gates;
    this.obstacleMeshes = w.obstacles;
    this.rain = w.rain;

    // clouds (not at night or in fog)
    this.clouds = new THREE.Group();
    if (!look.night && def.mutator !== 'fog') {
      const cloudMat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0xc9d6e2, emissiveIntensity: look.rain ? 0.2 : 0.55, flatShading: true, fog: false });
      const cr = rng(def.scenerySeed ^ 0x1234);
      const cb = new Builder();
      for (let i = 0; i < (look.rain ? 40 : 26); i++) {
        const n = 4 + Math.floor(cr() * 4);
        const a = cr() * Math.PI * 2, R = 250 + cr() * 650;
        const gx = Math.cos(a) * R, gy = 170 + cr() * 120, gz = Math.sin(a) * R, rot = cr() * 6;
        for (let k = 0; k < n; k++) {
          const s2 = 14 + cr() * 18;
          const lx = k * 18 - n * 9 + cr() * 10, ly = cr() * 6, lz = cr() * 14 - 7;
          cb.add(ICO1, look.rain ? 0xb8c0c8 : 0xffffff, gx + Math.cos(rot) * lx + Math.sin(rot) * lz, gy + ly, gz - Math.sin(rot) * lx + Math.cos(rot) * lz, rot, s2 * 1.4, s2 * 0.6, s2);
        }
      }
      const cm = cb.build(cloudMat);
      if (cm) this.clouds.add(cm);
    }
    scene.add(this.clouds);

    this.skids = new SkidMarks(scene);
    this.smoke = new Smoke(scene);
    this.buildCar();
    scene.add(this.car);
    // headlights at night
    this.headlight = null;
    if (look.night) {
      const hl = new THREE.SpotLight(0xfff2d0, 60, 70, 0.55, 0.6, 1.2);
      hl.position.set(0, 0.3, 1.9);
      hl.target.position.set(0, -0.6, 14);
      this.car.add(hl, hl.target);
      this.headlight = hl;
    }
    this.applyQuality();
  }

  private look: Look | null = null;
  private trackRef: TrackGeometry | null = null;
  camMode: 'chase' | 'orbit' | 'trackside' | 'overhead' | 'drone' = 'chase';
  private sideAnchor: THREE.Vector3 | null = null;

  // ── ghosts ──
  private ghosts: { group: THREE.Group; tag: THREE.Sprite; wheels: THREE.Object3D[] }[] = [];
  setGhosts(list: { name: string; color: number; opacity?: number }[]) {
    for (const g of this.ghosts) this.scene.remove(g.group);
    this.ghosts = [];
    for (const it of list) {
      const group = this.car.clone(true);
      const lights: THREE.Object3D[] = [];
      group.traverse((o) => {
        if ((o as THREE.Light).isLight) lights.push(o);
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.material = new THREE.MeshBasicMaterial({ color: it.color, transparent: true, opacity: it.opacity ?? 0.32, depthWrite: (it.opacity ?? 0.32) > 0.6 });
          m.castShadow = false;
        }
      });
      lights.forEach((l) => l.parent?.remove(l));
      const tex = canvasTex(256, 64, (c) => {
        c.fillStyle = 'rgba(17,22,28,0.75)'; c.fillRect(0, 8, 256, 48);
        c.fillStyle = '#' + it.color.toString(16).padStart(6, '0'); c.fillRect(0, 8, 8, 48);
        c.fillStyle = '#f3f1ec'; c.font = 'bold 28px sans-serif'; c.textBaseline = 'middle'; c.fillText(it.name.slice(0, 16), 18, 33);
      });
      const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
      tag.scale.set(3, 0.75, 1);
      tag.position.set(0, 2.2, 0);
      tag.renderOrder = 10;
      group.add(tag);
      const wheels = group.children.filter((c) => c.type === 'Group' && c !== group.children[0]);
      group.visible = false; // stays hidden until a race poses it (otherwise it sits on the player's car)
      this.scene.add(group);
      this.ghosts.push({ group, tag, wheels });
    }
  }
  // ── crowd: hundreds of simple cars in one instanced draw (daily video) ──
  private crowd: THREE.InstancedMesh | null = null;
  private crowdM = new THREE.Matrix4();
  private crowdQ = new THREE.Quaternion();
  private crowdV = new THREE.Vector3();
  private crowdS = new THREE.Vector3(1, 1, 1);
  setCrowd(colors: number[]) {
    if (this.crowd) { this.scene.remove(this.crowd); this.crowd.geometry.dispose(); this.crowd = null; }
    if (!colors.length) return;
    const body = new THREE.BoxGeometry(1.75, 0.58, 3.9).translate(0, 0.05, 0);
    const cabin = new THREE.BoxGeometry(1.5, 0.5, 1.9).translate(0, 0.58, -0.35);
    const g = mergeGeometries([body.toNonIndexed(), cabin.toNonIndexed()], false)!;
    const m = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), colors.length);
    colors.forEach((c, i) => m.setColorAt(i, new THREE.Color(c)));
    m.castShadow = false;
    m.frustumCulled = false;
    this.crowd = m;
    this.scene.add(m);
  }
  poseCrowd(i: number, p: V3 | null, q: Q4 | null) {
    if (!this.crowd) return;
    if (!p || !q) this.crowdM.makeScale(0, 0, 0);
    else this.crowdM.compose(this.crowdV.set(p.x, p.y, p.z), this.crowdQ.set(q.x, q.y, q.z, q.w), this.crowdS);
    this.crowd.setMatrixAt(i, this.crowdM);
    this.crowd.instanceMatrix.needsUpdate = true;
  }

  hideGhosts() { for (const g of this.ghosts) g.group.visible = false; }
  poseGhost(i: number, p: V3 | null, q: Q4 | null, showTag: boolean) {
    const g = this.ghosts[i];
    if (!g) return;
    g.group.visible = !!p;
    if (!p || !q) return;
    g.group.position.set(p.x, p.y, p.z);
    g.group.quaternion.set(q.x, q.y, q.z, q.w);
    g.tag.visible = showTag;
  }

  private obstacleMeshes: THREE.Object3D[] = [];
  private rain: THREE.LineSegments | null = null;
  private headlight: THREE.SpotLight | null = null;

  /** Pose the moving obstacles from the sim. */
  setObstacles(poses: { p: V3; q: Q4 }[]) {
    poses.forEach((ps, i) => {
      const m = this.obstacleMeshes[i];
      if (!m) return;
      m.position.set(ps.p.x, ps.p.y, ps.p.z);
      m.quaternion.set(ps.q.x, ps.q.y, ps.q.z, ps.q.w);
      m.visible = Math.abs(ps.p.x) < 2000;
    });
  }

  /** Built-in paint by id, or a full spec (shop/creator paints). */
  setPaint(id: string | PaintSpec) {
    const p: PaintSpec = typeof id === 'string'
      ? (paintCatalog.get(id) ?? (() => { const b = PAINTS.find((x) => x.id === id) ?? PAINTS[0]; return { body: b.body, roof: b.roof, stripe: b.stripe }; })())
      : id;
    if (!this.paintMats) return;
    const hex = (c: string | number) => (typeof c === 'number' ? c : parseInt(c.replace('#', ''), 16) || 0);
    this.paintMats.body.color.setHex(hex(p.body));
    this.paintMats.roof.color.setHex(hex(p.roof));
    this.paintMats.stripe.color.setHex(hex(p.stripe));
    this.setLivery(p.livery ?? null);
  }

  private liveryMat: THREE.MeshStandardMaterial | null = null;
  private liveryGroup: THREE.Group | null = null;
  private liveryUrl: string | null = null;
  /**
   * Creator liveries are a 512×512 PNG laid out like LIVERY_TEMPLATE:
   * left side, right side, bonnet and roof. Transparent areas show the paint.
   */
  /** the editor redrew its livery canvas */
  liveryChanged() { if (this.liveryMat?.map) this.liveryMat.map.needsUpdate = true; }

  setLivery(url: string | HTMLCanvasElement | null) {
    if (!this.carBody) return;
    if (typeof url === 'string' && url === this.liveryUrl) return;
    this.liveryUrl = typeof url === 'string' ? url : null;
    if (this.liveryGroup) { this.carBody.remove(this.liveryGroup); this.liveryGroup = null; }
    if (!url) return;
    const tex = typeof url === 'string' ? new THREE.TextureLoader().setCrossOrigin('anonymous').load(url) : new THREE.CanvasTexture(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.liveryMat?.dispose();
    this.liveryMat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.4, metalness: 0.1, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const g = new THREE.Group();
    const plane = (w: number, h: number, r: { x: number; y: number; w: number; h: number }, flip = false) => {
      const geo = new THREE.PlaneGeometry(w, h);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        let u = uv.getX(i), v = uv.getY(i);
        if (flip) u = 1 - u;
        uv.setXY(i, (r.x + u * r.w) / 512, 1 - (r.y + (1 - v) * r.h) / 512);
      }
      return new THREE.Mesh(geo, this.liveryMat!);
    };
    const L = LIVERY_TEMPLATE;
    const left = plane(3.72, 0.54, L.left); left.rotation.y = Math.PI / 2; left.position.set(0.937, 0.03, 0.02); g.add(left);
    const right = plane(3.72, 0.54, L.right, false); right.rotation.y = -Math.PI / 2; right.position.set(-0.937, 0.03, 0.02); g.add(right);
    const bonnet = plane(1.5, 1.06, L.bonnet); bonnet.rotation.set(-Math.PI / 2 - 0.095, 0, Math.PI); bonnet.position.set(0, 0.335, 1.28); g.add(bonnet);
    const roof = plane(1.52, 1.28, L.roof); roof.rotation.set(-Math.PI / 2, 0, Math.PI); roof.position.set(0, 0.926, -0.58); g.add(roof);
    this.liveryGroup = g;
    this.carBody.add(g);
  }

  private buildCar() {
    this.car.clear();
    this.carBody = new THREE.Group();
    this.wheels = [];
    const body = new THREE.MeshStandardMaterial({ color: PAINTS[0].body, roughness: 0.38, metalness: 0.15, flatShading: true });
    const roof = new THREE.MeshStandardMaterial({ color: PAINTS[0].roof, roughness: 0.45, flatShading: true });
    const stripe = new THREE.MeshStandardMaterial({ color: PAINTS[0].stripe, roughness: 0.45, flatShading: true });
    this.paintMats = { body, roof, stripe };
    const dark = new THREE.MeshStandardMaterial({ color: 0x1b2026, roughness: 0.8, flatShading: true });
    const glass = new THREE.MeshStandardMaterial({ color: 0x1f2b36, roughness: 0.12, metalness: 0.4, flatShading: true });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.3, metalness: 0.7, flatShading: true });
    const shape = (pts: [number, number][], depth: number, bevel: number) => {
      const s = new THREE.Shape();
      s.moveTo(pts[0][0], pts[0][1]);
      for (const [z, y] of pts.slice(1)) s.lineTo(z, y);
      const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2 });
      g.translate(0, 0, -depth / 2);
      g.rotateY(-Math.PI / 2);
      return g;
    };
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = true; this.carBody.add(o); return o; };
    add(shape([[-1.92, -0.26], [1.95, -0.26], [2.02, 0.0], [1.8, 0.22], [0.75, 0.32], [-1.75, 0.32], [-1.98, 0.12]], 1.7, 0.08), body);
    add(shape([[-1.45, 0.3], [0.72, 0.3], [0.08, 0.84], [-1.22, 0.84], [-1.55, 0.52]], 1.52, 0.03), glass);
    add(new THREE.BoxGeometry(1.58, 0.08, 1.32), roof, 0, 0.88, -0.58);
    for (const sx of [-0.77, 0.77]) {
      add(new THREE.BoxGeometry(0.2, 0.12, 0.22), body, sx * 1.12, 0.42, 0.55); // mirror
      add(new THREE.BoxGeometry(0.04, 0.44, 0.02), dark, sx * 0.94, 0.05, -0.1); // door line
    }
    // arches
    for (const wp of WHEEL_POS) add(new THREE.BoxGeometry(0.2, 0.18, 0.95), dark, Math.sign(wp.x) * 0.92, 0.12, wp.z);
    // stripes + spoiler
    const st = add(new THREE.BoxGeometry(0.36, 0.02, 1.1), stripe, 0, 0.34, 1.25); st.rotation.x = -0.08;
    add(new THREE.BoxGeometry(0.36, 0.02, 1.3), stripe, 0, 0.93, -0.58);
    add(new THREE.BoxGeometry(1.62, 0.07, 0.36), roof, 0, 0.62, -1.88);
    for (const sx of [-0.62, 0.62]) add(new THREE.BoxGeometry(0.08, 0.28, 0.2), dark, sx, 0.46, -1.82);
    // lights, grille, plate
    for (const sx of [-0.6, 0.6]) {
      add(new THREE.BoxGeometry(0.36, 0.13, 0.05), new THREE.MeshBasicMaterial({ color: 0xfff6d6 }), sx, 0.05, 2.07);
      add(new THREE.BoxGeometry(0.34, 0.13, 0.05), this.brakeMat, sx, 0.16, -2.05);
    }
    add(new THREE.BoxGeometry(0.75, 0.12, 0.05), dark, 0, -0.05, 2.08);
    add(new THREE.BoxGeometry(0.5, 0.15, 0.03), new THREE.MeshBasicMaterial({ color: 0xf3f1ec }), 0, -0.05, -2.07);
    add(new THREE.BoxGeometry(1.86, 0.17, 0.22), dark, 0, -0.24, 2.0);
    add(new THREE.BoxGeometry(1.86, 0.17, 0.22), dark, 0, -0.24, -1.98);
    add(new THREE.BoxGeometry(1.7, 0.08, 3.6), dark, 0, -0.3, 0); // underside
    this.car.add(this.carBody);

    const tyreGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 14).rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.32, 6).rotateZ(Math.PI / 2);
    for (const wp of WHEEL_POS) {
      const steer = new THREE.Group();
      const spin = new THREE.Group();
      const t = new THREE.Mesh(tyreGeo, dark); t.castShadow = true;
      spin.add(t, new THREE.Mesh(rimGeo, chrome));
      steer.add(spin);
      steer.position.set(wp.x, wp.y, wp.z);
      this.car.add(steer);
      this.wheels.push(steer);
    }
    const blobTex = canvasTex(64, 64, (c) => { const g = c.createRadialGradient(32, 32, 4, 32, 32, 32); g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(0, 0, 64, 64); });
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 4.8).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
    this.scene.add(this.blob);
  }

  // ─────────────────────────────── photo mode (marketing renders) ─────
  private studioHidden: THREE.Object3D[] = [];
  /** Hide everything but the car and paint a flat background (for profile pictures). */
  studio(bg: number | null) {
    this.studioHidden.forEach((o) => (o.visible = true));
    this.studioHidden = [];
    if (bg == null) { const L = this.look; if (L) { this.scene.background = new THREE.Color(L.skyHorizon); this.scene.fog = new THREE.Fog(L.fog, L.fogNear, L.fogFar); } return; }
    for (const o of this.scene.children) {
      if (o === this.car || o === this.sun || o === this.sun.target || o === this.hemi || o === this.blob) continue;
      if (o.visible) { o.visible = false; this.studioHidden.push(o); }
    }
    this.scene.background = new THREE.Color(bg);
    this.scene.fog = null;
    this.blob.visible = true;
  }

  /** Render one still from an explicit camera position around the car. */
  renderShot(pose: { p: V3; q: Q4 }, wheels: WheelView[], o: { angle: number; radius: number; height: number; side: number; fov: number; lookY?: number }) {
    this.qa.set(pose.q.x, pose.q.y, pose.q.z, pose.q.w);
    this.placeCar(pose.p.x, pose.p.y, pose.p.z, this.qa, wheels);
    const a = o.angle;
    this.camera.position.set(pose.p.x + Math.sin(a) * o.radius, pose.p.y + o.height, pose.p.z + Math.cos(a) * o.radius);
    const side = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
    this.camera.lookAt(pose.p.x + side.x * o.side, pose.p.y + (o.lookY ?? 0.6), pose.p.z + side.z * o.side);
    this.camera.fov = o.fov;
    this.camera.updateProjectionMatrix();
    this.drawSpeedLines(0);
    this.finishFrame(pose.p.x, pose.p.y, pose.p.z);
  }

  // ─────────────────────────────── per frame ──────────────────────────
  private qa = new THREE.Quaternion();
  private qb = new THREE.Quaternion();

  snapCamera(p: V3, q: Q4) {
    this.qa.set(q.x, q.y, q.z, q.w);
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(this.qa);
    this.camYaw = Math.atan2(f.x, f.z);
    this.camPos.set(p.x - Math.sin(this.camYaw) * 6, p.y + 2.6, p.z - Math.cos(this.camYaw) * 6);
    this.camLook.set(p.x, p.y + 0.8, p.z);
    this.shake = 0;
  }

  resetEffects() { this.skids?.clear(); this.smoke?.clear(); }

  addShake(amount: number) {
    if (this.settings().reducedMotion) return;
    this.shake = Math.min(1, this.shake + amount);
  }

  boost() { this.boostKick = 1; }

  setNextGate(next: number) {
    this.gates.forEach((g, i) => {
      g.visible = !(i > 0 && i < next && i < this.gates.length - 1);
    });
  }

  private placeCar(px: number, py: number, pz: number, q: THREE.Quaternion, wheels: WheelView[]) {
    this.car.position.set(px, py, pz);
    this.car.quaternion.copy(q);
    wheels.forEach((w, i) => {
      const o = this.wheels[i];
      o.position.y = WHEEL_POS[i].y - w.susp;
      o.rotation.y = w.steer;
      (o.children[0] as THREE.Object3D).rotation.x = w.rot;
    });
    this.blob.position.set(px, py - 0.85, pz);
    this.blob.rotation.y = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
  }

  private finishFrame(px: number, py: number, pz: number) {
    if (this.rain) {
      this.rain.position.set(this.camera.position.x, this.camera.position.y - 12, this.camera.position.z);
      const pos = this.rain.geometry.attributes.position as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      for (let i = 0; i < arr.length; i += 6) {
        arr[i + 1] -= 1.1; arr[i + 4] -= 1.1;
        if (arr[i + 1] < 0) { arr[i + 1] += 40; arr[i + 4] += 40; }
      }
      pos.needsUpdate = true;
    }
    this.sun.position.set(px + 70, py + 120, pz + 55);
    this.sun.target.position.set(px, py, pz);
    this.sky.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
  }

  /** Slow orbit around the car for menus (garage uses a closer framing). */
  renderOrbit(t: number, pose: { p: V3; q: Q4 }, wheels: WheelView[], mode: 'menu' | 'garage' = 'menu') {
    this.qa.set(pose.q.x, pose.q.y, pose.q.z, pose.q.w);
    this.placeCar(pose.p.x, pose.p.y, pose.p.z, this.qa, wheels);
    const a = t * (mode === 'garage' ? 0.35 : 0.1) + 2.2;
    const R = mode === 'garage' ? 6.2 : 9;
    this.camera.position.set(pose.p.x + Math.sin(a) * R, pose.p.y + (mode === 'garage' ? 1.4 : 2.3), pose.p.z + Math.cos(a) * R);
    const side = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
    const off = mode === 'garage' ? -1.2 : -4.2;
    this.camera.lookAt(pose.p.x + side.x * off, pose.p.y + 0.6, pose.p.z + side.z * off);
    this.camera.fov = 48;
    this.camera.updateProjectionMatrix();
    this.clouds.rotation.y = t * 0.004;
    this.drawSpeedLines(0);
    this.finishFrame(pose.p.x, pose.p.y, pose.p.z);
  }

  render(prev: { p: V3; q: Q4 }, cur: { p: V3; q: Q4 }, alpha: number, wheels: WheelView[], speed: number, drifting: boolean, frameDt: number, vel: V3 | null, braking = false) {
    const dt = Math.min(frameDt, 0.05);
    this.time += dt;
    const px = prev.p.x + (cur.p.x - prev.p.x) * alpha;
    const py = prev.p.y + (cur.p.y - prev.p.y) * alpha;
    const pz = prev.p.z + (cur.p.z - prev.p.z) * alpha;
    this.qa.set(prev.q.x, prev.q.y, prev.q.z, prev.q.w);
    this.qb.set(cur.q.x, cur.q.y, cur.q.z, cur.q.w);
    this.qa.slerp(this.qb, alpha);
    this.placeCar(px, py, pz, this.qa, wheels);
    this.brakeMat.color.setHex(braking ? 0xff2a2a : 0x8a1518);

    // tyre effects: skid marks + smoke from the rear wheels when sliding
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.qa);
    const right = new THREE.Vector3(-1, 0, 0).applyQuaternion(this.qa);
    const v = vel ? new THREE.Vector3(vel.x, vel.y, vel.z) : new THREE.Vector3();
    const slip = Math.abs(v.dot(right));
    const sliding = (drifting && speed > 8) || slip > 3.5;
    for (let k = 0; k < 2; k++) {
      const wi = k + 2;
      const w = wheels[wi];
      let p: THREE.Vector3 | null = null;
      if (w?.contact && sliding) {
        p = new THREE.Vector3(WHEEL_POS[wi].x, WHEEL_POS[wi].y - w.susp - 0.34, WHEEL_POS[wi].z).applyQuaternion(this.qa).add(this.car.position);
        p.y += 0.03;
        if (Math.random() < 0.5 && this.settings().quality !== 'low') this.smoke.emit(p, v);
      }
      this.skids.add(k, p, right, Math.min(1, 0.4 + slip / 10));
    }
    this.smoke.update(dt);

    const s = this.settings();
    if (this.camMode !== 'chase') { this.altCamera(px, py, pz, dt); this.clouds.rotation.y = this.time * 0.004; this.drawSpeedLines(0); this.finishFrame(px, py, pz); return; }
    // chase camera
    let targetYaw = Math.atan2(fwd.x, fwd.z);
    if (vel && speed > 8 && (drifting || slip > 4)) {
      const vy = Math.atan2(vel.x, vel.z);
      let d = vy - targetYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      targetYaw += d * 0.35;
    }
    let dy = targetYaw - this.camYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.camYaw += dy * (1 - Math.exp(-11 * dt));
    const dist = 6.2 * s.cameraDistance, height = 2.5 * (0.6 + 0.4 * s.cameraDistance);
    const want = new THREE.Vector3(px - Math.sin(this.camYaw) * dist, py + height, pz - Math.cos(this.camYaw) * dist);
    this.camPos.x += (want.x - this.camPos.x) * (1 - Math.exp(-22 * dt));
    this.camPos.z += (want.z - this.camPos.z) * (1 - Math.exp(-22 * dt));
    this.camPos.y += (want.y - this.camPos.y) * (1 - Math.exp(-10 * dt));
    this.camPos.y = Math.max(this.camPos.y, py + 0.6);
    const look = new THREE.Vector3(px + Math.sin(this.camYaw) * 3, py + 0.9, pz + Math.cos(this.camYaw) * 3);
    this.camLook.lerp(look, 1 - Math.exp(-20 * dt));
    this.camera.position.copy(this.camPos);
    if (this.shake > 0.001) {
      const t = this.time * 50;
      this.camera.position.x += Math.sin(t * 1.3) * this.shake * 0.25;
      this.camera.position.y += Math.sin(t * 1.7) * this.shake * 0.2;
      this.shake *= Math.exp(-8 * dt);
    }
    this.camera.lookAt(this.camLook);
    const kick = Math.min(1, Math.max(0, (speed - 12) / 30));
    this.fovKick += (kick - this.fovKick) * (1 - Math.exp(-3 * dt));
    this.boostKick *= Math.exp(-2.5 * dt);
    this.camera.fov = s.fov + this.fovKick * 12 + this.boostKick * 8;
    this.camera.updateProjectionMatrix();
    this.clouds.rotation.y = this.time * 0.004;
    this.drawSpeedLines(s.reducedMotion ? 0 : Math.max(0, (speed - 26) / 18) + this.boostKick * 0.8);
    this.finishFrame(px, py, pz);
  }

  private altCamera(px: number, py: number, pz: number, dt: number) {
    const target = new THREE.Vector3(px, py + 0.6, pz);
    if (this.camMode === 'orbit') {
      const a = this.time * 0.35;
      this.camera.position.set(px + Math.sin(a) * 9, py + 3.2, pz + Math.cos(a) * 9);
      this.camera.fov = 55;
    } else if (this.camMode === 'drone') {
      // high chase: behind and above the car, so the pack around it is visible
      const q = this.qa;
      const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
      let dy = Math.atan2(f.x, f.z) - this.camYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.camYaw += dy * (1 - Math.exp(-3 * dt));
      this.camPos.lerp(new THREE.Vector3(px - Math.sin(this.camYaw) * 17, py + 10, pz - Math.cos(this.camYaw) * 17), 1 - Math.exp(-5 * dt));
      this.camera.position.copy(this.camPos);
      this.camera.fov = 58;
    } else if (this.camMode === 'overhead') {
      this.camPos.lerp(new THREE.Vector3(px, py + 48, pz - 14), 1 - Math.exp(-6 * dt));
      this.camera.position.copy(this.camPos);
      this.camera.fov = 50;
    } else {
      // track-side: jump between fixed spots beside the road, like TV cameras
      const tr = this.trackRef;
      if (tr && (!this.sideAnchor || this.sideAnchor.distanceTo(target) > 70)) {
        let best = 0, bd = 1e9;
        tr.samples.forEach((sm, i) => { const d = (sm.x - px) ** 2 + (sm.z - pz) ** 2; if (d < bd) { bd = d; best = i; } });
        const ahead = tr.samples[Math.min(tr.samples.length - 1, best + 18)];
        const side = (best / 25) % 2 < 1 ? 1 : -1;
        this.sideAnchor = new THREE.Vector3(ahead.x + ahead.rx * side * (ahead.w / 2 + 9), ahead.y + 3.5, ahead.z + ahead.rz * side * (ahead.w / 2 + 9));
      }
      if (this.sideAnchor) this.camera.position.copy(this.sideAnchor);
      this.camera.fov = 45;
    }
    this.camera.lookAt(target);
    this.camera.updateProjectionMatrix();
  }

  private lines: { a: number; r: number; len: number }[] = [];
  private drawSpeedLines(amount: number) {
    const c = this.speedLines.getContext('2d')!;
    const W = this.speedLines.width, H = this.speedLines.height;
    c.clearRect(0, 0, W, H);
    if (amount <= 0.01) return;
    const k = Math.min(1, amount);
    while (this.lines.length < 40) this.lines.push({ a: Math.random() * Math.PI * 2, r: 0.35 + Math.random() * 0.4, len: 0.05 + Math.random() * 0.1 });
    c.strokeStyle = `rgba(255,255,255,${0.22 * k})`;
    c.lineWidth = 1.5;
    const cx = W / 2, cy = H * 0.45, R = Math.hypot(W, H) / 2;
    c.beginPath();
    for (const l of this.lines) {
      l.r += 0.03 + k * 0.03;
      if (l.r > 1) { l.r = 0.35 + Math.random() * 0.15; l.a = Math.random() * Math.PI * 2; }
      const x0 = cx + Math.cos(l.a) * l.r * R, y0 = cy + Math.sin(l.a) * l.r * R * 0.8;
      const x1 = cx + Math.cos(l.a) * (l.r + l.len) * R, y1 = cy + Math.sin(l.a) * (l.r + l.len) * R * 0.8;
      c.moveTo(x0, y0); c.lineTo(x1, y1);
    }
    c.stroke();
  }
}
