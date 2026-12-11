/**
 * Multiplayer over Supabase Realtime (no separate server needed).
 *
 *  - Quick play fills public rooms of up to 10; private lobbies use a 6-letter code.
 *  - The host (first in the room) picks the place and starts. Everyone builds
 *    the same seeded track locally, then the host sends GO once all have loaded.
 *  - Each car broadcasts its pose 10× a second; other cars are drawn from those,
 *    slightly behind real time so they move smoothly.
 *  - Times here don't go on the daily board, but podiums earn coins.
 */
import type { RealtimeChannel } from '@supabase/supabase-js';
import { api, session, supa } from '../net/supa';
import { LOCATION_IDS, LOCATIONS, MUTATOR_LABELS, MUTATORS, type LocationId, type Mutator } from '../sim/locations';
import type { Q4, V3 } from '../sim/sim';
import type { TrackDef } from '../sim/track';
import type { Renderer } from './renderer';
import { esc } from './online';

export interface MpCtx {
  name(): string;
  paint(): string;
  buildTrack(seed: number, location: LocationId, mutator: Mutator): Promise<TrackDef>;
  loadRace(def: TrackDef): Promise<void>;
  startRace(): void;
  toMenu(): void;
  openSheet(title: string, html: string): void;
  closeSheet(): void;
  sheetBody(): HTMLElement | null;
  toast(msg: string, kind?: 'good' | 'bad' | 'info'): void;
  renderer: Renderer;
  hudEl: HTMLElement;
  profanity(s: string): string;
}

interface Player { key: string; name: string; paint: string; at: number; phase: string }
interface Remote { name: string; color: number; samples: { at: number; p: V3; q: Q4; pr: number }[]; finish: number | null; progress: number; left: boolean }

const COLORS = [0xff5a1f, 0x2f7fe0, 0xf2c230, 0x1fb3b0, 0xe0482b, 0x9b6bff, 0x5f8f6e, 0xff8fab, 0xf3f1ec, 0x8ed16f];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class Multiplayer {
  private ch: RealtimeChannel | null = null;
  private key = Math.random().toString(36).slice(2, 10);
  private joinedAt = Date.now();
  code = '';
  isPublic = false;
  players: Player[] = [];
  state: 'idle' | 'lobby' | 'loading' | 'racing' | 'results' = 'idle';
  private chat: { from: string; text: string }[] = [];
  private remotes = new Map<string, Remote>();
  private loaded = new Set<string>();
  private raceId = '';
  private race: { seed: number; location: LocationId; mutator: Mutator } | null = null;
  private goTimer = 0;
  private lastSend = 0;
  private myFinish: number | null = null;
  private firstFinishAt = 0;
  private board: HTMLElement;
  private pick: { location: LocationId | 'random'; mutator: Mutator | 'none' } = { location: 'random', mutator: 'none' };

  constructor(private ctx: MpCtx) {
    this.board = document.createElement('div');
    this.board.className = 'mp-board hidden';
    ctx.hudEl.appendChild(this.board);
  }

  get active() { return this.state === 'racing' || this.state === 'loading'; }
  private isHost() { return this.players.length > 0 && [...this.players].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key))[0].key === this.key; }

  // ── menus ──────────────────────────────────────────────────────────────
  showMenu() {
    if (this.state !== 'idle') { this.showLobby(); return; }
    this.ctx.openSheet('Multiplayer', `
      <p class="note">Race up to 9 other people live on the same track. Podiums earn coins; times don't go on the daily board.</p>
      <div class="btn-row"><button class="btn primary" data-m="quick">Quick play</button><button class="btn" data-m="create">Create private lobby</button></div>
      <div class="form-row" style="margin-top:14px"><input id="mp-code" maxlength="6" placeholder="Lobby code" style="text-transform:uppercase"><button class="btn small" data-m="join">Join</button></div>`);
  }

  showLobby() {
    const host = this.isHost();
    const me = this.key;
    this.ctx.openSheet(this.isPublic ? 'Quick play' : `Lobby ${this.code}`, `
      ${this.isPublic ? '' : `<p class="note">Share this code: <b class="mono" style="font-size:20px">${this.code}</b></p>`}
      <div class="mp-players">${this.players.map((p, i) => `<div class="mp-p ${p.key === me ? 'me' : ''}"><i style="background:#${COLORS[i % 10].toString(16).padStart(6, '0')}"></i>${esc(p.name)}${i === 0 ? ' <small>host</small>' : ''}</div>`).join('')}</div>
      <p class="note">${this.players.length} / 10 racers</p>
      ${host ? `<div class="form-row"><select id="mp-loc"><option value="random">Random place</option>${LOCATION_IDS.map((id) => `<option value="${id}" ${this.pick.location === id ? 'selected' : ''}>${esc(LOCATIONS[id].label)}</option>`).join('')}</select>
        <select id="mp-mut"><option value="none">No mutator</option>${MUTATORS.map((m) => `<option value="${m}" ${this.pick.mutator === m ? 'selected' : ''}>${esc(MUTATOR_LABELS[m])}</option>`).join('')}</select></div>
        <div class="btn-row"><button class="btn primary" data-m="start">Start race</button><button class="btn small" data-m="leave">Leave</button></div>`
        : `<p class="note">Waiting for the host to start…</p><div class="btn-row"><button class="btn small" data-m="leave">Leave</button></div>`}
      <div class="eyebrow" style="margin-top:14px">Chat</div>
      <div class="mp-chat" id="mp-chat">${this.chat.map((c) => `<div><b>${esc(c.from)}</b> ${esc(c.text)}</div>`).join('')}</div>
      <div class="form-row"><input id="mp-msg" maxlength="140" placeholder="Say something"><button class="btn small" data-m="send">Send</button></div>`);
    const c = this.ctx.sheetBody()?.querySelector('#mp-chat'); if (c) c.scrollTop = 1e9;
  }

  async handleClick(t: HTMLElement): Promise<boolean> {
    const b = t.closest('[data-m]') as HTMLElement | null;
    if (!b) return false;
    const body = this.ctx.sheetBody();
    const v = (id: string) => (body?.querySelector('#' + id) as HTMLInputElement | null)?.value.trim() ?? '';
    try {
      switch (b.dataset.m) {
        case 'quick': await this.quickPlay(); break;
        case 'create': await this.join(Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''), false); break;
        case 'join': { const c = v('mp-code').toUpperCase(); if (!/^[A-Z0-9]{6}$/.test(c)) throw new Error('Codes are 6 letters or numbers'); await this.join(c, false); break; }
        case 'start': {
          this.pick.location = v('mp-loc') as LocationId | 'random';
          this.pick.mutator = v('mp-mut') as Mutator | 'none';
          const location = this.pick.location === 'random' ? LOCATION_IDS[Math.floor(Math.random() * 20)] : this.pick.location;
          const msg = { seed: Math.floor(Math.random() * 2 ** 31), location, mutator: this.pick.mutator, raceId: Math.random().toString(36).slice(2, 8) };
          this.send('start', msg);
          await this.onStart(msg);
          break;
        }
        case 'send': { const text = this.ctx.profanity(v('mp-msg')); if (!text) break; const m = { from: this.ctx.name(), text }; this.chat.push(m); this.send('chat', m); this.showLobby(); break; }
        case 'leave': await this.leave(); this.ctx.closeSheet(); break;
        case 'lobby': this.backToLobby(); break;
        default: return false;
      }
    } catch (e) { this.ctx.toast((e as Error).message, 'bad'); }
    return true;
  }

  // ── channel plumbing ───────────────────────────────────────────────────
  private async quickPlay() {
    for (let n = 1; n <= 8; n++) {
      const ok = await this.join(`quick-${n}`, true, true);
      if (ok) return;
    }
    throw new Error('All quick-play rooms are full. Try a private lobby.');
  }

  /** returns false (and leaves) if a public room is full or mid-race */
  private join(code: string, isPublic: boolean, checkFull = false): Promise<boolean> {
    return new Promise((resolve, reject) => {
      void this.leave();
      this.code = code; this.isPublic = isPublic; this.chat = []; this.players = []; this.joinedAt = Date.now();
      const ch = supa().channel('kerbdle-mp:' + code, { config: { presence: { key: this.key }, broadcast: { self: false } } });
      this.ch = ch;
      let first = true;
      ch.on('presence', { event: 'sync' }, () => {
        const st = ch.presenceState<Player>();
        this.players = Object.values(st).map((arr) => arr[0]).filter(Boolean).sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
        if (first) {
          first = false;
          const others = this.players.filter((p) => p.key !== this.key);
          if (checkFull && (others.length >= 10 || others.some((p) => p.phase === 'racing' || p.phase === 'loading'))) { void this.leave(); resolve(false); return; }
          this.state = 'lobby';
          this.showLobby();
          resolve(true);
          return;
        }
        for (const [k, r] of this.remotes) if (!this.players.some((p) => p.key === k)) r.left = true;
        if (this.state === 'lobby' && !this.ctx.sheetBody()?.querySelector('#mp-msg:focus')) this.showLobby();
        this.maybeGo();
      });
      ch.on('broadcast', { event: 'chat' }, ({ payload }) => { this.chat.push(payload as { from: string; text: string }); if (this.state === 'lobby') this.showLobby(); else this.ctx.toast(`${payload.from}: ${payload.text}`, 'info'); });
      ch.on('broadcast', { event: 'start' }, ({ payload }) => { void this.onStart(payload); });
      ch.on('broadcast', { event: 'loaded' }, ({ payload }) => { if (payload.raceId === this.raceId) { this.loaded.add(payload.key); this.maybeGo(); } });
      ch.on('broadcast', { event: 'go' }, ({ payload }) => { if (payload.raceId === this.raceId) this.onGo(); });
      ch.on('broadcast', { event: 'pose' }, ({ payload }) => this.onPose(payload));
      ch.on('broadcast', { event: 'finish' }, ({ payload }) => this.onFinish(payload));
      ch.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') await this.track('lobby');
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') { reject(new Error('Could not connect to multiplayer. Check your connection.')); }
      });
    });
  }

  private track(phase: string) {
    return this.ch?.track({ key: this.key, name: this.ctx.name(), paint: this.ctx.paint(), at: this.joinedAt, phase } satisfies Player);
  }
  private send(event: string, payload: Record<string, unknown>) { void this.ch?.send({ type: 'broadcast', event, payload }); }

  async leave() {
    const ch = this.ch;
    this.ch = null;
    if (ch) { try { await ch.untrack(); } catch { /* ignore */ } await supa().removeChannel(ch); }
    this.state = 'idle';
    this.remotes.clear();
    this.ctx.renderer.setGhosts([]);
    this.board.classList.add('hidden');
  }

  // ── race ───────────────────────────────────────────────────────────────
  private async onStart(m: { seed: number; location: LocationId; mutator: Mutator; raceId: string }) {
    this.raceId = m.raceId;
    this.race = { seed: m.seed, location: m.location, mutator: m.mutator };
    this.loaded.clear();
    this.myFinish = null; this.firstFinishAt = 0;
    this.state = 'loading';
    void this.track('loading');
    this.ctx.openSheet('Get ready', `<p class="note">Building ${esc(LOCATIONS[m.location].label)}${m.mutator !== 'none' ? ' · ' + esc(MUTATOR_LABELS[m.mutator]) : ''}…</p>`);
    const def = await this.ctx.buildTrack(m.seed, m.location, m.mutator);
    if (this.raceId !== m.raceId) return;
    await this.ctx.loadRace({ ...def, id: 'mp-' + m.raceId });
    // remote cars
    this.remotes.clear();
    const list: { name: string; color: number; opacity: number }[] = [];
    this.players.forEach((p, i) => {
      if (p.key === this.key) return;
      const r: Remote = { name: p.name, color: COLORS[i % 10], samples: [], finish: null, progress: 0, left: false };
      this.remotes.set(p.key, r);
      list.push({ name: p.name, color: r.color, opacity: 0.85 });
    });
    this.ctx.renderer.setGhosts(list);
    this.loaded.add(this.key);
    this.send('loaded', { key: this.key, raceId: m.raceId });
    if (this.isHost()) this.goTimer = window.setTimeout(() => this.sendGo(), 20000);
    this.maybeGo();
  }

  private maybeGo() {
    if (this.state !== 'loading' || !this.isHost()) return;
    if (this.players.every((p) => this.loaded.has(p.key))) this.sendGo();
  }
  private sendGo() {
    if (this.state !== 'loading') return;
    clearTimeout(this.goTimer);
    this.send('go', { raceId: this.raceId });
    this.onGo();
  }
  private onGo() {
    if (this.state !== 'loading') return;
    this.state = 'racing';
    void this.track('racing');
    this.ctx.closeSheet();
    this.board.classList.remove('hidden');
    this.ctx.startRace();
  }

  /** called every frame by the game while racing */
  tick(now: number, me: { p: V3; q: Q4; progress: number; raceTime: number }) {
    if (this.state !== 'racing') return;
    if (now - this.lastSend > 100) {
      this.lastSend = now;
      this.send('pose', { k: this.key, p: [me.p.x, me.p.y, me.p.z].map((x) => +x.toFixed(2)), q: [me.q.x, me.q.y, me.q.z, me.q.w].map((x) => +x.toFixed(4)), pr: +me.progress.toFixed(4) });
    }
    let i = 0;
    const renderAt = now - 150;
    for (const r of this.remotes.values()) {
      const s = r.samples;
      let pose: { p: V3; q: Q4 } | null = null;
      if (!r.left && s.length) {
        let a = s[0], b = s[s.length - 1];
        for (let j = s.length - 1; j > 0; j--) if (s[j - 1].at <= renderAt) { a = s[j - 1]; b = s[j]; break; }
        const k = b.at === a.at ? 1 : Math.min(1, Math.max(0, (renderAt - a.at) / (b.at - a.at)));
        const L = (x: number, y: number) => x + (y - x) * k;
        let qb = b.q; if (a.q.x * b.q.x + a.q.y * b.q.y + a.q.z * b.q.z + a.q.w * b.q.w < 0) qb = { x: -b.q.x, y: -b.q.y, z: -b.q.z, w: -b.q.w };
        const q = { x: L(a.q.x, qb.x), y: L(a.q.y, qb.y), z: L(a.q.z, qb.z), w: L(a.q.w, qb.w) };
        const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
        pose = { p: { x: L(a.p.x, b.p.x), y: L(a.p.y, b.p.y), z: L(a.p.z, b.p.z) }, q: { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n } };
      }
      this.ctx.renderer.poseGhost(i++, pose?.p ?? null, pose?.q ?? null, true);
    }
    // live board: finished first (by time), then by progress
    const rows = [{ name: this.ctx.name() + ' (you)', finish: this.myFinish, progress: me.progress, me: true }, ...[...this.remotes.values()].map((r) => ({ name: r.name, finish: r.finish, progress: r.left ? -1 : r.progress, me: false }))]
      .sort((a, b) => (a.finish != null && b.finish != null ? a.finish - b.finish : a.finish != null ? -1 : b.finish != null ? 1 : b.progress - a.progress));
    this.board.innerHTML = rows.map((r, j) => `<div class="${r.me ? 'me' : ''}"><span>${j + 1}</span>${esc(r.name)}${r.finish != null ? `<b>${r.finish.toFixed(3)}</b>` : r.progress < 0 ? '<b>left</b>' : ''}</div>`).join('');
    // results once everyone is done, or 45 s after the first finisher
    const allDone = [...this.remotes.values()].every((r) => r.finish != null || r.left) && this.myFinish != null;
    if (allDone || (this.firstFinishAt && now - this.firstFinishAt > 45000)) this.showResults();
  }

  private onPose(m: { k: string; p: number[]; q: number[]; pr: number }) {
    const r = this.remotes.get(m.k);
    if (!r) return;
    r.samples.push({ at: performance.now(), p: { x: m.p[0], y: m.p[1], z: m.p[2] }, q: { x: m.q[0], y: m.q[1], z: m.q[2], w: m.q[3] }, pr: m.pr });
    if (r.samples.length > 12) r.samples.shift();
    r.progress = m.pr;
  }

  private onFinish(m: { k: string; time: number; raceId: string }) {
    if (m.raceId !== this.raceId) return;
    const r = this.remotes.get(m.k);
    if (r) r.finish = m.time;
    if (!this.firstFinishAt) this.firstFinishAt = performance.now();
  }

  /** the game calls this when the local car crosses the line */
  localFinished(time: number) {
    if (this.state !== 'racing' || this.myFinish != null) return;
    this.myFinish = time;
    if (!this.firstFinishAt) this.firstFinishAt = performance.now();
    this.send('finish', { k: this.key, time, raceId: this.raceId });
    this.ctx.toast('Finished. Waiting for the others…', 'info');
  }

  private async showResults() {
    if (this.state !== 'racing') return;
    this.state = 'results';
    void this.track('lobby');
    this.board.classList.add('hidden');
    const rows = [{ name: this.ctx.name(), time: this.myFinish, me: true }, ...[...this.remotes.values()].map((r) => ({ name: r.name, time: r.finish, me: false }))]
      .sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
    const pos = rows.findIndex((r) => r.me) + 1;
    let coins = 0;
    if (this.myFinish != null && (await session())) {
      try { coins = await api.mpResult(`${this.code}-${this.raceId}`, pos, rows.length, Math.round(this.myFinish * 1000)); } catch { /* offline */ }
    }
    this.ctx.toMenu();
    this.ctx.renderer.setGhosts([]);
    this.ctx.openSheet('Results', `
      <table class="lb"><tbody>${rows.map((r, i) => `<tr class="${r.me ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td class="mono">${r.time != null ? r.time.toFixed(3) : 'DNF'}</td></tr>`).join('')}</tbody></table>
      ${coins ? `<p class="note">+${coins} coins for the podium.</p>` : ''}
      <div class="btn-row"><button class="btn primary" data-m="lobby">Back to lobby</button><button class="btn" data-m="leave">Leave</button></div>`);
  }

  private backToLobby() {
    this.state = 'lobby';
    void this.track('lobby');
    this.showLobby();
  }
}
