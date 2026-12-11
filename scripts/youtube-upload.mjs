// Optional: uploads a rendered video to YouTube (off unless you add the secrets).
//   YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN  (OAuth, set up once — see README)
//   node scripts/youtube-upload.mjs file.mp4 "title" "description"
import { readFileSync, statSync } from 'node:fs';
const [file, title, description] = process.argv.slice(2);
const { YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN, YT_PRIVACY = 'unlisted' } = process.env;
if (!YT_CLIENT_ID || !YT_CLIENT_SECRET || !YT_REFRESH_TOKEN) { console.log('YouTube secrets not set; skipping upload.'); process.exit(0); }
const tok = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: YT_CLIENT_ID, client_secret: YT_CLIENT_SECRET, refresh_token: YT_REFRESH_TOKEN, grant_type: 'refresh_token' }) })).json();
if (!tok.access_token) { console.error('Could not get a YouTube access token', tok); process.exit(1); }
const meta = { snippet: { title, description, tags: ['kerbdle', 'racing', 'daily game'], categoryId: '20' }, status: { privacyStatus: YT_PRIVACY, selfDeclaredMadeForKids: false } };
const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
  method: 'POST', headers: { authorization: `Bearer ${tok.access_token}`, 'content-type': 'application/json', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(statSync(file).size) }, body: JSON.stringify(meta) });
const loc = init.headers.get('location');
if (!loc) { console.error('Upload init failed', await init.text()); process.exit(1); }
const put = await fetch(loc, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: readFileSync(file) });
const res = await put.json();
console.log('uploaded: https://youtu.be/' + res.id);
