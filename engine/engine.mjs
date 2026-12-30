/**
 * Runs mods: starts a Minecraft server without players in the background, whose generators the viewer then asks for
 * terrain (see bridge/). Nothing is generated or saved beyond that.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findJava } from './java.mjs';
import { writeNames } from './names.mjs';
import * as cache from './cache.mjs';
import { usage } from './usage.mjs';
import { DATA } from './data.mjs';
import { pickDependencies, readMod, satisfies } from './mods.mjs';
import { closeWorld, findWorlds, openWorld, worldTile } from './worlds.mjs';

const HOME = path.dirname(fileURLToPath(import.meta.url));
const SERVERS = path.join(DATA, 'servers');
const UPLOADS = path.join(DATA, 'uploads');
const CONSENT = path.join(DATA, 'eula-accepted');
const BRIDGE = path.join(HOME, 'bridge', 'seedbridge.jar');
const FABRIC_INSTALLER = '1.1.2';

/** Newest first. */
const VERSIONS = ['26.2', '1.21.1'];

const idle = () => ({ phase: 'idle', message: '', run: 0 });
let state = idle();
let run = 0;
let child = null;
/** The request being worked on, and when it was last wanted, unless it still is. */
let currentRequest = '';
let releasedAt = 0;

function stop() {
  run += 1;
  child?.kill();
  child = null;
  currentRequest = '';
  releasedAt = 0;
  state = idle();
}
process.on('exit', () => child?.kill());
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit());

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${url} (HTTP ${response.status})`);
  return response;
}
const json = async url => (await download(url)).json();

async function save(url, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.part`, Buffer.from(await (await download(url)).arrayBuffer()));
  fs.renameSync(`${file}.part`, file);
}

/** Installs a Fabric server unless it is there already. Resolves to its folder. */
async function install(version) {
  const folder = path.join(SERVERS, `fabric-${version}`);
  const marker = path.join(folder, '.installed');
  if (fs.existsSync(marker)) return folder;
  fs.mkdirSync(folder, { recursive: true });
  const [latest] = await json(`https://meta.fabricmc.net/v2/versions/loader/${version}`);
  await save(
    `https://meta.fabricmc.net/v2/versions/loader/${version}/${latest.loader.version}/${FABRIC_INSTALLER}/server/jar`,
    path.join(folder, 'server.jar'),
  );
  if (version.startsWith('1.')) await writeNames(version, path.join(folder, 'names.txt'), download);
  fs.writeFileSync(marker, '');
  return folder;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** What a server that gave up said about it. */
function explain(lines) {
  const reasons = lines
    .map(line => line.replace(/^(\[[^\]]*\]\s*)+:?\s*/, '').replace(/§./g, '').trim())
    .filter(line => /requires|is missing|incompatible|not installed|depends on|Mod ID:|Actual version|failed:|Failed to|Error loading|Caused by/i.test(line) && !/^at /.test(line));
  return [...new Set(reasons)].slice(0, 5).join('\n').slice(0, 700) || lines.slice(-3).join('\n').slice(0, 500) || 'The Minecraft server stopped';
}

/** request: seed, version (or null), worldType (or null), files: [{id, name}], in pack order. */
async function start(request, origin) {
  const wanted = JSON.stringify(request);
  // The same mods may still be running.
  if (wanted === currentRequest && state.phase !== 'failed') {
    releasedAt = 0;
    return;
  }
  stop();
  currentRequest = wanted;
  const current = run;
  const isStale = () => current !== run;
  const update = patch => { if (!isStale()) state = { ...state, run: current, ...patch }; };
  update({ phase: 'installing', message: 'Reading mods…' });
  try {
    const mods = [];
    const datapacks = [];
    for (const { id, name } of request.files) {
      const file = path.join(UPLOADS, `${id}.jar`);
      const mod = await readMod(file, name);
      if (mod.loaders.length > 0) mods.push(mod);
      else if (mod.isDatapack) datapacks.push({ file, name });
    }
    if (mods.length === 0) throw new Error('There is no mod to run');
    if (request.version && !VERSIONS.includes(request.version)) {
      throw new Error(`Mods cannot be run in Minecraft ${request.version} yet, only in ${VERSIONS.join(' and ')}. Choose one of these versions, or let it be chosen automatically.`);
    }

    const loader = 'Fabric';
    const other = mods.find(mod => !mod.loaders.includes(loader));
    if (other) throw new Error(`${other.name} is made for ${other.loaders.join(' and ')}. Only Fabric mods can be run.`);
    const fits = v => mods.every(mod => satisfies(v, mod.minecraft[loader]));
    const possible = VERSIONS.filter(fits);
    // Mods often claim to support everything after the version they were made for, which then crashes.
    const named = possible.find(v => mods.some(mod => new RegExp(`(^|[^\\d.])${v.replaceAll('.', '\\.')}(?!\\.?\\d)`).test(mod.file_name)));
    const version = possible.includes(request.version) ? request.version
      : named ?? (mods.some(mod => mod.minecraft[loader].length > 0) ? possible.at(-1) : possible[0]);
    if (!version) {
      const asked = [...new Set(mods.map(mod => `${mod.name} (${mod.minecraft[loader].join(', ') || 'any version'})`))];
      throw new Error(`No supported Minecraft version suits all mods. Mods for 26.2 and 1.21.1 can be run. ${asked.join(', ')}`);
    }
    const worldTypes = [...new Set(mods.flatMap(mod => mod.worldTypes.map(type => type.id)))];
    const ownType = mods.flatMap(mod => mod.worldTypes).find(type => type.isOwnGenerator)?.id;
    const worldType = worldTypes.includes(request.worldType) || request.worldType === 'minecraft:normal'
      ? request.worldType : ownType ?? 'minecraft:normal';
    update({ version, loader, worldTypes, worldType });

    const java = findJava(version);
    update({ message: `Looking for libraries of the mods…` });
    const { added, missing } = await pickDependencies(mods, loader, version, DATA);
    if (missing.length > 0) {
      throw new Error(`More mods are needed. Add their files too: ${missing.map(({ id, by }) => `${id} (for ${by})`).join(', ')}`);
    }
    update({ message: `Preparing ${loader} for Minecraft ${version}…`, added: added.map(mod => mod.name) });
    const folder = await install(version);
    if (isStale()) return;

    const inside = name => path.join(folder, name);
    for (const name of ['world', 'mods']) fs.rmSync(inside(name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    fs.mkdirSync(inside('mods'), { recursive: true });
    fs.mkdirSync(inside('world/datapacks'), { recursive: true });
    const safe = name => name.replace(/[^\w.+-]+/g, '_').replace(/(\.jar|\.zip)?(\.disabled)?$/i, '');
    [...mods, ...added].forEach(({ file, name }, i) => fs.copyFileSync(file, inside(`mods/${i}-${safe(name)}.jar`)));
    datapacks.forEach(({ file, name }, i) => fs.copyFileSync(file, inside(`world/datapacks/${i}-${safe(name)}.zip`)));
    const [port, bridgePort] = [await freePort(), await freePort()];
    fs.writeFileSync(inside('eula.txt'), 'eula=true\n');
    fs.writeFileSync(inside('server.properties'), [
      'server-ip=127.0.0.1', `server-port=${port}`, `level-seed=${request.seed}`,
      `level-type=${worldType.replace(':', '\\:')}`, 'generate-structures=false', 'view-distance=2',
      'simulation-distance=2', 'max-players=1', 'white-list=true', 'enable-status=false', 'pause-when-empty-seconds=-1', '',
    ].join('\n'));

    const token = randomBytes(16).toString('hex');
    const names = fs.existsSync(inside('names.txt')) ? `;names=${inside('names.txt')}` : '';
    const memory = Math.max(2, Math.min(8, Math.floor(os.totalmem() / 2 ** 30 / 4)));
    const log = [];
    update({ phase: 'starting', message: `Starting Minecraft ${version} with ${mods.length + added.length} mods…` });
    const server = spawn(java, [
      `-javaagent:${BRIDGE}=port=${bridgePort};token=${token};origin=${origin};parent=${process.pid}${names}`,
      `-Xmx${memory}G`, '-XX:+UseParallelGC', '-Djava.awt.headless=true', '-jar', 'server.jar', 'nogui',
    ], { cwd: folder, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child = server;
    let rest = '';
    const listen = data => {
      const lines = (rest + data).split(/\r?\n/);
      rest = lines.pop();
      for (const line of lines) {
        log.push(line);
        if (log.length > 400) log.shift();
        if (line.includes('[seedbridge] ready')) update({ phase: 'ready', message: '', url: `http://127.0.0.1:${bridgePort}`, token });
        if (line.includes('[seedbridge] failed')) {
          update({ phase: 'failed', message: line.replace(/^.*\[seedbridge\] failed: /, '') });
          server.kill();
        }
      }
    };
    server.stdout.on('data', listen);
    server.stderr.on('data', listen);
    server.on('error', error => update({ phase: 'failed', message: error.message }));
    server.on('exit', () => {
      fs.writeFileSync(inside('viewer.log'), log.join('\n'));
      if (!isStale() && state.phase !== 'failed') update({ phase: 'failed', message: explain(log), url: undefined });
    });
  } catch (error) {
    update({ phase: 'failed', message: error.message });
  }
}

// ---- requests -------------------------------------------------------------------------------------------------------

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    request.on('data', part => {
      size += part.length;
      if (size > limit) {
        reject(new Error('The file is too large'));
        request.destroy();
      } else parts.push(part);
    });
    request.on('end', () => resolve(Buffer.concat(parts)));
    request.on('error', reject);
  });
}

/** Asks for a folder with a dialog of the system. Null where there is none. */
let askForFolder = null;
export const setFolderDialog = ask => { askForFolder = ask; };

let pages = 0;
let farewell;

/** Pages keep a request open for as long as they are. Emits "deserted" on the process once none has been for a while. */
function attend(response) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  response.write(':\n\n');
  pages += 1;
  clearTimeout(farewell);
  response.on('close', () => {
    pages -= 1;
    // Reloading a page closes it for a moment, too.
    if (pages === 0) farewell = setTimeout(() => process.emit('deserted'), 5000);
  });
}

export async function handle(request, response, next) {
  const url = new URL(request.url, 'http://localhost');
  if (!url.pathname.startsWith('/engine/')) return next();
  const send = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  // Mods are programs, so no other web page may get them to run: such a page can neither set the header nor fake its origin.
  const host = request.headers.host ?? '';
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const { origin } = request.headers;
  if (isLocal && url.pathname === '/engine/attend' && request.headers['sec-fetch-site'] === 'same-origin') return attend(response);
  if (!isLocal || request.headers['x-seed-viewer'] !== '1' || (origin && new URL(origin).host !== host)) return send(403, { error: 'Forbidden' });
  try {
    const [, key, name] = /^\/engine\/cache\/([\da-f]{40})(?:\/([\w-]+))?$/.exec(url.pathname) ?? [];
    if (key && !name) return send(200, cache.list(key));
    if (key && request.method === 'POST') {
      await cache.write(key, name, await readBody(request, 64 * 2 ** 20));
      return send(200, {});
    }
    if (key) {
      const tile = await cache.read(key, name);
      response.writeHead(tile ? 200 : 204, tile ? { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'deflate', 'Cache-Control': 'no-store' } : {});
      return response.end(tile ?? undefined);
    }
    switch (`${request.method} ${url.pathname.slice('/engine/'.length)}`) {
      case 'GET status':
        return send(200, { ...state, hasConsent: fs.existsSync(CONSENT) });
      case 'POST consent':
        fs.writeFileSync(CONSENT, `The user agreed to the Minecraft EULA (https://aka.ms/MinecraftEULA) on ${new Date().toISOString()}.\n`);
        return send(200, {});
      case 'POST file': {
        const body = await readBody(request, 500 * 2 ** 20);
        const id = createHash('sha1').update(body).digest('hex');
        fs.mkdirSync(UPLOADS, { recursive: true });
        fs.writeFileSync(path.join(UPLOADS, `${id}.jar`), body);
        return send(200, { id });
      }
      case 'POST start': {
        if (!fs.existsSync(CONSENT)) return send(403, { error: 'The Minecraft EULA has not been accepted' });
        const wanted = JSON.parse(String(await readBody(request, 2 ** 20)));
        if (!/^-?\d{1,20}$/.test(wanted.seed) || !Array.isArray(wanted.files) || wanted.files.some(file => !/^[\da-f]{40}$/.test(file.id))
          || (wanted.worldType && !/^[\w.:/-]+$/.test(wanted.worldType))) return send(400, { error: 'Bad request' });
        if (wanted.files.some(({ id }) => !fs.existsSync(path.join(UPLOADS, `${id}.jar`)))) return send(410, { error: 'Files are missing' });
        void start(wanted, origin ?? `http://${host}`);
        return send(200, {});
      }
      case 'POST release':
        if (state.phase === 'ready') releasedAt = Date.now();
        else stop();
        return send(200, {});
      case 'GET worlds':
        return send(200, { worlds: findWorlds(), canBrowse: askForFolder !== null });
      case 'POST world/browse':
        return send(200, { path: (await askForFolder?.()) ?? null });
      case 'POST world/open':
        return send(200, await openWorld(JSON.parse(String(await readBody(request, 2 ** 16))).path));
      case 'POST world/close':
        closeWorld();
        return send(200, {});
      case 'GET world/tile': {
        const [level, x, z] = ['level', 'x', 'z'].map(name => Number(url.searchParams.get(name)));
        if (![level, x, z].every(Number.isInteger) || level < 0 || level > 20) return send(400, { error: 'Bad request' });
        const tile = await worldTile(url.searchParams.get('dimension'), level, x, z);
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
        return response.end(tile);
      }
      case 'GET usage':
        return send(200, usage());
      case 'GET cache':
        return send(200, { bytes: cache.size() });
      case 'POST cache/clear':
        cache.clear();
        if (releasedAt > 0) stop();
        if (url.searchParams.has('mods') && !currentRequest) removeUploads();
        return send(200, { bytes: cache.size() });
      case 'POST stop':
        stop();
        return send(200, {});
      default:
        return send(404, { error: 'Not found' });
    }
  } catch (error) {
    return send(500, { error: error.message });
  }
}

const removeUploads = () => fs.rmSync(UPLOADS, { recursive: true, force: true });

let hasBegun = false;

/** To be called once, when the program starts. */
export function begin() {
  if (hasBegun) return;
  hasBegun = true;
  cache.begin(limit => {
    if (releasedAt > 0 && Date.now() - releasedAt > limit) {
      stop();
      removeUploads();
    }
  }, removeUploads);
}

/** Adds the engine to Vite's servers. */
export function engine() {
  const use = server => {
    begin();
    server.middlewares.use((request, response, next) => void handle(request, response, next));
  };
  return { name: 'minecraft-engine', configureServer: use, configurePreviewServer: use };
}
