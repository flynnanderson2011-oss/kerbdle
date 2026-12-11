import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const SINGLE = !!process.env.SINGLE;

/** Writes sw.js with every built file precached, so the game works offline. */
function pwa(): Plugin {
  return {
    name: 'kerbdle-pwa',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const statics = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
      const list = ['./', ...files.map((f) => './' + f), ...statics.map((f) => './' + f)];
      const ver = createHash('sha1').update(list.join('|') + Object.values(bundle).map((b) => ('code' in b ? b.code.length : 0)).join()).digest('hex').slice(0, 10);
      const sw = readFileSync('src/pwa/sw.js', 'utf8').replace('__VERSION__', ver).replace('__PRECACHE__', JSON.stringify(list));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw });
    },
  };
}

/** The single-file build is embedded in other pages, so it skips the PWA bits. */
function stripPwa(): Plugin {
  return {
    name: 'kerbdle-strip-pwa',
    transformIndexHtml: (html) => html.replace(/\s*<link rel="(manifest|apple-touch-icon)"[^>]*>/g, ''),
  };
}

// SINGLE=1 npm run build  -> one self-contained index.html (used for the Claude preview)
export default defineConfig({
  base: './',
  plugins: SINGLE ? [viteSingleFile(), stripPwa()] : [pwa()],
  publicDir: SINGLE ? false : 'public',
  define: { __SINGLE__: JSON.stringify(SINGLE) },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
