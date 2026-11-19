// Screenshot the vehicle hangar (/?hangar, src/hangar): each prototype's old and new model
// side by side, into <out>/<proto>[_<view>][_wreck].jpg. Hosts its own Vite server and Chromium
// like vehicle-shots.ts. Run inside nix-shell, via heavy:
//
//   tools/heavy --kind gpu --mem 3 -- npx tsx tools/hangar-shots.ts --gpu golf_cart canoe
//
// Prototypes: ids, or --group 'Aircraft,Boats' (hangar groups), or --changed (every group but
// Unchanged). Options: --out <dir> (default shots/hangar), --view both|before|after (default
// both), --wreck, --water (flood the pad: boats afloat), --walk (stand inside the new model; --yaw turns the survivor), --yaw <rad> --pitch <rad> (orbit angles; default the page's), --zoom <k>
// (multiplies the page's distance), --ui (keep the page's panels in the shot),
// --size WxH (default 1600x900), --half, --png, --gpu, --dry-run, --help.
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(readFileSync(new URL(import.meta.url)).toString().split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const opt = (n: string, d: string) => {
  const i = argv.indexOf(n);
  if (i < 0) return d;
  const v = argv[i + 1];
  if (v === undefined) throw new Error(`${n} needs a value`);
  argv.splice(i, 2);
  return v;
};
const flag = (n: string) => {
  const i = argv.indexOf(n);
  if (i >= 0) argv.splice(i, 1);
  return i >= 0;
};
const out = opt('--out', 'shots/hangar');
const view = opt('--view', 'both');
if (!['both', 'before', 'after'].includes(view)) throw new Error(`--view must be both, before or after, got "${view}"`);
const size = opt('--size', '1600x900').split('x').map(Number);
const groups = opt('--group', '').split(',').filter(Boolean);
const yaw = opt('--yaw', ''), pitch = opt('--pitch', ''), zoom = Number(opt('--zoom', '1'));
const wreck = flag('--wreck'), water = flag('--water'), walk = flag('--walk'), ui = flag('--ui'), half = flag('--half'), png = flag('--png'), gpu = flag('--gpu'), dry = flag('--dry-run'), changed = flag('--changed');
const unknown = argv.filter((a) => a.startsWith('--'));
if (unknown.length) throw new Error(`unknown option ${unknown.join(' ')}`);
const named = argv;
if (!named.length && !groups.length && !changed) throw new Error('name prototypes, or pass --group or --changed');
const chrome = process.env.CHROME_PATH;
if (!chrome) throw new Error('CHROME_PATH not set: run inside nix-shell');

const server = await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' });
await server.listen();
const port = (server.httpServer!.address() as { port: number }).port;
const gl = gpu ? ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', ...gl, `--window-size=${size[0]},${size[1]}`] });
let errors = 0;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: size[0], height: size[1] });
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warn') console.log(`[page ${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    errors++;
    console.log(`[page exception] ${(e as Error).stack ?? e}`);
  });
  await page.goto(`http://127.0.0.1:${port}/?hangar&all${ui ? '' : '&ui=0'}`, { waitUntil: 'load' });
  await page.waitForFunction('window.cdda?.ready || window.cddaError', { timeout: 180_000 });
  const err = await page.evaluate('window.cddaError');
  if (err) throw new Error(`hangar failed to boot:\n${err}`);
  const rows = (await page.evaluate('window.hangar.rows()')) as { id: string; group: string }[];
  for (const g of groups) if (!rows.some((r) => r.group === g)) throw new Error(`no hangar group "${g}" (have ${[...new Set(rows.map((r) => r.group))].join(', ')})`);
  for (const id of named) if (!rows.some((r) => r.id === id)) throw new Error(`unknown prototype "${id}"`);
  const ids = [...named, ...rows.filter((r) => !named.includes(r.id) && (groups.includes(r.group) || (changed && r.group !== 'Unchanged'))).map((r) => r.id)];
  if (dry) {
    for (const id of ids) console.log(`would capture ${out}/${id}`);
  } else {
    mkdirSync(out, { recursive: true });
    for (const id of ids) {
      const t0 = Date.now();
      const o = { view, wreck, water, walk, ...(yaw ? { yaw: Number(yaw) } : {}), ...(pitch ? { pitch: Number(pitch) } : {}) };
      try {
        await page.evaluate(`window.hangar.show(${JSON.stringify(id)}, ${JSON.stringify(o)}).then(() => window.hangar.show(${JSON.stringify(id)}, { ...${JSON.stringify(o)}, dist: window.hangar.state().orbit.dist * ${zoom} }))`);
      } catch (e) {
        errors++;
        console.log(`  ${id} FAILED: ${(e as Error).message}`);
        continue;
      }
      await new Promise((res) => setTimeout(res, 300));
      const file = resolve(`${out}/${id}${view === 'both' ? '' : '_' + view}${wreck ? '_wreck' : ''}${water ? '_water' : ''}${walk ? '_walk' : ''}.${png ? 'png' : 'jpg'}`);
      const clip = half ? { clip: { x: 0, y: 0, width: size[0], height: size[1], scale: 0.5 } } : {};
      await page.screenshot(png ? { path: file as `${string}.png`, ...clip } : { path: file as `${string}.jpeg`, type: 'jpeg', quality: 78, ...clip });
      console.log(`  ${id} ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${file}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors) process.exit(1);
