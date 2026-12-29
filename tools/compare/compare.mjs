/**
 * Compares the program's terrain with the worlds made by reference.mjs, on the processor and on the graphics card.
 * Usage: electron tools/compare/compare.mjs [part of a world's name]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { createServer } from 'vite';
import { placeName, SEEDS, SETS, SIDE, WORK, worldName } from './plan.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const wanted = process.argv.slice(2).find(arg => !arg.startsWith('-') && !arg.endsWith('.mjs')) ?? '';

app.setPath('userData', path.join(WORK, `window${wanted}`));
app.commandLine.appendSwitch('disable-background-timer-throttling');

/** Lets the page read references and packs, and nothing else. */
const files = {
  name: 'references',
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const [, kind, name] = /^\/_(reference|packs)\/([\w.\-/]+)$/.exec(decodeURIComponent(request.url)) ?? [];
      if (request.url === '/_blank') return response.setHeader('Content-Type', 'text/html').end('<!doctype html><title>Comparison</title>');
      if (!kind || name.includes('..')) return next();
      const file = path.join(WORK, kind, name);
      if (!fs.existsSync(file)) { response.statusCode = 404; return response.end(); }
      return fs.createReadStream(file).pipe(response);
    });
  },
};

const percent = (part, whole) => (whole ? (100 * part) / whole : 0);
const most = (counts, whole) => Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => `${name} ${percent(count, whole).toFixed(2)} %`);

/** Electron only gets ready once this file has run to its end. */
async function main() {
  const server = await createServer({
    configFile: false, root: ROOT, logLevel: 'error', plugins: [files], cacheDir: path.join(WORK, `vite${wanted}`),
    server: { host: '127.0.0.1', port: 5190, watch: null, hmr: false },
  });
  await server.listen();
  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await window.loadURL(`http://127.0.0.1:${server.httpServer.address().port}/_blank`);
  const all = [];
  for (const [set, { version, pack, places }] of Object.entries(SETS)) {
    for (const seed of SEEDS) {
      const world = worldName(set, seed);
      if (!world.includes(wanted) || !fs.existsSync(path.join(WORK, 'reference', world, 'done'))) continue;
      const names = Object.fromEntries(Object.entries(places).map(([dimension, list]) => [dimension, Object.fromEntries(list.map(place => [place.join(), placeName(dimension, place)]))]));
      const input = JSON.stringify({ version, pack, places, side: SIDE, seed, world, names });
      try {
        const result = await window.webContents.executeJavaScript(`import('/tools/compare/page.js').then(page => page.compare(${input})).catch(error => ({ error: String(error.stack ?? error) }))`);
        if (result.error) throw new Error(result.error);
        all.push({ set, seed, ...result });
        console.log(`${world}: ${result.seconds} s${result.hasGpu ? '' : ', without graphics card'}${result.problems.length ? `, ${result.problems.join('; ')}` : ''}`);
      } catch (error) {
        console.error(`${world}: ${error.message}`);
        process.exitCode = 1;
      }
    }
  }
  await server.close();

  const rows = [];
  const lines = [];
  for (const set of Object.keys(SETS)) {
    const runs = all.filter(run => run.set === set);
    for (const dimension of Object.keys(SETS[set].places)) {
      const parts = runs.flatMap(run => run.results.filter(result => result.dimension === dimension));
      for (const key of Object.keys(parts[0]?.tallies ?? {})) {
        const own = parts.map(part => part.tallies[key]);
        const sum = name => own.reduce((total, t) => total + t[name], 0);
        const join = name => own.reduce((total, t) => { for (const [k, v] of Object.entries(t[name])) total[k] = (total[k] ?? 0) + v; return total; }, {});
        const [level, way] = key.split(' ');
        const columns = sum('columns');
        rows.push({
          set, dimension: dimension.slice(10), level: Number(level), way, columns,
          'same %': +percent(sum('same'), columns).toFixed(2), '±1 %': +percent(sum('within1'), columns).toFixed(2), '±4 %': +percent(sum('within4'), columns).toFixed(2),
          'mean': +(sum('sum') / columns).toFixed(3), worst: Math.max(...own.map(t => t.worst)),
          'biome wrong %': +percent(sum('wrongBiomes'), sum('biomes')).toFixed(3),
          'blocks wrong %': sum('blocks') ? +percent(sum('wrongBlocks'), sum('blocks')).toFixed(3) : null,
          'ms/tile': +(sum('ms') / sum('tiles')).toFixed(1), 'gpu ms': +(sum('gpuMs') / sum('tiles')).toFixed(2),
        });
        if (key === '0 cpu' || key === '2 gpu') lines.push(`${set} ${dimension.slice(10)} level ${level} ${way}: off by more than 4: ${most(join('causes'), columns).join(', ') || 'none'} | biomes: ${most(join('swaps'), sum('biomes')).join(', ') || 'none'}`);
      }
    }
  }
  fs.writeFileSync(path.join(WORK, `result${wanted && `-${wanted}`}.json`), JSON.stringify({ rows, lines, all }, null, 1));
  if (rows.length) console.log(['set', 'dimension', 'level', 'way', 'same %', '±1 %', '±4 %', 'mean', 'worst', 'biome wrong %', 'blocks wrong %', 'ms/tile', 'gpu ms'].join('\t'));
  for (const { columns, ...row } of rows) console.log(Object.values(row).join('\t'));
  console.log(lines.join('\n'));
}

app.whenReady().then(main).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => app.exit(process.exitCode ?? 0));
