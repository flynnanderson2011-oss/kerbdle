/**
 * Admin panel (only for accounts with the admin role; every function it calls
 * re-checks that on the server and writes to the audit log).
 */
import { rpc, supa } from '../net/supa';
import { LOCATION_IDS, LOCATIONS, MUTATOR_LABELS, MUTATORS } from '../sim/locations';
import type { TrackDef } from '../sim/track';
import { esc } from './online';

export interface AdminCtx {
  toast(msg: string, kind?: 'good' | 'bad' | 'info'): void;
  watchReplay(replay: string, who: string): void;
  /** re-simulate a replay in this browser and return the simulated finish time in ms (null if it never finishes) */
  resim(replay: string): Promise<number | null>;
  driveTrack(def: TrackDef): void;
  buildFromSeed(day: string, seed: number, location: string | null, mutator: string | null): Promise<TrackDef>;
  physicsVersion(): string;
}

type Sec = 'dash' | 'schedule' | 'boards' | 'cheat' | 'users' | 'creators' | 'economy' | 'seasons' | 'videos' | 'announce' | 'settings' | 'audit';
const SECS: [Sec, string][] = [['dash', 'Dashboard'], ['schedule', 'Daily schedule'], ['boards', 'Leaderboards'], ['cheat', 'Anti-cheat'], ['users', 'Users'], ['creators', 'Creators'], ['economy', 'Economy'], ['seasons', 'Seasons'], ['videos', 'Videos'], ['announce', 'Announcements'], ['settings', 'Settings'], ['audit', 'Audit log']];
const fmt = (ms: number) => (ms / 1000).toFixed(3);
const today = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
const J = (v: unknown) => esc(JSON.stringify(v, null, 1));

export class AdminPanel {
  readonly el: HTMLElement;
  private sec: Sec = 'dash';
  private body!: HTMLElement;

  constructor(parent: HTMLElement, private ctx: AdminCtx) {
    this.el = document.createElement('div');
    this.el.className = 'admin hidden';
    this.el.innerHTML = `<div class="admin-nav"><div class="logo">KERB<span>DLE</span> admin</div>${SECS.map(([k, l]) => `<button data-sec="${k}">${l}</button>`).join('')}<button data-x="close" class="close">Close</button></div><div class="admin-body"></div>`;
    parent.appendChild(this.el);
    this.body = this.el.querySelector('.admin-body')!;
    this.el.addEventListener('click', (e) => void this.click(e.target as HTMLElement));
  }

  open(sec: Sec = 'dash') { this.el.classList.remove('hidden'); void this.go(sec); }
  close() { this.el.classList.add('hidden'); }

  private async go(sec: Sec) {
    this.sec = sec;
    this.el.querySelectorAll('[data-sec]').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.sec === sec));
    this.body.innerHTML = '<p class="note">Loading…</p>';
    try { this.body.innerHTML = await this.render(sec); } catch (e) { this.body.innerHTML = `<p class="note">${esc((e as Error).message)}</p>`; }
  }

  private v(id: string) { return (this.body.querySelector('#' + id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null)?.value ?? ''; }
  private c(id: string) { return (this.body.querySelector('#' + id) as HTMLInputElement | null)?.checked ?? false; }

  private async render(sec: Sec): Promise<string> {
    switch (sec) {
      case 'dash': {
        const d = await rpc<Record<string, unknown>>('admin_dashboard');
        const tile = (k: string, l: string) => `<div><b>${esc(String(d[k] ?? '—'))}</b><span>${l}</span></div>`;
        return `<h2>Dashboard · ${esc(String(d.day))}</h2><div class="statgrid">${tile('players_today', 'Players today')}${tile('runs_today', 'Runs posted today')}${tile('signups_today', 'New sign-ups (24 h)')}${tile('users', 'Total accounts')}${tile('flagged', 'Flagged runs waiting')}${tile('pending_verify', 'Runs awaiting re-sim')}${tile('applications', 'Creator applications')}${tile('paint_queue', 'Paint designs to review')}</div>
          <p class="note">Live multiplayer rooms aren't stored, so they aren't counted here.</p>`;
      }
      case 'schedule': {
        const { data } = await supa().from('daily').select('*').gte('day', today()).order('day');
        return `<h2>Daily schedule</h2><p class="note">A new track drops at 4:00 pm AEST (06:00 UTC). Empty days use the generator with the secret seed. Queue a day to pick its place and mutator, or a whole custom track.</p>
          <table class="lb"><thead><tr><th>Day</th><th>Place</th><th>Mutator</th><th>Custom track</th><th></th></tr></thead><tbody>${(data ?? []).map((r) => `<tr><td>${esc(r.day)}</td><td>${esc(r.location ?? 'auto')}</td><td>${esc(r.mutator ?? 'auto')}</td><td>${r.track ? 'yes' : ''}</td><td>${r.day > today() ? `<button class="mini" data-x="unschedule" data-day="${esc(r.day)}">Remove</button>` : ''}<button class="mini" data-x="preview-day" data-day="${esc(r.day)}">Drive</button></td></tr>`).join('') || '<tr><td colspan="5" class="dim">Nothing queued</td></tr>'}</tbody></table>
          <h3>Queue a day</h3>
          <div class="form-row"><input id="s-day" type="date" min="${today()}"><select id="s-loc"><option value="">Auto place</option>${LOCATION_IDS.map((l) => `<option value="${l}">${esc(LOCATIONS[l].label)}</option>`).join('')}</select><select id="s-mut"><option value="">Auto mutator</option><option value="none">None</option>${MUTATORS.map((m) => `<option value="${m}">${esc(MUTATOR_LABELS[m])}</option>`).join('')}</select></div>
          <textarea id="s-json" rows="5" placeholder="Optional: paste track JSON (see TRACK_SCHEMA.md) to use a hand-made track"></textarea>
          <div class="btn-row"><button class="btn small" data-x="validate-json">Check + drive JSON</button><button class="btn small" data-x="preview-new">Preview + drive</button><button class="btn primary small" data-x="schedule">Save to queue</button></div>
          <h3>Describe a track (Claude API)</h3>
          <textarea rows="2" disabled placeholder="e.g. a fast coastal track with a big jump over the water and two hairpins"></textarea>
          <p class="note">Prompt-to-track needs an Anthropic API key kept on a server (never in the browser). Add one as a Supabase Edge Function secret and this box turns on; see README → Prompt-to-track. Until then, paste track JSON above.</p>`;
      }
      case 'boards': {
        return `<h2>Leaderboards</h2><div class="form-row"><input id="b-day" type="date" value="${today()}"><button class="btn small" data-x="load-board">Load</button><button class="btn small" data-x="close-day">Recalculate this day</button></div><div id="b-out"></div>`;
      }
      case 'cheat': {
        const rows = await rpc<{ run_id: number; username: string; track_id: string; time_ms: number; reasons: string[]; created_at: string; user_id: string; is_bot: boolean; banned: boolean }[]>('admin_flagged');
        return `<h2>Anti-cheat review</h2>
          <div class="btn-row"><button class="btn small" data-x="verify-pending">Re-simulate pending runs in this browser</button></div><div id="verify-out" class="note"></div>
          <table class="lb"><thead><tr><th>Run</th><th>Driver</th><th>Track</th><th>Time</th><th>Why</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr><td>${r.run_id}</td><td>${esc(r.username ?? '?')}${r.is_bot ? ' (bot)' : ''}${r.banned ? ' (banned)' : ''}</td><td>${esc(r.track_id)}</td><td class="mono">${fmt(r.time_ms)}</td><td>${esc(r.reasons.join(', '))}</td><td class="lb-act">
            <button class="mini" data-x="watch" data-run="${r.run_id}" data-who="${esc(r.username ?? '')}">Watch</button><button class="mini" data-x="resim" data-run="${r.run_id}">Re-sim</button>
            <button class="mini" data-x="run" data-act="clear" data-run="${r.run_id}">Clear</button><button class="mini" data-x="run" data-act="remove" data-run="${r.run_id}">Remove</button>
            <button class="mini" data-x="user" data-act="bot" data-user="${r.user_id}">Bot</button><button class="mini" data-x="user" data-act="ban" data-user="${r.user_id}">Ban</button></td></tr>`).join('') || '<tr><td colspan="6" class="dim">Nothing flagged</td></tr>'}</tbody></table>`;
      }
      case 'users': {
        return `<h2>Users</h2><div class="form-row"><input id="u-q" placeholder="Name or user id"><button class="btn small" data-x="find-users">Search</button></div><div id="u-out"></div>`;
      }
      case 'creators': {
        const apps = await rpc<{ id: number; username: string; name: string; why: string; links: string; status: string }[]>('admin_applications');
        const paints = await rpc<{ id: string; name: string; price: number; colors: { body: string; roof: string }; livery_url: string | null; creator: string; status: string; featured: boolean; sales: number }[]>('admin_paints', { p_status: 'all' });
        return `<h2>Creators</h2><h3>Applications</h3><table class="lb"><tbody>${apps.map((a) => `<tr><td>${esc(a.username ?? '?')}<br><small>${esc(a.name)}</small></td><td>${esc(a.why)}<br><small>${esc(a.links ?? '')}</small></td><td>${esc(a.status)}</td><td>${a.status === 'pending' ? `<button class="mini" data-x="app" data-ok="1" data-id="${a.id}">Approve</button><button class="mini" data-x="app" data-ok="0" data-id="${a.id}">Reject</button>` : ''}</td></tr>`).join('') || '<tr><td class="dim">No applications</td></tr>'}</tbody></table>
          <h3>Paints</h3><table class="lb"><tbody>${paints.map((p) => `<tr><td><span class="sw" style="display:inline-block;width:34px;height:22px;background:linear-gradient(135deg,${esc(p.colors.body)} 60%,${esc(p.colors.roof)} 60%)"></span> ${p.livery_url ? `<a href="${esc(p.livery_url)}" target="_blank" rel="noopener">livery</a>` : ''}</td><td>${esc(p.name)}<br><small>${esc(p.creator ?? 'Kerbdle')} · ${p.sales} sold</small></td><td>${esc(p.status)}${p.featured ? ' · featured' : ''}</td>
            <td class="lb-act"><input id="price-${esc(p.id)}" type="number" value="${p.price}" style="width:80px"><input id="why-${esc(p.id)}" placeholder="reason" style="width:110px">
            ${p.status === 'pending' ? `<button class="mini" data-x="paint" data-act="approve" data-id="${esc(p.id)}">Approve</button><button class="mini" data-x="paint" data-act="reject" data-id="${esc(p.id)}">Reject</button>` : ''}
            ${p.status === 'approved' ? `<button class="mini" data-x="paint" data-act="price" data-id="${esc(p.id)}">Set price</button><button class="mini" data-x="paint" data-act="${p.featured ? 'unfeature' : 'feature'}" data-id="${esc(p.id)}">${p.featured ? 'Unfeature' : 'Feature'}</button><button class="mini" data-x="paint" data-act="remove" data-id="${esc(p.id)}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table>`;
      }
      case 'economy': {
        const s = await rpc<Record<string, unknown>>('admin_settings');
        const log = await rpc<{ username: string; amount: number; reason: string; ref: string; created_at: string }[]>('admin_coin_log', { p_limit: 100 });
        return `<h2>Economy</h2>
          <label class="col">Coin rewards<textarea id="e-coins" rows="4">${J(s.coin_rewards)}</textarea></label><button class="btn small" data-x="set" data-key="coin_rewards" data-src="e-coins">Save coin rewards</button>
          <label class="col">Season points by rank (1st first)<textarea id="e-pts" rows="3">${J(s.season_points)}</textarea></label><button class="btn small" data-x="set" data-key="season_points" data-src="e-pts">Save points table</button>
          <label class="col">Season-end coin rewards (top N → coins)<textarea id="e-srw" rows="2">${J(s.season_rewards)}</textarea></label><button class="btn small" data-x="set" data-key="season_rewards" data-src="e-srw">Save season rewards</button>
          <h3>Coin log</h3><table class="lb"><tbody>${log.map((r) => `<tr><td>${esc(r.created_at.slice(0, 16).replace('T', ' '))}</td><td>${esc(r.username ?? '?')}</td><td class="mono">${r.amount > 0 ? '+' : ''}${r.amount}</td><td>${esc(r.reason)}</td><td class="dim">${esc(r.ref)}</td></tr>`).join('')}</tbody></table>`;
      }
      case 'seasons': {
        const { data } = await supa().from('seasons').select('*').order('id', { ascending: false });
        return `<h2>Seasons</h2><table class="lb"><tbody>${(data ?? []).map((s) => `<tr><td>${s.id}</td><td><input id="sn-${s.id}" value="${esc(s.name)}"></td><td><input id="ss-${s.id}" type="date" value="${s.starts}"></td><td><input id="se-${s.id}" type="date" value="${s.ends}"></td><td>${esc(s.status)}</td><td><button class="mini" data-x="season-save" data-id="${s.id}">Save</button>${s.status === 'active' ? `<button class="mini" data-x="season-end" data-id="${s.id}">End now</button>` : ''}</td></tr>`).join('')}</tbody></table>
          <h3>New season</h3><div class="form-row"><input id="sn-new" placeholder="Name"><input id="ss-new" type="date"><input id="se-new" type="date"><button class="btn small" data-x="season-save" data-id="new">Create</button></div>
          <p class="note">Ending a season archives the standings, pays the season-end coins, gives profile badges to the top players and starts the next 6-week season.</p>`;
      }
      case 'videos': {
        const s = await rpc<Record<string, { youtube_channel?: string; youtube_playlist?: string; live?: boolean; live_url?: string; live_platform?: string }>>('admin_settings');
        const vs = s.videos ?? {};
        const { data } = await supa().from('video_jobs').select('*').order('day', { ascending: false }).limit(30);
        const key = await rpc<string>('admin_render_key');
        return `<h2>Videos</h2>
          <table class="lb"><thead><tr><th>Day</th><th>Status</th><th></th></tr></thead><tbody>${(data ?? []).map((j) => `<tr><td>${esc(j.day)}</td><td>${esc(j.status)}${j.error ? ' · ' + esc(j.error) : ''}</td><td>${j.url ? `<a class="mini" href="${esc(j.url)}" target="_blank" rel="noopener">Download</a><button class="mini" data-x="yt-copy" data-day="${esc(j.day)}">Copy YouTube text</button>` : ''}</td></tr>`).join('') || '<tr><td class="dim" colspan="3">No renders yet. One is queued each time a day closes.</td></tr>'}</tbody></table>
          <p class="note">Renders run in GitHub Actions (.github/workflows/daily-video.yml). To re-render a day, open the workflow on GitHub and use "Run workflow" with that date.</p>
          <h3>Channel + livestream</h3>
          <label class="row">YouTube channel id (starts UC…) <input id="v-ch" value="${esc(vs.youtube_channel ?? '')}"></label>
          <label class="row">Or playlist id <input id="v-pl" value="${esc(vs.youtube_playlist ?? '')}"></label>
          <label class="row">Stream is live <input id="v-live" type="checkbox" ${vs.live ? 'checked' : ''}></label>
          <label class="row">Stream link (YouTube or Twitch) <input id="v-url" value="${esc(vs.live_url ?? '')}"></label>
          <button class="btn small" data-x="save-videos">Save</button>
          <h3>Render key</h3><p class="note">Add this as a GitHub Actions secret named <b>KERBDLE_RENDER_KEY</b> so the video renderer and the run verifier can report back. Keep it private.</p><input readonly value="${esc(key)}" class="mono" style="width:100%">`;
      }
      case 'announce':
        return `<h2>Announcements</h2><textarea id="a-text" rows="3" maxlength="280" placeholder="Shown at the top of the main menu"></textarea><div class="form-row"><select id="a-kind"><option value="info">Info</option><option value="warn">Warning</option><option value="good">Good news</option></select><button class="btn small" data-x="announce">Post</button><button class="btn small" data-x="announce-clear">Clear banner</button></div>`;
      case 'settings': {
        const s = await rpc<Record<string, unknown>>('admin_settings');
        const f = (s.features ?? {}) as Record<string, unknown>;
        return `<h2>Settings</h2>
          <label class="row">Maintenance mode (stops posting times) <input id="st-maint" type="checkbox" ${s.maintenance === true ? 'checked' : ''}></label>
          <label class="row">Multiplayer on <input id="st-mp" type="checkbox" ${f.multiplayer !== false ? 'checked' : ''}></label>
          <label class="row">Shop on <input id="st-shop" type="checkbox" ${f.shop !== false ? 'checked' : ''}></label>
          <label class="row">Creator program on <input id="st-cr" type="checkbox" ${f.creators !== false ? 'checked' : ''}></label>
          <label class="row">Sign-in buttons (only providers you've set up in Supabase) <input id="st-oauth" value="${esc(((f.oauth as string[]) ?? []).join(','))}" placeholder="google,discord"></label>
          <button class="btn small" data-x="save-settings">Save</button>
          <h3>Fastest allowed time</h3><label class="row">Runs faster than this (ms) are flagged <input id="st-min" type="number" value="${esc(String(s.min_time_ms ?? 20000))}"></label><button class="btn small" data-x="set-num" data-key="min_time_ms" data-src="st-min">Save</button>
          <h3>Physics version</h3><p class="note">Current game: <b class="mono">${esc(this.ctx.physicsVersion())}</b> · required now: <b class="mono">${esc(String(s.physics_version ?? 'none'))}</b>. Require it after changing handling so old clients can't post.</p>
          <div class="btn-row"><button class="btn small" data-x="require-physics">Require current version</button><button class="btn small" data-x="clear-physics">Accept any version</button></div>
          <h3>Blocked words (names + chat)</h3><textarea id="st-prof" rows="3">${esc(((s.profanity as string[]) ?? []).join(', '))}</textarea><button class="btn small" data-x="save-prof">Save word list</button>
          <p class="note">The daily drop time is fixed at 06:00 UTC (4 pm AEST) by the scheduled job in schema.sql.</p>`;
      }
      case 'audit': {
        const rows = await rpc<{ admin: string; action: string; target: string; detail: unknown; created_at: string }[]>('admin_audit_log', { p_limit: 200 });
        return `<h2>Audit log</h2><table class="lb"><tbody>${rows.map((r) => `<tr><td>${esc(r.created_at.slice(0, 19).replace('T', ' '))}</td><td>${esc(r.admin ?? '?')}</td><td>${esc(r.action)}</td><td>${esc(r.target ?? '')}</td><td class="dim">${r.detail ? esc(JSON.stringify(r.detail)).slice(0, 120) : ''}</td></tr>`).join('') || '<tr><td class="dim">Nothing yet</td></tr>'}</tbody></table>`;
      }
    }
  }

  private async click(t: HTMLElement) {
    const secBtn = t.closest('[data-sec]') as HTMLElement | null;
    if (secBtn) { void this.go(secBtn.dataset.sec as Sec); return; }
    const b = t.closest('[data-x]') as HTMLElement | null;
    if (!b) return;
    const d = b.dataset;
    const ok = (m: string) => this.ctx.toast(m, 'good');
    try {
      switch (d.x) {
        case 'close': this.close(); break;
        case 'run': await rpc('admin_run_action', { p_run: Number(d.run), p_action: d.act }); ok('Done'); void this.go(this.sec); break;
        case 'user': {
          const arg = d.act === 'ban' ? 'Banned from the review queue' : d.act === 'coins' ? `${this.v('coins-' + d.user)}|${this.v('reason-' + d.user) || 'admin grant'}` : d.act === 'role' ? this.v('role-' + d.user) : null;
          await rpc('admin_user_action', { p_user: d.user, p_action: d.act, p_arg: arg });
          ok('Done');
          if (this.sec === 'users') await this.findUsers(); else void this.go(this.sec);
          break;
        }
        case 'watch': { const r = await rpc<string | null>('get_replay', { p_run: Number(d.run) }); if (r) { this.close(); this.ctx.watchReplay(r, d.who || 'Flagged run'); } else this.ctx.toast('No replay stored', 'info'); break; }
        case 'resim': {
          const r = await rpc<string | null>('get_replay', { p_run: Number(d.run) });
          if (!r) { this.ctx.toast('No replay stored', 'info'); break; }
          const ms = await this.ctx.resim(r);
          const res = await rpc<string>('verify_run', { p_run: Number(d.run), p_sim_ms: ms });
          this.ctx.toast(`Re-sim ${ms != null ? fmt(ms) : 'did not finish'} → ${res}`, res === 'verified' ? 'good' : 'bad');
          void this.go(this.sec);
          break;
        }
        case 'verify-pending': await this.verifyPending(); break;
        case 'find-users': await this.findUsers(); break;
        case 'app': await rpc('admin_review_application', { p_id: Number(d.id), p_approve: d.ok === '1', p_reason: null }); ok('Saved'); void this.go('creators'); break;
        case 'paint': await rpc('admin_paint_action', { p_id: d.id, p_action: d.act, p_price: Number(this.v('price-' + d.id)) || 0, p_reason: this.v('why-' + d.id) || null }); ok('Saved'); void this.go('creators'); break;
        case 'set': await rpc('admin_set_setting', { p_key: d.key, p_value: JSON.parse(this.v(d.src!)) }); ok('Saved'); break;
        case 'set-num': await rpc('admin_set_setting', { p_key: d.key, p_value: Number(this.v(d.src!)) }); ok('Saved'); break;
        case 'save-videos': await rpc('admin_set_setting', { p_key: 'videos', p_value: { youtube_channel: this.v('v-ch').trim(), youtube_playlist: this.v('v-pl').trim(), live: this.c('v-live'), live_url: this.v('v-url').trim(), live_platform: /twitch/.test(this.v('v-url')) ? 'twitch' : 'youtube' } }); ok('Saved'); break;
        case 'yt-copy': {
          const text = `Kerbdle daily ${d.day}: every player racing at once #Shorts\n\nA new track drops every day at 4 pm AEST. This is every driver from ${d.day}, all on track at the same time, with the top 5 and who had the most attempts.\n\nPlay free: https://kerbdle.netlify.app\n\n#kerbdle #racing #dailygame #shorts`;
          await navigator.clipboard.writeText(text); ok('Title + description copied');
          break;
        }
        case 'announce': await rpc('admin_announce', { p_text: this.v('a-text'), p_kind: this.v('a-kind') }); ok('Posted'); break;
        case 'announce-clear': await rpc('admin_announce', { p_text: '', p_kind: 'info' }); ok('Cleared'); break;
        case 'save-settings': {
          await rpc('admin_set_setting', { p_key: 'maintenance', p_value: this.c('st-maint') });
          await rpc('admin_set_setting', { p_key: 'features', p_value: { multiplayer: this.c('st-mp'), shop: this.c('st-shop'), creators: this.c('st-cr'), oauth: this.v('st-oauth').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean) } });
          ok('Saved');
          break;
        }
        case 'require-physics': await rpc('admin_set_setting', { p_key: 'physics_version', p_value: this.ctx.physicsVersion() }); ok('Saved'); void this.go('settings'); break;
        case 'clear-physics': await rpc('admin_set_setting', { p_key: 'physics_version', p_value: null }); ok('Saved'); void this.go('settings'); break;
        case 'save-prof': await rpc('admin_set_setting', { p_key: 'profanity', p_value: this.v('st-prof').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean) }); ok('Saved'); break;
        case 'season-save': {
          const id = d.id === 'new' ? null : Number(d.id);
          const k = d.id;
          await rpc('admin_season', { p_id: id, p_name: this.v('sn-' + k), p_starts: this.v('ss-' + k), p_ends: this.v('se-' + k), p_rewards: null });
          ok('Saved'); void this.go('seasons');
          break;
        }
        case 'season-end': { const n = await rpc<number>('admin_end_season', { p_id: Number(d.id) }); ok(`Season ended, ${n} players ranked`); void this.go('seasons'); break; }
        case 'load-board': await this.loadBoard(); break;
        case 'close-day': { const n = await rpc<number>('admin_close_day', { p_day: this.v('b-day') }); ok(`Recalculated: ${n} ranked`); break; }
        case 'unschedule': await rpc('admin_unschedule', { p_day: d.day }); ok('Removed'); void this.go('schedule'); break;
        case 'schedule': {
          const json = this.v('s-json').trim();
          await rpc('admin_schedule', { p_day: this.v('s-day'), p_location: this.v('s-loc') || null, p_mutator: this.v('s-mut') || null, p_track: json ? JSON.parse(json) : null });
          ok('Queued'); void this.go('schedule');
          break;
        }
        case 'validate-json': {
          const def = JSON.parse(this.v('s-json')) as TrackDef;
          if (def.version !== 2 || !Array.isArray(def.points) || def.points.length < 4) throw new Error('Track JSON needs version 2 and at least 4 points (see TRACK_SCHEMA.md)');
          this.close(); this.ctx.driveTrack({ ...def, id: 'admin-preview' });
          break;
        }
        case 'preview-new': case 'preview-day': {
          const day = d.day || this.v('s-day');
          if (!day) throw new Error('Pick a day first');
          const info = await rpc<{ seed: number; location: string | null; mutator: string | null; track: TrackDef | null }>('get_daily', { p_day: day });
          const def = info.track ? { ...info.track, id: 'admin-preview' } : await this.ctx.buildFromSeed(day, info.seed, d.x === 'preview-new' ? this.v('s-loc') || info.location : info.location, d.x === 'preview-new' ? this.v('s-mut') || info.mutator : info.mutator);
          this.close(); this.ctx.driveTrack({ ...def, id: 'admin-preview' });
          break;
        }
      }
    } catch (e) { this.ctx.toast((e as Error).message, 'bad'); }
  }

  private async findUsers() {
    const rows = await rpc<{ id: string; username: string; role: string; is_bot: boolean; banned: boolean; coins: number; runs: number; created_at: string }[]>('admin_users', { p_query: this.v('u-q').trim() });
    const out = this.body.querySelector('#u-out')!;
    out.innerHTML = `<table class="lb"><tbody>${rows.map((u) => `<tr><td>${esc(u.username ?? '(no name)')}<br><small class="mono">${u.id.slice(0, 8)}</small></td><td>${u.coins} coins · ${u.runs} runs</td>
      <td><select id="role-${u.id}">${['player', 'creator', 'admin'].map((r) => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select><button class="mini" data-x="user" data-act="role" data-user="${u.id}">Set role</button></td>
      <td class="lb-act"><button class="mini" data-x="user" data-act="${u.banned ? 'unban' : 'ban'}" data-user="${u.id}">${u.banned ? 'Unban' : 'Ban'}</button><button class="mini" data-x="user" data-act="${u.is_bot ? 'unbot' : 'bot'}" data-user="${u.id}">${u.is_bot ? 'Not a bot' : 'Mark bot'}</button><button class="mini" data-x="user" data-act="reset_username" data-user="${u.id}">Reset name</button>
      <input id="coins-${u.id}" type="number" placeholder="±coins" style="width:70px"><input id="reason-${u.id}" placeholder="reason" style="width:90px"><button class="mini" data-x="user" data-act="coins" data-user="${u.id}">Grant</button></td></tr>`).join('') || '<tr><td class="dim">No one found</td></tr>'}</tbody></table>`;
  }

  private async loadBoard() {
    const rows = await rpc<{ run_id: number; username: string; time_ms: number; status: string; reasons: string[] }[]>('admin_runs', { p_track: 'daily-' + this.v('b-day') });
    this.body.querySelector('#b-out')!.innerHTML = `<table class="lb"><tbody>${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.username ?? '?')}</td><td class="mono">${fmt(r.time_ms)}</td><td>${esc(r.status)}${r.reasons.length ? ' · ' + esc(r.reasons.join(', ')) : ''}</td><td class="lb-act"><button class="mini" data-x="watch" data-run="${r.run_id}" data-who="${esc(r.username ?? '')}">Watch</button>${r.status === 'removed' || r.status === 'rejected' ? `<button class="mini" data-x="run" data-act="restore" data-run="${r.run_id}">Restore</button>` : `<button class="mini" data-x="run" data-act="remove" data-run="${r.run_id}">Remove</button>`}</td></tr>`).join('') || '<tr><td class="dim">No runs</td></tr>'}</tbody></table>`;
  }

  private async verifyPending() {
    const out = this.body.querySelector('#verify-out')!;
    const list = await rpc<{ id: number; track_id: string; time_ms: number; physics: string; replay: string }[]>('pending_runs', { p_limit: 50 });
    let done = 0, bad = 0, skipped = 0;
    for (const r of list) {
      if (r.physics !== this.ctx.physicsVersion()) { skipped++; continue; }
      out.textContent = `Re-simulating ${done + 1} of ${list.length}…`;
      const ms = await this.ctx.resim(r.replay);
      const res = await rpc<string>('verify_run', { p_run: r.id, p_sim_ms: ms });
      done++; if (res !== 'verified') bad++;
    }
    out.textContent = `Checked ${done}: ${done - bad} verified, ${bad} flagged${skipped ? `, ${skipped} skipped (older physics version)` : ''}.`;
  }
}
