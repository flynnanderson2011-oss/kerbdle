// Renders the "top 100 at once" video for one day.
//   node scripts/render-top100.mjs 2026-12-10 out.mp4 [url]
// Needs the built site served (npx vite preview --port 4173), Playwright's Chromium and ffmpeg.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const [day, outFile = `kerbdle-${day}.mp4`, base = 'http://localhost:4173/'] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) { console.error('usage: render-top100.mjs YYYY-MM-DD [out.mp4] [url]'); process.exit(2); }
const fps = Number(process.env.FPS || 30), n = Number(process.env.TOP_N || 100);

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.error('page error:', e.message));
await page.goto(`${base}?render=${day}&n=${n}&fps=${fps}`, { waitUntil: 'load' });
let last = '';
for (;;) {
  const st = await page.evaluate(() => ({ s: window.__renderStatus || '', ready: !!window.__render?.ready }));
  if (st.s !== last) { console.log(st.s); last = st.s; }
  if (st.ready) break;
  if (st.s.startsWith('error')) { console.error(st.s); process.exit(1); }
  await page.waitForTimeout(1000);
}
const info = await page.evaluate(() => ({ frames: window.__render.frames, cars: window.__render.cars, empty: !!window.__render.empty }));
if (info.empty || !info.frames) { console.log('No finished runs to render for', day); process.exit(3); }
console.log(`rendering ${info.frames} frames with ${info.cars} cars`);

const ff = spawn('ffmpeg', ['-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile], { stdio: ['pipe', 'inherit', 'inherit'] });
for (let i = 0; i < info.frames; i++) {
  const url = await page.evaluate((f) => window.__render.frame(f), i);
  const buf = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % (fps * 5) === 0) console.log(`frame ${i}/${info.frames}`);
}
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
await browser.close();
console.log('wrote', outFile);
