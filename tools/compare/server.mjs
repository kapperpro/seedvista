/** Runs copies of Minecraft's own server, in folders of their own. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { findJava } from '../../engine/java.mjs';
import { WORK } from './plan.mjs';

const SERVERS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../engine/servers');
export const PACK_FORMAT = { 
  '1.21.1': { pack_format: 48 },
  '26.2': { pack_format: 107, min_format: 107, max_format: 107 },
  '26.3': { pack_format: 121, min_format: 121, max_format: 121 },
  '26.4.1': { pack_format: 129, min_format: 129, max_format: 129 },
};
/** Servers that the mod engine does not bring along: Mojang's own file has to be put at WORK/server/<version>.jar first. */
const BUNDLES = ['26.3', '26.4.1'];
const LIMIT = 9 * 60_000;
export const inWork = (...names) => path.join(WORK, ...names);

/** Unpacks Mojang's file, which holds the server and its libraries. The user has to agree to the EULA in eula.txt. */
export async function unpackServer(version) {
  const to = inWork('server', version);
  if (!BUNDLES.includes(version) || fs.existsSync(path.join(to, 'server.jar'))) return;
  const zip = await JSZip.loadAsync(fs.readFileSync(inWork('server', `${version}.jar`)));
  for (const name of Object.keys(zip.files)) {
    const inside = /^META-INF\/(versions|libraries)\/(.+\.jar)$/.exec(name);
    if (!inside || inside[2].includes('..')) continue;
    const file = inside[1] === 'versions' ? path.join(to, 'server.jar') : path.join(to, 'libraries', inside[2]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, await zip.files[name].async('nodebuffer'));
  }
}

/** Copies the unmodified server of a version with its libraries. Returns what Java needs to run it. */
export function copyServer(version) {
  const from = path.join(SERVERS, `fabric-${version}`);
  const to = inWork('server', version);
  if (!fs.existsSync(to)) {
    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(path.join(from, 'versions', version, `server-${version}.jar`), path.join(to, 'server.jar'));
    fs.cpSync(path.join(from, 'libraries'), path.join(to, 'libraries'), { recursive: true });
    // The user agreed to it for this very server.
    fs.copyFileSync(path.join(from, 'eula.txt'), path.join(to, 'eula.txt'));
  }
  const jars = fs.readdirSync(path.join(to, 'libraries'), { recursive: true }).map(String)
    .filter(name => name.endsWith('.jar') && !/fabricmc|spongepowered|ow2/.test(name)).map(name => path.join(to, 'libraries', name));
  return { folder: to, classpath: [path.join(to, 'server.jar'), ...jars].join(path.delimiter) };
}

/** A datapack that takes trees, ores and the like out of all biomes, so that only the terrain is left. */
async function writeBarePack(target, version, server, pack, noAquifers) {
  const files = {};
  for (const file of [path.join(server.folder, 'server.jar'), pack && inWork('packs', pack)]) {
    if (!file) continue;
    const zip = await JSZip.loadAsync(fs.readFileSync(file));
    for (const name of Object.keys(zip.files)) {
      if (/^data\/[^/]+\/worldgen\/biome\/.+\.json$/.test(name)) files[name] = { ...JSON.parse(await zip.files[name].async('string')), features: [] };
      if (noAquifers && name === 'data/minecraft/worldgen/noise_settings/overworld.json') {
        // Since 26.3 they are described by an object that can be left out.
        const { aquifers, ...json } = JSON.parse(await zip.files[name].async('string'));
        files[name] = aquifers ? json : { ...json, aquifers_enabled: false };
      }
    }
  }
  for (const [name, json] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(target, name)), { recursive: true });
    fs.writeFileSync(path.join(target, name), JSON.stringify(json));
  }
  fs.writeFileSync(path.join(target, 'pack.mcmeta'), JSON.stringify({ pack: { description: 'Terrain only', ...PACK_FORMAT[version] } }));
}

export function regionFolder(world, version, dimension) {
  if (!version.startsWith('1.')) return path.join(world, 'dimensions', ...dimension.split(':'), 'region');
  return path.join(world, { 'minecraft:overworld': '', 'minecraft:the_nether': 'DIM-1', 'minecraft:the_end': 'DIM1' }[dimension], 'region');
}

/**
 * Starts a server with a new world. `use` gets functions to give it commands, to wait for something in its log and to save;
 * once it is done, which has to include saving, the server is ended. Returns the log.
 */
export async function runServer({ name, version, seed, port, pack, noAquifers, structures }, use) {
  const server = copyServer(version);
  const folder = inWork('worlds', name);
  fs.rmSync(folder, { recursive: true, force: true });
  const world = path.join(folder, 'world');
  const packs = path.join(world, 'datapacks');
  fs.mkdirSync(packs, { recursive: true });
  if (pack) fs.copyFileSync(inWork('packs', pack), path.join(packs, 'a-pack.zip'));
  await writeBarePack(path.join(packs, 'z-bare'), version, server, pack, noAquifers);
  fs.copyFileSync(path.join(server.folder, 'eula.txt'), path.join(folder, 'eula.txt'));
  fs.writeFileSync(path.join(folder, 'server.properties'), [
    'server-ip=127.0.0.1', `server-port=${port}`, `level-seed=${seed}`, `generate-structures=${structures}`,
    'view-distance=2', 'simulation-distance=2', 'max-players=1', 'white-list=true', 'enable-status=false',
    'pause-when-empty-seconds=-1', 'max-tick-time=-1', 'spawn-protection=0', '',
  ].join('\n'));

  const started = Date.now();
  const child = spawn(findJava(version), ['-Xmx3G', '-cp', server.classpath, 'net.minecraft.server.Main', 'nogui'], { cwd: folder });
  const kill = () => child.kill();
  process.on('exit', kill);
  let log = '';
  child.stdout.on('data', data => { log += data; });
  child.stderr.on('data', data => { log += data; });
  let hasEnded = false;
  const ended = new Promise(resolve => child.on('exit', () => { hasEnded = true; resolve(); }));
  /** Waits until `test(log)` gives something. */
  const waitFor = async (test, what) => {
    for (;;) {
      const found = test(log);
      if (found) return found;
      if (hasEnded) throw new Error(`${name}: the server stopped while waiting for ${what}\n${log.slice(-1500)}`);
      if (Date.now() - started > LIMIT) { kill(); throw new Error(`${name}: ${what} took too long\n${log.slice(-800)}`); }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  };
  const say = command => child.stdin.write(`${command}\n`);
  let saves = 0;
  const save = async () => {
    say('save-all flush');
    saves += 1;
    await waitFor(() => (log.match(/Saved the game/g) ?? []).length >= saves, 'saving');
  };
  await waitFor(() => /Done \(/.test(log), 'the start');
  say('datapack list enabled');
  await use({ say, waitFor, save, world });
  // All is saved. Stopping in good order would first finish everything around it.
  kill();
  await ended;
  process.off('exit', kill);
  return log;
}

/** Does jobs, a few at once. */
export async function inParallel(jobs, atOnce, run) {
  const left = [...jobs];
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let job = left.shift(); job; job = left.shift()) await run(job).catch(error => { console.error(error.message); process.exitCode = 1; });
  }));
}
