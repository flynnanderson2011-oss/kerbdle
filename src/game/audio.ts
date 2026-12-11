/**
 * All sound is synthesised with WebAudio, so there are no audio files to
 * download and it all works offline.
 *
 *  engine   – two detuned oscillators + a sub, pitched by a 5-gear RPM model
 *  tyres    – band-passed noise driven by sideways slip and drifting
 *  surface  – low rumble on grass, gravel, dirt and sand
 *  wind     – rises with speed²
 *  ambience – per location: birds, crickets, surf, city hum, wind, rain
 *  music    – a small generative loop (menu: pads + arpeggio, race: bass pulse)
 *  sfx      – countdown, checkpoint (pitch tells you ahead/behind), boost,
 *             impacts, respawn, finish, UI clicks
 */
import type { TrackDef } from '../sim/track';
import type { Settings } from './settings';

export interface CarAudio {
  speed: number; // m/s
  throttle: number; // 0..1
  brake: number; // 0..1
  slip: number; // sideways m/s
  grounded: boolean;
  drifting: boolean;
  surface: string;
  boosting: boolean;
}

type Mode = 'menu' | 'race' | 'replay' | 'paused';

const GEAR_TOP = [9, 16, 23, 30, 40];

export class GameAudio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private sfxBus!: GainNode;
  private engineBus!: GainNode;
  private ambBus!: GainNode;
  private noise!: AudioBuffer;

  private eng!: { a: OscillatorNode; b: OscillatorNode; sub: OscillatorNode; filter: BiquadFilterNode; gain: GainNode };
  private skid!: GainNode;
  private rumble!: GainNode;
  private wind!: GainNode;
  private rain!: GainNode;
  private surf!: GainNode;
  private surfLfo!: OscillatorNode;
  private hum!: GainNode;
  private airWind!: GainNode;

  private rpm = 900;
  private gear = 0;
  private shiftDip = 0;
  private mode: Mode = 'menu';
  private amb = { birds: 0, crickets: 0, surf: 0, city: 0, wind: 0, rain: 0 };
  private nextBird = 0;
  private nextCricket = 0;
  private musicTimer = 0;
  private musicStep = 0;
  private musicNext = 0;
  private musicSeed = 1;
  private vols = { master: 0.8, music: 0.5, sfx: 0.8, engine: 0.7 };

  /** Must be called from a user gesture (browsers block audio until then). */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = this.gainTo(comp, this.vols.master);
    this.musicBus = this.gainTo(this.master, this.vols.music * 0.35);
    this.sfxBus = this.gainTo(this.master, this.vols.sfx);
    this.engineBus = this.gainTo(this.master, this.vols.engine);
    this.ambBus = this.gainTo(this.master, this.vols.sfx * 0.8);

    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // engine
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.Q.value = 2.5; filter.frequency.value = 900;
    const gain = this.gainTo(this.engineBus, 0);
    filter.connect(gain);
    const mk = (type: OscillatorType, g: number) => {
      const o = ctx.createOscillator(); o.type = type;
      const og = ctx.createGain(); og.gain.value = g;
      o.connect(og).connect(filter); o.start();
      return o;
    };
    this.eng = { a: mk('sawtooth', 0.32), b: mk('square', 0.16), sub: mk('sine', 0.5), filter, gain };
    this.eng.b.detune.value = -1210;

    // noise layers
    this.skid = this.noiseLayer('bandpass', 1900, 1.4, this.sfxBus);
    this.rumble = this.noiseLayer('lowpass', 260, 0.7, this.sfxBus);
    this.wind = this.noiseLayer('bandpass', 700, 0.5, this.sfxBus);
    this.airWind = this.noiseLayer('lowpass', 420, 0.4, this.ambBus);
    this.rain = this.noiseLayer('highpass', 2600, 0.3, this.ambBus);
    this.hum = this.noiseLayer('lowpass', 140, 0.9, this.ambBus);
    this.surf = this.noiseLayer('lowpass', 650, 0.4, this.ambBus);
    this.surfLfo = ctx.createOscillator();
    this.surfLfo.frequency.value = 0.11;
    const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 0;
    this.surfLfo.connect(lfoAmt).connect(this.surf.gain);
    this.surfLfo.start();
    (this.surf as GainNode & { lfo?: GainNode }).lfo = lfoAmt;

    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) this.ctx.suspend(); else this.ctx.resume();
    });
    this.musicNext = ctx.currentTime + 0.2;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 60);
  }

  setVolumes(s: Settings) {
    this.vols = { master: s.volMaster, music: s.volMusic, sfx: s.volSfx, engine: s.volEngine };
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(s.volMaster, t, 0.05);
    this.musicBus.gain.setTargetAtTime(s.volMusic * 0.35, t, 0.05);
    this.sfxBus.gain.setTargetAtTime(s.volSfx, t, 0.05);
    this.ambBus.gain.setTargetAtTime(s.volSfx * 0.8, t, 0.05);
    this.engineBus.gain.setTargetAtTime(s.volEngine, t, 0.05);
  }

  setMode(m: Mode) {
    this.mode = m;
    if (!this.ctx) return;
    if (m === 'menu' || m === 'paused') {
      const t = this.ctx.currentTime;
      for (const g of [this.eng.gain, this.skid, this.rumble, this.wind]) g.gain.setTargetAtTime(0, t, 0.08);
    }
  }

  /** Pick the ambient bed for a track. */
  setTrack(def: TrackDef) {
    const loc = def.location as string;
    const has = (...l: string[]) => l.includes(loc);
    const night = def.timeOfDay === 'night';
    this.amb = {
      birds: night ? 0 : has('rainforest') ? 1 : has('suburbs', 'parklands', 'countrytown', 'farmland', 'campus', 'mountain', 'beach') ? 0.55 : 0,
      crickets: night && !has('cbd', 'laneways', 'neon', 'station', 'airport', 'industrial', 'carpark') ? 0.6 : 0,
      surf: has('beach') ? 1 : has('harbour') ? 0.45 : 0,
      city: has('cbd', 'laneways', 'neon', 'station', 'stadium', 'airport', 'industrial', 'carpark', 'themepark') ? 1 : 0,
      wind: has('alpine', 'outback', 'mountain') ? 1 : has('farmland', 'beach') ? 0.5 : 0.2,
      rain: def.weather === 'rain' || def.mutator === 'rain' ? 1 : 0,
    };
    this.musicSeed = (def.seed ?? 7) >>> 0 || 7;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.rain.gain.setTargetAtTime(this.amb.rain * 0.22, t, 0.5);
    this.hum.gain.setTargetAtTime(this.amb.city * 0.2, t, 0.5);
    this.airWind.gain.setTargetAtTime(this.amb.wind * 0.12, t, 0.5);
    this.surf.gain.setTargetAtTime(this.amb.surf * 0.12, t, 0.5);
    ((this.surf as GainNode & { lfo?: GainNode }).lfo!).gain.setTargetAtTime(this.amb.surf * 0.1, t, 0.5);
  }

  /** Called every rendered frame. */
  update(dt: number, car: CarAudio | null) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.ambientTick(t);
    if (!car || this.mode === 'menu' || this.mode === 'paused') return;

    // ── RPM with gears ──
    const v = Math.abs(car.speed);
    let g = 0;
    while (g < GEAR_TOP.length - 1 && v > GEAR_TOP[g]) g++;
    if (g !== this.gear) { this.shiftDip = g > this.gear ? 0.12 : 0.05; this.gear = g; }
    const lo = g === 0 ? 0 : GEAR_TOP[g - 1] * 0.92;
    const frac = Math.min(1.05, (v - lo) / (GEAR_TOP[g] - lo));
    const load = car.grounded ? car.throttle : car.throttle * 1.4;
    const target = (g === 0 ? 900 : 2700) + frac * (g === 0 ? 6100 : 4300) + (car.grounded ? 0 : 900 * car.throttle) + (v < 1 ? 1400 * car.throttle : 0);
    this.rpm += (target - this.rpm) * Math.min(1, dt * (this.shiftDip > 0 ? 6 : 14));
    this.shiftDip = Math.max(0, this.shiftDip - dt);
    const f = this.rpm / 30;
    this.eng.a.frequency.setTargetAtTime(f, t, 0.02);
    this.eng.b.frequency.setTargetAtTime(f, t, 0.02);
    this.eng.sub.frequency.setTargetAtTime(f / 2, t, 0.02);
    this.eng.filter.frequency.setTargetAtTime(500 + load * 2200 + this.rpm * 0.18 + (car.boosting ? 1500 : 0), t, 0.03);
    const eg = (0.18 + 0.32 * load + 0.08 * frac) * (this.shiftDip > 0 ? 0.45 : 1);
    this.eng.gain.gain.setTargetAtTime(eg, t, 0.03);

    // ── tyres, surface, wind ──
    const slip = Math.abs(car.slip);
    const skid = car.grounded ? Math.min(1, Math.max(0, (slip - 2.2) / 7) + (car.drifting && v > 6 ? 0.35 : 0) + (car.brake > 0.5 && v > 8 ? 0.25 : 0)) : 0;
    const soft = /grass|gravel|dirt|sand|snow|mud/.test(car.surface);
    this.skid.gain.setTargetAtTime(skid * (soft ? 0.12 : 0.3), t, 0.04);
    (this.skid as GainNode & { f?: BiquadFilterNode }).f!.frequency.setTargetAtTime(soft ? 700 : 1900 + slip * 30, t, 0.05);
    this.rumble.gain.setTargetAtTime(car.grounded ? Math.min(0.45, v / 70) * (soft ? 1 : 0.25) : 0, t, 0.05);
    this.wind.gain.setTargetAtTime(Math.min(0.32, (v * v) / 4200), t, 0.1);
  }

  // ── one-shots ──────────────────────────────────────────────────────────
  countdown(go: boolean) { this.tone(go ? 1046 : 523, go ? 0.42 : 0.16, 'square', 0.22); if (go) this.tone(1568, 0.42, 'triangle', 0.12, 0.0); }
  /** delta < 0 means ahead of the comparison time. */
  checkpoint(delta: number | null) {
    const ahead = delta == null || delta <= 0;
    const base = ahead ? 880 : 440;
    this.tone(base, 0.12, 'triangle', 0.3);
    this.tone(ahead ? base * 1.5 : base * 0.84, 0.2, 'triangle', 0.25, 0.09);
  }
  finish(pb: boolean) {
    const notes = pb ? [523, 659, 784, 1046, 1318] : [523, 659, 784];
    notes.forEach((n, i) => this.tone(n, i === notes.length - 1 ? 0.7 : 0.14, 'triangle', 0.26, i * 0.1));
  }
  boost() {
    const ctx = this.ctx; if (!ctx) return;
    const src = this.noiseSrc();
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3;
    const t = ctx.currentTime;
    f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(3500, t + 0.45);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    src.connect(f).connect(g).connect(this.sfxBus); src.start(t); src.stop(t + 0.65);
  }
  impact(strength: number) {
    const ctx = this.ctx; if (!ctx) return;
    const k = Math.min(1, strength / 25);
    const t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.18);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.6 * k + 0.1, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    o.connect(g).connect(this.sfxBus); o.start(t); o.stop(t + 0.3);
    const src = this.noiseSrc();
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.4 * k, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    src.connect(f).connect(ng).connect(this.sfxBus); src.start(t); src.stop(t + 0.2);
  }
  respawn() { this.tone(660, 0.08, 'sine', 0.2); this.tone(990, 0.14, 'sine', 0.18, 0.07); }
  click() { this.tone(1400, 0.035, 'square', 0.06); }

  // ── internals ──────────────────────────────────────────────────────────
  private gainTo(dest: AudioNode, v: number): GainNode {
    const g = this.ctx!.createGain(); g.gain.value = v; g.connect(dest); return g;
  }
  private noiseSrc(): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource(); s.buffer = this.noise; s.loop = true;
    s.loopStart = Math.random(); s.loopEnd = s.loopStart + 0.9;
    return s;
  }
  private noiseLayer(type: BiquadFilterType, freq: number, q: number, dest: AudioNode): GainNode {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(f).connect(g).connect(dest);
    src.start(0, Math.random() * 1.5);
    (g as GainNode & { f?: BiquadFilterNode }).f = f;
    return g;
  }
  private tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, bus?: AudioNode) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus ?? this.sfxBus); o.start(t); o.stop(t + dur + 0.05);
  }
  private chirp(t: number, f0: number, f1: number, dur: number, vol: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.ambBus); o.start(t); o.stop(t + dur + 0.02);
  }
  private ambientTick(t: number) {
    if (this.mode === 'menu') return;
    if (this.amb.birds > 0 && t > this.nextBird) {
      const n = 2 + Math.floor(Math.random() * 4), base = 2200 + Math.random() * 2200;
      for (let i = 0; i < n; i++) this.chirp(t + i * 0.11, base, base * (1.2 + Math.random() * 0.5), 0.07, 0.05 * this.amb.birds);
      this.nextBird = t + (1.2 + Math.random() * 4) / this.amb.birds;
    }
    if (this.amb.crickets > 0 && t > this.nextCricket) {
      for (let i = 0; i < 6; i++) this.chirp(t + i * 0.045, 4600, 4500, 0.03, 0.025 * this.amb.crickets);
      this.nextCricket = t + 0.7 + Math.random() * 1.6;
    }
  }

  /** Generative music: a minor progression whose root follows the track seed. */
  private scheduleMusic() {
    const ctx = this.ctx;
    if (!ctx || this.vols.music <= 0) { if (ctx) this.musicNext = ctx.currentTime + 0.1; return; }
    const bpm = this.mode === 'race' ? 118 : 96;
    const step = 60 / bpm / 2; // 8th notes
    const root = 45 + (this.musicSeed % 7); // A2..E3
    const prog = [[0, 3, 7], [-4, 0, 3], [-9, -5, -2], [-2, 2, 5]];
    while (this.musicNext < ctx.currentTime + 0.25) {
      const s = this.musicStep, t = this.musicNext;
      const chord = prog[Math.floor(s / 16) % 4];
      const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
      if (this.mode === 'race' || this.mode === 'replay') {
        if (s % 2 === 0) this.tone(hz(root + chord[0] - 12), step * 1.6, 'triangle', 0.5, t - ctx.currentTime, this.musicBus);
        if (s % 4 === 2) this.hat(t, 0.25);
        if (s % 8 === 0) this.kick(t);
      } else if (this.mode === 'menu') {
        if (s % 16 === 0) chord.forEach((c) => this.pad(t, hz(root + c + 12), step * 16));
        const arp = [0, 1, 2, 1, 2, 0, 2, 1];
        if ((s * 7 + this.musicSeed) % 5 !== 0) this.tone(hz(root + chord[arp[s % 8]] + 24), step * 0.9, 'triangle', 0.18, t - ctx.currentTime, this.musicBus);
      }
      this.musicStep++;
      this.musicNext += step;
    }
  }
  private pad(t: number, freq: number, dur: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.06, t + dur * 0.3); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    o.connect(f).connect(g).connect(this.musicBus); o.start(t); o.stop(t + dur + 0.05);
  }
  private kick(t: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.7, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(this.musicBus); o.start(t); o.stop(t + 0.25);
  }
  private hat(t: number, vol: number) {
    const ctx = this.ctx!;
    const s = this.noiseSrc();
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    s.connect(f).connect(g).connect(this.musicBus); s.start(t); s.stop(t + 0.06);
  }
}
