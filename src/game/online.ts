/**
 * Accounts, coins, garage + shop, achievements, seasons, creators, videos.
 * Everything here talks to Supabase through src/net/supa.ts. If the network
 * is down the game keeps working offline and these screens say so.
 */
import { api, ensureUser, ONLINE_ENABLED, type Profile, type PublicInfo, session, type ShopItem, supa, type Wallet } from '../net/supa';
import { PAINTS, paintCatalog, type PaintSpec } from './renderer';

export interface OnlineCtx {
  openSheet(title: string, html: string): void;
  closeSheet(): void;
  sheetBody(): HTMLElement | null;
  toast(msg: string, kind?: 'good' | 'bad' | 'info'): void;
  previewPaint(spec: PaintSpec | string): void;
  equippedChanged(id: string): void;
  openGarage(mode: 'garage' | 'shop'): void;
  openPaintEditor(): void;
  openAdmin(): void;
  menu: HTMLElement;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmt = (ms: number) => { const t = ms / 1000; const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(3).padStart(6, '0')}`; };

const BUILTIN: ShopItem[] = PAINTS.map((p, i) => ({
  id: p.id, name: p.name, price: i < 2 ? 0 : [150, 150, 250, 300, 400, 600][i - 2], colors: { body: hex(p.body), roof: hex(p.roof), stripe: hex(p.stripe) },
  livery_url: null, creator: null, creator_id: null, featured: ['wattle', 'chalk', 'surf'].includes(p.id), sales: 0, created_at: '', owned: i < 2,
}));
function hex(n: number) { return '#' + n.toString(16).padStart(6, '0'); }

export class Online {
  pub: PublicInfo | null = null;
  wallet: Wallet | null = null;
  shop: ShopItem[] = BUILTIN;
  email: string | null = null;
  isAnon = true;
  online = false;
  private garageSel: string | null = null;
  private shopTab: 'featured' | 'new' | 'popular' | 'creator' = 'featured';

  constructor(private ctx: OnlineCtx) {
    try {
      const cached = JSON.parse(localStorage.getItem('kerbdle.shop') ?? 'null') as ShopItem[] | null;
      if (cached?.length) this.shop = cached;
    } catch { /* ignore */ }
    this.fillCatalog();
  }

  get equipped(): string {
    return this.wallet?.equipped ?? (localStorage.getItem('kerble.paint') || 'harbour');
  }
  owns(id: string) {
    const it = this.shop.find((s) => s.id === id);
    return !!it && (it.price === 0 || it.owned || !!this.wallet?.owned.includes(id));
  }

  /** Boot: public info, session, wallet, shop. Never throws. */
  async init(): Promise<void> {
    if (!ONLINE_ENABLED) return;
    try {
      this.pub = await withTimeout(api.public(), 6000);
      this.online = true;
    } catch { this.online = false; return; }
    supa().auth.onAuthStateChange((_e, s) => {
      this.email = s?.user?.email ?? null;
      this.isAnon = !s || !!s.user.is_anonymous;
      void this.refreshWallet();
    });
    const s = await session();
    this.email = s?.user?.email ?? null;
    this.isAnon = !s || !!s.user.is_anonymous;
    await Promise.all([this.refreshWallet(), this.refreshShop()]);
    this.renderMenuBits();
  }

  async refreshWallet() {
    if (!this.online) return;
    try { this.wallet = (await session()) ? await api.wallet() : null; } catch { /* keep */ }
    this.renderMenuBits();
  }
  async refreshShop() {
    if (!this.online) return;
    try {
      this.shop = await api.shop();
      localStorage.setItem('kerbdle.shop', JSON.stringify(this.shop));
      this.fillCatalog();
    } catch { /* keep cached */ }
  }
  private fillCatalog() {
    for (const it of this.shop) paintCatalog.set(it.id, { body: it.colors.body, roof: it.colors.roof, stripe: it.colors.stripe, livery: it.livery_url });
  }

  /** coins pill, name chip, announcement + live banners */
  renderMenuBits() {
    const m = this.ctx.menu;
    const coins = m.querySelector('#coins');
    if (coins) coins.textContent = this.wallet ? String(this.wallet.coins) : '0';
    const name = this.wallet?.username || 'Guest';
    const nm = m.querySelector('#me-name'); if (nm) nm.textContent = name;
    const ini = m.querySelector('#me-initial'); if (ini) ini.textContent = (name[0] || 'G').toUpperCase();
    const ban = m.querySelector('#banner') as HTMLElement | null;
    if (ban) {
      const bits: string[] = [];
      if (this.pub?.maintenance === true) bits.push(`<div class="banner warn">Maintenance: times can't be posted right now.</div>`);
      if (this.pub?.announcement) bits.push(`<div class="banner ${esc(this.pub.announcement.kind)}">${esc(this.pub.announcement.text)}</div>`);
      if (this.pub?.videos?.live) bits.push(`<button class="banner live" data-a="videos"><b>LIVE</b> The official stream is on now. Watch</button>`);
      ban.innerHTML = bits.join('');
    }
    const shopTile = m.querySelector('[data-a="shop"] .soon') as HTMLElement | null; shopTile?.remove();
    for (const k of ['multiplayer', 'videos']) (m.querySelector(`[data-a="${k}"] .soon`) as HTMLElement | null)?.remove();
  }

  // ── profile ────────────────────────────────────────────────────────────
  async showProfile() {
    const w = this.wallet;
    const name = w?.username || '';
    const ach = this.pub?.achievements ?? [];
    const have = new Set(w?.achievements ?? []);
    this.ctx.openSheet('Profile', `
      ${!this.online ? `<p class="note">You're offline. Your times and stats are saved on this device and you can still race.</p>` : ''}
      <div class="profile-head"><span class="avatar big">${esc((name || 'G')[0].toUpperCase())}</span><div>
        <b>${esc(name || 'Guest')}</b>
        <small>${!this.online ? 'Offline' : this.email ? `Signed in as ${esc(this.email)}` : w ? 'Guest account on this device. Add your email to keep it.' : 'Pick a name to go on the leaderboards.'}</small>
        ${w ? `<small>${w.coins} coins · ${esc(w.role)}${w.badges.length ? ' · ' + w.badges.map(esc).join(', ') : ''}</small>` : ''}
      </div></div>
      ${this.online ? `
      <div class="form-row"><input id="o-name" maxlength="16" placeholder="Driver name (3–16 letters, numbers or _)" value="${esc(name)}"><button class="btn small" data-o="save-name">${name ? 'Change name' : 'Save name'}</button></div>
      <div class="eyebrow" style="margin-top:18px">Account</div>
      ${this.email ? `<div class="btn-row"><button class="btn small" data-o="sign-out">Sign out</button></div>` : `
        <p class="note">Signing in keeps your name, coins and paints across devices.</p>
        <div class="form-row"><input id="o-email" type="email" placeholder="you@example.com"><button class="btn small" data-o="${w ? 'link-email' : 'magic'}">${w ? 'Save account' : 'Email me a sign-in link'}</button></div>
        ${w ? `<button class="link" data-o="magic">Already have an account? Sign in with email instead</button>` : ''}
        ${(this.pub?.features as unknown as { oauth?: string[] })?.oauth?.length ? `<div class="btn-row">${(this.pub!.features as unknown as { oauth: string[] }).oauth.map((p) => `<button class="btn small" data-o="oauth" data-provider="${esc(p)}">Continue with ${esc(p[0].toUpperCase() + p.slice(1))}</button>`).join('')}</div>` : ''}`}
      <div class="eyebrow" style="margin-top:18px">Achievements</div>
      <div class="badges">${ach.map((a) => `<div class="badge ${have.has(a.id) ? 'ok' : ''}"><b>${esc(a.name)}</b><small>${esc(a.description)}</small></div>`).join('')}</div>
      <div id="o-stats" class="note">Loading your stats…</div>
      <div class="eyebrow" style="margin-top:18px">Creators</div>
      ${this.creatorBlock()}
      ${w?.role === 'admin' ? `<div class="btn-row" style="margin-top:14px"><button class="btn primary" data-o="admin">Open admin panel</button></div>` :
        `<details style="margin-top:14px"><summary class="note">Have an admin code?</summary><div class="form-row"><input id="o-code" placeholder="Code"><button class="btn small" data-o="claim">Claim</button></div></details>`}
      ` : ''}`);
    if (!this.online || !w) { const st = this.ctx.sheetBody()?.querySelector('#o-stats'); if (st) st.textContent = ''; return; }
    try {
      const p = await api.profile();
      const st = this.ctx.sheetBody()?.querySelector('#o-stats') as HTMLElement | null;
      if (st) { st.className = ''; st.innerHTML = this.statsHtml(p); }
    } catch { /* ignore */ }
  }

  statsHtml(p: Profile): string {
    return `<div class="eyebrow" style="margin-top:18px">Online stats</div>
      <div class="statgrid">
        <div><b>${p.runs}</b><span>Runs posted</span></div>
        <div><b>${p.days}</b><span>Days raced</span></div>
        <div><b>${p.best_rank ? '#' + p.best_rank : '—'}</b><span>Best daily rank</span></div>
        <div><b>${p.wins}</b><span>Daily wins</span></div>
        <div><b>${p.mp?.races ?? 0}</b><span>Multiplayer races</span></div>
        <div><b>${p.mp?.wins ?? 0} / ${p.mp?.podiums ?? 0}</b><span>MP wins / podiums</span></div>
      </div>
      ${p.mp?.avg ? `<p class="note">Average multiplayer position: ${p.mp.avg}</p>` : ''}
      <h3>Daily placements</h3>
      ${p.placements.length ? `<table class="lb"><tbody>${p.placements.map((x) => `<tr><td>${esc(x.day)}</td><td>#${x.rank}</td><td class="mono">${fmt(x.time_ms)}</td><td class="mono dim">+${x.points} pts</td></tr>`).join('')}</tbody></table>` : '<p class="note">Placements appear after each day closes at 4 pm AEST.</p>'}
      <h3>Season points</h3>
      ${p.seasons.length ? `<table class="lb"><tbody>${p.seasons.map((x) => `<tr><td>${esc(x.season)}</td><td class="mono">${x.points} pts</td></tr>`).join('')}</tbody></table>` : '<p class="note">No season points yet.</p>'}`;
  }

  private creatorBlock(): string {
    const w = this.wallet;
    if (!w) return `<p class="note">Save a driver name first, then you can apply to make paints for the shop.</p>`;
    if (w.role === 'creator' || w.role === 'admin') return `<p class="note">You're a creator. Design paints, then submit them for review. Approved paints go in the shop with your name on them.</p>
      <div class="btn-row"><button class="btn" data-o="editor">Open paint editor</button><button class="btn small" data-o="my-creator">My creator page</button></div>`;
    if (w.application === 'pending') return `<p class="note">Your creator application is waiting for review.</p>`;
    return `${w.application === 'rejected' ? '<p class="note">Your last application wasn’t approved. You can apply again.</p>' : ''}
      <details><summary class="link">Apply to be a creator</summary>
        <div class="form-col"><input id="c-name" maxlength="60" placeholder="Name or studio"><textarea id="c-why" rows="3" maxlength="1000" placeholder="Why do you want to make paints?"></textarea><input id="c-links" maxlength="500" placeholder="Links to past work (optional)"><button class="btn small" data-o="apply">Send application</button></div>
      </details>`;
  }

  // ── garage + shop (rendered into the garage side panel) ────────────────
  garageHtml(mode: 'garage' | 'shop'): string {
    const eq = this.equipped;
    const sel = this.garageSel ?? eq;
    const it = this.shop.find((s) => s.id === sel);
    const swatch = (s: ShopItem) => `<span class="sw" style="background:linear-gradient(135deg,${esc(s.colors.body)} 60%,${esc(s.colors.roof)} 60%)">${s.livery_url ? '<i class="liv"></i>' : ''}</span>`;
    const card = (s: ShopItem) => `<button class="paint ${s.id === sel ? 'on' : ''}" data-paint="${esc(s.id)}">${swatch(s)}<span>${esc(s.name)}${s.creator ? `<small>by ${esc(s.creator)}</small>` : ''}</span>${this.owns(s.id) ? (s.id === eq ? '<em>On</em>' : '') : `<em class="price"><i class="coin"></i>${s.price}</em>`}</button>`;
    let list: ShopItem[];
    if (mode === 'garage') list = this.shop.filter((s) => this.owns(s.id));
    else {
      const notOwned = this.shop;
      const feat = notOwned.filter((s) => s.featured);
      list = this.shopTab === 'featured' ? (feat.length ? feat : notOwned)
        : this.shopTab === 'new' ? [...notOwned].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
        : this.shopTab === 'popular' ? [...notOwned].sort((a, b) => b.sales - a.sales)
        : [...notOwned].filter((s) => s.creator).sort((a, b) => (a.creator || '').localeCompare(b.creator || ''));
    }
    const action = !it ? '' : this.owns(it.id)
      ? (it.id === eq ? `<button class="btn" disabled>Equipped</button>` : `<button class="btn primary" data-o="equip" data-id="${esc(it.id)}">Equip</button>`)
      : `<button class="btn primary" data-o="buy" data-id="${esc(it.id)}">Buy for ${it.price} coins</button>`;
    return `<div class="sheet-head"><h2>${mode === 'garage' ? 'Garage' : 'Shop'}</h2><button class="icon-btn" data-a="close-garage" aria-label="Back"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <div class="seg"><button class="${mode === 'garage' ? 'on' : ''}" data-o="mode-garage">My paints</button><button class="${mode === 'shop' ? 'on' : ''}" data-o="mode-shop">Shop</button><span class="pill"><i class="coin"></i><b>${this.wallet?.coins ?? 0}</b></span></div>
      ${mode === 'shop' ? `<div class="seg small">${(['featured', 'new', 'popular', 'creator'] as const).map((t) => `<button class="${this.shopTab === t ? 'on' : ''}" data-o="tab" data-tab="${t}">${{ featured: 'Featured', new: 'New', popular: 'Popular', creator: 'By creator' }[t]}</button>`).join('')}</div>` : ''}
      <div class="paints">${list.length ? list.map(card).join('') : `<p class="note">${mode === 'shop' && this.shopTab === 'creator' ? 'No creator paints yet.' : 'Nothing here yet.'}</p>`}</div>
      ${it ? `<div class="garage-sel"><b>${esc(it.name)}</b>${it.creator ? ` <button class="link" data-o="creator" data-user="${esc(it.creator_id ?? '')}">by ${esc(it.creator)}</button>` : ''}<div class="btn-row">${action}</div></div>` : ''}
      ${!this.online ? `<p class="note">Offline: buying paints needs a connection.</p>` : !this.wallet ? `<p class="note">Save a driver name in Profile to earn coins and buy paints.</p>` : `<p class="note">Earn coins by finishing the daily, setting PBs, placing in the top 100 and multiplayer podiums. Paints are cosmetic only.</p>`}`;
  }

  /** returns true if the click was handled */
  async handleClick(t: HTMLElement, rerenderGarage: (mode?: 'garage' | 'shop') => void): Promise<boolean> {
    const paintBtn = t.closest('[data-paint]') as HTMLElement | null;
    if (paintBtn && paintBtn.closest('.garage-panel')) {
      this.garageSel = paintBtn.dataset.paint!;
      this.ctx.previewPaint(this.garageSel);
      rerenderGarage();
      return true;
    }
    const b = t.closest('[data-o]') as HTMLElement | null;
    if (!b) return false;
    const o = b.dataset.o!;
    const body = this.ctx.sheetBody();
    const val = (id: string) => ((body?.querySelector('#' + id) ?? document.getElementById(id)) as HTMLInputElement | null)?.value?.trim() ?? '';
    try {
      switch (o) {
        case 'mode-garage': rerenderGarage('garage'); break;
        case 'mode-shop': rerenderGarage('shop'); break;
        case 'tab': this.shopTab = b.dataset.tab as typeof this.shopTab; rerenderGarage(); break;
        case 'equip': {
          const id = b.dataset.id!;
          if (this.wallet) { await api.equip(id); this.wallet.equipped = id; }
          localStorage.setItem('kerble.paint', id);
          this.ctx.equippedChanged(id);
          rerenderGarage();
          break;
        }
        case 'buy': {
          if (!this.wallet) { this.ctx.toast('Save a driver name in Profile first', 'info'); break; }
          const id = b.dataset.id!;
          const left = await api.buy(id);
          this.wallet.coins = left;
          this.wallet.owned = [...this.wallet.owned, id];
          await api.equip(id); this.wallet.equipped = id;
          localStorage.setItem('kerble.paint', id);
          this.ctx.equippedChanged(id);
          this.ctx.toast('Bought and equipped', 'good');
          void this.refreshShop();
          this.renderMenuBits();
          rerenderGarage();
          break;
        }
        case 'creator': if (b.dataset.user) await this.showCreator(b.dataset.user); break;
        case 'my-creator': { const s = await session(); if (s) await this.showCreator(s.user.id); break; }
        case 'save-name': {
          await ensureUser();
          const n = await api.setUsername(val('o-name'));
          this.ctx.toast(`You're ${n}`, 'good');
          await this.refreshWallet();
          await this.showProfile();
          break;
        }
        case 'link-email': {
          const email = val('o-email');
          const { error } = await supa().auth.updateUser({ email }, { emailRedirectTo: location.origin + location.pathname });
          if (error) throw new Error(error.message);
          this.ctx.toast('Check your email to confirm. Your account is kept.', 'good');
          break;
        }
        case 'magic': {
          const email = val('o-email');
          if (!email) { this.ctx.toast('Type your email first', 'info'); break; }
          const { error } = await supa().auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
          if (error) throw new Error(error.message);
          this.ctx.toast('Sign-in link sent. Open it on this device.', 'good');
          break;
        }
        case 'oauth': {
          const { error } = await supa().auth.signInWithOAuth({ provider: b.dataset.provider as 'google' | 'discord', options: { redirectTo: location.origin + location.pathname } });
          if (error) throw new Error(error.message);
          break;
        }
        case 'sign-out': await supa().auth.signOut(); this.wallet = null; this.renderMenuBits(); await this.showProfile(); break;
        case 'apply': await api.applyCreator(val('c-name'), val('c-why'), val('c-links')); this.ctx.toast('Application sent', 'good'); await this.refreshWallet(); await this.showProfile(); break;
        case 'editor': this.ctx.openPaintEditor(); break;
        case 'admin': this.ctx.openAdmin(); break;
        case 'claim': await api.claimAdmin(val('o-code')); this.ctx.toast('You are now the admin', 'good'); await this.refreshWallet(); await this.showProfile(); break;
        case 'season': await this.fillSeason(b.dataset.season ? Number(b.dataset.season) : undefined); break;
        default: return false;
      }
    } catch (e) { this.ctx.toast((e as Error).message, 'bad'); }
    return true;
  }

  async showCreator(user: string) {
    const c = await api.creator(user);
    this.ctx.openSheet(`${c.username ?? 'Creator'}`, `<p class="note">${c.designs.length} designs · ${c.sales} sold</p>
      <div class="paints">${c.designs.map((d) => `<div class="paint"><span class="sw" style="background:linear-gradient(135deg,${esc(d.colors.body)} 60%,${esc(d.colors.roof)} 60%)"></span><span>${esc(d.name)}<small>${d.price} coins · ${d.sales} sold</small></span></div>`).join('') || '<p class="note">No approved designs yet.</p>'}</div>`);
  }

  // ── season leaderboard (a tab in the leaderboard sheet) ────────────────
  async fillSeason(season?: number) {
    const el = this.ctx.sheetBody()?.querySelector('#lb-body') as HTMLElement | null;
    if (!el) return;
    if (!this.online) { el.innerHTML = '<p class="note">The season board needs a connection.</p>'; return; }
    el.innerHTML = 'Loading…';
    try {
      const rows = await api.seasonBoard(season);
      const s = this.pub?.season;
      el.className = '';
      el.innerHTML = `${s ? `<p class="note">${esc(s.name)} · ${esc(s.starts)} to ${esc(s.ends)}. Points come from your final daily placement (1st = 100, 2nd = 90, 3rd = 82 … down to rank 100) plus 1 for any finished run.</p>` : ''}
        ${rows.length ? `<table class="lb"><thead><tr><th>#</th><th>Driver</th><th>Points</th></tr></thead><tbody>${rows.map((r) => `<tr class="${r.me ? 'me' : ''}"><td>${r.rank}</td><td>${esc(r.username)}</td><td class="mono">${r.points}</td></tr>`).join('')}</tbody></table>` : '<p class="note">No points yet this season. The first day closes at 4 pm AEST.</p>'}`;
    } catch (e) { el.textContent = (e as Error).message; }
  }

  // ── videos ─────────────────────────────────────────────────────────────
  async showVideos() {
    const v = this.pub?.videos;
    const uploads = v?.youtube_playlist || (v?.youtube_channel?.startsWith('UC') ? 'UU' + v.youtube_channel.slice(2) : '');
    let jobs: { day: string; url: string | null; status: string }[] = [];
    if (this.online) {
      try { const r = await supa().from('video_jobs').select('day,url,status').eq('status', 'done').order('day', { ascending: false }).limit(14); jobs = r.data ?? []; } catch { /* none */ }
    }
    const liveEmbed = v?.live && v.live_url ? embedUrl(v.live_url) : null;
    this.ctx.openSheet('Videos', `
      ${v?.live ? `<div class="banner live"><b>LIVE</b> The official stream is on.</div>${liveEmbed ? `<div class="vid"><iframe src="${esc(liveEmbed)}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>` : v.live_url ? `<a class="btn" href="${esc(v.live_url)}" target="_blank" rel="noopener">Watch the stream</a>` : ''}` : ''}
      <div class="eyebrow" style="margin-top:12px">Daily top 100, all at once</div>
      ${jobs.length ? `<div class="vlist">${jobs.map((j) => `<a class="arch" href="${esc(j.url!)}" target="_blank" rel="noopener"><b>${esc(j.day)}</b><span>Top 100 race</span></a>`).join('')}</div>` : '<p class="note">After each day closes, the top 100 runs are rendered racing at once and posted here.</p>'}
      <div class="eyebrow" style="margin-top:18px">Official channel</div>
      ${uploads ? `<div class="vid"><iframe src="https://www.youtube.com/embed/videoseries?list=${esc(uploads)}" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe></div>` : ''}
      <a class="btn small" href="https://www.youtube.com/@Kerbdle" target="_blank" rel="noopener">Open youtube.com/@Kerbdle</a>`);
  }

  /** after a run is posted: coins + achievement toasts */
  announce(res: { coins: number; achievements: string[]; status: string; reasons: string[] }) {
    if (res.coins > 0) this.ctx.toast(`+${res.coins} coins`, 'good');
    for (const a of res.achievements) {
      const meta = this.pub?.achievements.find((x) => x.id === a);
      this.ctx.toast(`Achievement: ${meta?.name ?? a}`, 'good');
    }
    if (res.status === 'flagged') this.ctx.toast('This run needs a quick review before it shows on the board.', 'info');
    void this.refreshWallet();
  }
}

export function embedUrl(u: string): string | null {
  const yt = /(?:youtube\.com\/(?:watch\?v=|live\/)|youtu\.be\/)([\w-]{6,})/.exec(u);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}?autoplay=1`;
  const tw = /twitch\.tv\/([\w]+)/.exec(u);
  if (tw) return `https://player.twitch.tv/?channel=${tw[1]}&parent=${location.hostname}`;
  return null;
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}
