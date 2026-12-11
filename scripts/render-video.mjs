// Renders a Kerbdle video by driving the game's render modes in headless Chrome.
//   node scripts/render-video.mjs daily 2026-12-10 out.mp4     — every player at once
//   node scripts/render-video.mjs trailer - trailer.mp4         — the trailer
// Env: FPS (30), SIZE (720x1280 vertical; 1280x720 for landscape), BITRATE (e.g. 1000k to cap size), BASE (http://localhost:4173/)
// Needs the built site served (npx vite preview --port 4173), Playwright's Chromium and ffmpeg.
// Also writes <out>.json with the video's details (top 5, most attempts…) for upload captions.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const [mode, day, outFile] = process.argv.slice(2);
if (!['daily', 'trailer'].includes(mode) || !outFile) { console.error('usage: render-video.mjs daily|trailer YYYY-MM-DD|- out.mp4'); process.exit(2); }
const fps = Number(process.env.FPS || 30);
const [w, h] = (process.env.SIZE || '720x1280').split('x').map(Number);
const base = process.env.BASE || 'http://localhost:4173/';
const url = mode === 'daily' ? `${base}?render=${day}&n=1000&fps=${fps}` : `${base}?trailer=1&fps=${fps}`;

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: w, height: h } });
page.on('pageerror', (e) => console.error('page error:', e.message));
await page.goto(url, { waitUntil: 'load' });
let last = '';
for (;;) {
  const st = await page.evaluate(() => ({ s: window.__renderStatus || '', ready: !!window.__render?.ready }));
  if (st.s !== last) { console.log(st.s); last = st.s; }
  if (st.ready) break;
  if (st.s.startsWith('error')) { console.error(st.s); process.exit(1); }
  await page.waitForTimeout(1000);
}
const info = await page.evaluate(() => ({ frames: window.__render.frames, cars: window.__render.cars, empty: !!window.__render.empty, meta: window.__render.meta ?? null }));
if (info.empty || !info.frames) { console.log('Nothing to render.'); process.exit(3); }
writeFileSync(outFile.replace(/\.mp4$/, '') + '.json', JSON.stringify(info.meta ?? {}, null, 2));
console.log(`rendering ${info.frames} frames at ${w}x${h}`);

const rate = process.env.BITRATE ? ['-b:v', process.env.BITRATE, '-maxrate', process.env.BITRATE, '-bufsize', '2M'] : ['-crf', '21'];
const ff = spawn('ffmpeg', ['-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
  ...(process.env.AUDIO ? ['-i', process.env.AUDIO, '-shortest', '-c:a', 'aac', '-b:a', '96k'] : []),
  '-c:v', 'libx264', '-preset', 'veryfast', ...rate, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile], { stdio: ['pipe', 'inherit', 'inherit'] });
for (let i = 0; i < info.frames; i++) {
  const data = await page.evaluate((f) => window.__render.frame(f), i);
  const buf = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % (fps * 5) === 0) console.log(`frame ${i}/${info.frames}`);
}
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
await browser.close();
console.log('wrote', outFile);
