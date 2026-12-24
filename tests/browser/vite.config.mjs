// The app with a simulated microphone and silent speakers, for trying it out in a browser:
//   npx vite --config tests/browser/vite.config.mjs
// Then, in the console, once the app is listening:
//   await __perform([[0, 'palm', .9], [1, 'rub', .3], [1.25, 'pop', .8]], { bpm: 100, beats: 4, loops: 2 })
// Rows are [beat, sound, velocity]; the sounds are in fakeMic.js. Set window.__echo = -14 before the
// microphone opens to let the speakers leak into it, that many dB down.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

export default {
  root: here('../..'),
  cacheDir: here('../../node_modules/.vite-browser'),
  define: { __DEV__: 'true' },
  esbuild: { jsx: 'automatic' },
  server: { hmr: false, port: 8093, strictPort: true, host: '127.0.0.1' },
  resolve: { alias: { '@': here('../../src') } },
  plugins: [
    {
      name: 'fake-microphone',
      transformIndexHtml: () => [
        { tag: 'script', children: readFileSync(here('fakeMic.js'), 'utf8'), injectTo: 'head-prepend' },
      ],
    },
  ],
};
