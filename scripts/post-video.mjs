// Posts a rendered Kerbdle video to YouTube (as a Short), TikTok and Instagram (as a Reel).
//   node scripts/post-video.mjs video.mp4 video.json https://public.url/video.mp4
// Each platform runs only if its secrets are set (see README → Auto-posting):
//   YouTube:   YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN
//   TikTok:    TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REFRESH_TOKEN
//   Instagram: IG_USER_ID, IG_ACCESS_TOKEN   (Instagram API with Instagram Login, long-lived token)
// A failure on one platform doesn't stop the others; the exit code is non-zero if any failed.
import { readFileSync, statSync } from 'node:fs';

const [file, metaFile, publicUrl] = process.argv.slice(2);
if (!file || !metaFile) { console.error('usage: post-video.mjs video.mp4 meta.json [public_url]'); process.exit(2); }
const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
const env = process.env;

// ── captions ────────────────────────────────────────────────────────────
const top = (meta.top5 ?? []).map((r, i) => `${i + 1}. ${r.name} ${r.time.toFixed(3)}`).join('\n');
const title = meta.title ?? `KERBDLE ${meta.dateText} · ${meta.place} · ${meta.drivers} drivers at once`;
const body = meta.top5
  ? `Every Kerbdle player on today's track (${meta.place}, ${meta.location}), all racing at once.\n\nTop 5\n${top}\n\nMost attempts: ${meta.most?.username} (${meta.most?.count} tries)\n\nNew track every day at 4 pm AEST. Play free: https://kerbdle.netlify.app`
  : `A new track every day at 4 pm AEST, the same for everyone. Race it, beat the daily top 5, watch everyone's ghost race at once. Play free: https://kerbdle.netlify.app`;
const tags = '#kerbdle #racing #dailygame #browsergame #indiegame';

let failed = 0;
const step = async (name, fn) => {
  try { await fn(); } catch (e) { failed++; console.error(`${name} failed:`, e.message ?? e); }
};
const form = (o) => new URLSearchParams(o);

// ── YouTube (Shorts: vertical and under 3 minutes) ──────────────────────
if (env.YT_REFRESH_TOKEN && env.YT_CLIENT_ID && env.YT_CLIENT_SECRET) await step('YouTube', async () => {
  const tok = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ client_id: env.YT_CLIENT_ID, client_secret: env.YT_CLIENT_SECRET, refresh_token: env.YT_REFRESH_TOKEN, grant_type: 'refresh_token' }) })).json();
  if (!tok.access_token) throw new Error('token: ' + JSON.stringify(tok));
  const snippet = { title: (title + ' #Shorts').slice(0, 100), description: `${body}\n\n${tags} #shorts`, tags: ['kerbdle', 'racing', 'daily game'], categoryId: '20' };
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', headers: { authorization: `Bearer ${tok.access_token}`, 'content-type': 'application/json', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(statSync(file).size) },
    body: JSON.stringify({ snippet, status: { privacyStatus: env.YT_PRIVACY || 'public', selfDeclaredMadeForKids: false } }) });
  const loc = init.headers.get('location');
  if (!loc) throw new Error('init: ' + (await init.text()));
  const res = await (await fetch(loc, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: readFileSync(file) })).json();
  if (!res.id) throw new Error('upload: ' + JSON.stringify(res));
  console.log('YouTube: https://youtube.com/shorts/' + res.id);
});

// ── TikTok (Content Posting API, direct post) ───────────────────────────
if (env.TIKTOK_REFRESH_TOKEN && env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET) await step('TikTok', async () => {
  const tok = await (await fetch('https://open.tiktokapis.com/v2/oauth/token/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ client_key: env.TIKTOK_CLIENT_KEY, client_secret: env.TIKTOK_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: env.TIKTOK_REFRESH_TOKEN }) })).json();
  if (!tok.access_token) throw new Error('token: ' + JSON.stringify(tok));
  const H = { authorization: `Bearer ${tok.access_token}`, 'content-type': 'application/json; charset=UTF-8' };
  const info = await (await fetch('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', { method: 'POST', headers: H })).json();
  const options = info.data?.privacy_level_options ?? ['SELF_ONLY'];
  const privacy = options.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : options[0];
  const size = statSync(file).size;
  const init = await (await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', { method: 'POST', headers: H, body: JSON.stringify({
    post_info: { title: `${title}\n${tags}`.slice(0, 2200), privacy_level: privacy, disable_comment: false, disable_duet: false, disable_stitch: false },
    source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: size, total_chunk_count: 1 } }) })).json();
  const url = init.data?.upload_url;
  if (!url) throw new Error('init: ' + JSON.stringify(init));
  const put = await fetch(url, { method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': String(size), 'content-range': `bytes 0-${size - 1}/${size}` }, body: readFileSync(file) });
  if (!put.ok) throw new Error('upload: HTTP ' + put.status);
  console.log(`TikTok: posted (${privacy})${privacy !== 'PUBLIC_TO_EVERYONE' ? ' — public posts need your TikTok app to pass review' : ''}`);
});

// ── Instagram (Reels via the Instagram API with Instagram Login) ────────
if (env.IG_USER_ID && env.IG_ACCESS_TOKEN && publicUrl) await step('Instagram', async () => {
  const G = 'https://graph.instagram.com/v21.0';
  const create = await (await fetch(`${G}/${env.IG_USER_ID}/media`, { method: 'POST', body: form({ media_type: 'REELS', video_url: publicUrl, caption: `${body}\n\n${tags}`, share_to_feed: 'true', access_token: env.IG_ACCESS_TOKEN }) })).json();
  if (!create.id) throw new Error('container: ' + JSON.stringify(create));
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 6000));
    const st = await (await fetch(`${G}/${create.id}?fields=status_code&access_token=${env.IG_ACCESS_TOKEN}`)).json();
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR') throw new Error('processing failed');
  }
  const pub = await (await fetch(`${G}/${env.IG_USER_ID}/media_publish`, { method: 'POST', body: form({ creation_id: create.id, access_token: env.IG_ACCESS_TOKEN }) })).json();
  if (!pub.id) throw new Error('publish: ' + JSON.stringify(pub));
  console.log('Instagram: posted reel ' + pub.id);
  // keep the long-lived token alive (it lasts 60 days; refreshing resets the clock)
  await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${env.IG_ACCESS_TOKEN}`).catch(() => null);
});

if (!env.YT_REFRESH_TOKEN && !env.TIKTOK_REFRESH_TOKEN && !env.IG_ACCESS_TOKEN) console.log('No platform secrets set; nothing posted.');
process.exit(failed ? 1 : 0);
