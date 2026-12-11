/** Reads what mod files say about themselves, and finds the libraries they need. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const object = value => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {});
const asList = value => (value === undefined ? [] : Array.isArray(value) ? value : [value]).filter(item => typeof item === 'string');

function parseJson(text) {
  try {
    return object(JSON.parse(text));
  } catch {
    // Some mods have raw line breaks inside strings, which loaders accept.
    try {
      return object(JSON.parse(text.replace(/[\r\n\t]+/g, ' ')));
    } catch {
      return {};
    }
  }
}

/** Enough of TOML for mods.toml: tables with strings and booleans. */
function parseToml(text) {
  const sections = [];
  let values = {};
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?/.exec(line);
    if (header) {
      values = {};
      sections.push({ name: header[1].replaceAll('"', ''), values });
      continue;
    }
    const value = /^\s*"?(\w+)"?\s*=\s*(?:"([^"]*)"|'([^']*)'|(\w+))/.exec(line);
    if (value) values[value[1]] = value[2] ?? value[3] ?? value[4];
  }
  return sections;
}

async function describe(zip, info) {
  const read = async name => (await zip.file(name)?.async('string')) ?? null;
  for (const [name, loader] of [['META-INF/neoforge.mods.toml', 'NeoForge'], ['META-INF/mods.toml', 'Forge']]) {
    const text = await read(name);
    if (text === null) continue;
    info.loaders.push(loader);
    info.minecraft[loader] = [];
    info.depends[loader] = [];
    for (const { name: section, values } of parseToml(text)) {
      if (section === 'mods' && values.modId) {
        info.ids.push(values.modId);
        info.title ??= values.displayName;
      }
      if (!section.startsWith('dependencies')) continue;
      if (values.modId === 'minecraft') info.minecraft[loader].push(values.versionRange ?? '');
      else if (values.side?.toUpperCase() !== 'CLIENT' && (values.mandatory === 'true' || (values.type ?? 'required') === 'required' && values.mandatory === undefined)) {
        info.depends[loader].push(values.modId);
      }
    }
  }
  const fabric = (await read('fabric.mod.json'));
  const quilt = fabric === null ? await read('quilt.mod.json') : null;
  if (fabric !== null || quilt !== null) {
    info.loaders.push('Fabric');
    const json = parseJson(fabric ?? '{}');
    const depends = object(json.depends);
    if (json.id) info.ids.push(json.id);
    info.ids.push(...asList(json.provides));
    info.title ??= json.name;
    info.isClientOnly = json.environment === 'client';
    info.minecraft.Fabric = asList(depends.minecraft);
    info.depends.Fabric = Object.keys(depends).filter(id => id !== 'minecraft');
  }
  for (const name of Object.keys(zip.files)) {
    if (!/^META-INF\/(jars|jarjar)\/.+\.jar$/.test(name)) continue;
    try {
      const inner = { ids: [], loaders: [], minecraft: {}, depends: {} };
      await describe(await JSZip.loadAsync(await zip.files[name].async('nodebuffer')), inner);
      info.ids.push(...inner.ids);
    } catch {
      // Not a readable library; the loader will tell if it matters.
    }
  }
  return info;
}

/** A file's loaders, ids, requirements and world types. */
export async function readMod(file, name) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const info = await describe(zip, { file, file_name: name, name, title: undefined, ids: [], loaders: [], minecraft: {}, depends: {}, worldTypes: [], isDatapack: false, isClientOnly: false });
  info.name = info.title ?? name;
  info.isDatapack = zip.file('pack.mcmeta') !== null && Object.keys(zip.files).some(entry => entry.startsWith('data/'));
  for (const [entry, content] of Object.entries(zip.files)) {
    const match = /^data\/([^/]+)\/worldgen\/world_preset\/(.+)\.json$/.exec(entry);
    if (!match || match[1] === 'minecraft') continue;
    const overworld = object(object(object(parseJson(await content.async('string')).dimensions)['minecraft:overworld']).generator);
    info.worldTypes.push({ id: `${match[1]}:${match[2]}`, isOwnGenerator: typeof overworld.type === 'string' && !/^(minecraft:|[^:]+$)/.test(overworld.type) });
  }
  return info;
}

const numbers = version => (version.match(/\d+/g) ?? []).map(Number);
function compare(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** Forge: "[1.21,1.22)", several of them, or a bare minimum. */
function inRange(version, range) {
  const intervals = [...range.matchAll(/([[(])\s*([^,\])]*?)\s*(,?)\s*([^,\])]*?)\s*([\])])/g)];
  if (intervals.length === 0) return range.trim() === '' || compare(version, range) >= 0;
  return intervals.some(([, open, low, comma, high, close]) => {
    if (!comma) return compare(version, low || high) === 0;
    const isAbove = !low || (open === '[' ? compare(version, low) >= 0 : compare(version, low) > 0);
    return isAbove && (!high || (close === ']' ? compare(version, high) <= 0 : compare(version, high) < 0));
  });
}

/** Fabric: ">=1.21 <1.22", "~1.21.1", "1.21.x", "26.2.*". */
function matches(version, predicate) {
  return predicate.trim().split(/\s+/).every(term => {
    const [, operator, wanted] = /^(>=|<=|>|<|=|~|\^)?(.*)$/.exec(term);
    if (wanted === '*' || wanted === '') return true;
    const difference = compare(version, wanted);
    switch (operator) {
      case '>=': return difference >= 0;
      case '<=': return difference <= 0;
      case '>': return difference > 0;
      case '<': return difference < 0;
      case '~':
      case '^': {
        const limit = operator === '^' ? 1 : 2;
        const [have, want] = [numbers(version), numbers(wanted)];
        return difference >= 0 && want.slice(0, limit).every((value, i) => value === (have[i] ?? 0));
      }
      default: {
        if (!/\.[xX*]/.test(wanted)) return difference === 0;
        const have = numbers(version);
        return numbers(wanted.replace(/\.[xX*].*$/, '')).every((value, i) => value === (have[i] ?? 0));
      }
    }
  });
}

/** Whether a Minecraft version meets a mod's requirements. */
export function satisfies(version, requirements = []) {
  if (requirements.length === 0) return true;
  return requirements.some(text => (/[[(]/.test(text) ? inRange(version, text) : matches(version, text)));
}

/** All mod files of the launchers on this computer. */
function installedFiles() {
  const { APPDATA = '' } = process.env;
  const folders = [path.join(APPDATA, '.minecraft', 'mods')];
  for (const [parent, inner] of [
    [path.join(APPDATA, 'ModrinthApp', 'profiles'), 'mods'],
    [path.join(APPDATA, 'PrismLauncher', 'instances'), '.minecraft/mods'],
    [path.join(APPDATA, 'PrismLauncher', 'instances'), 'minecraft/mods'],
    [path.join(os.homedir(), 'curseforge', 'minecraft', 'Instances'), 'mods'],
  ]) {
    try {
      for (const name of fs.readdirSync(parent)) folders.push(path.join(parent, name, inner));
    } catch {
      // That launcher is not installed.
    }
  }
  return folders.flatMap(folder => {
    try {
      return fs.readdirSync(folder).filter(name => /\.jar(\.disabled)?$/.test(name)).map(name => path.join(folder, name));
    } catch {
      return [];
    }
  });
}

/** Reading hundreds of files takes a while, so what they say is kept. */
async function installedMods(home) {
  const cacheFile = path.join(home, 'installed-mods.json');
  let cache = {};
  try {
    cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  } catch {
    // First time.
  }
  const found = {};
  for (const file of installedFiles()) {
    const { size, mtimeMs } = fs.statSync(file);
    const known = cache[file];
    if (known?.size === size && known.mtimeMs === mtimeMs) found[file] = known;
    else {
      try {
        found[file] = { size, mtimeMs, mod: await readMod(file, path.basename(file)) };
      } catch {
        found[file] = { size, mtimeMs, mod: null };
      }
    }
  }
  fs.writeFileSync(cacheFile, JSON.stringify(found));
  return Object.values(found).flatMap(({ mod }) => (mod ? [mod] : []));
}

const BUILT_IN = new Set(['java', 'fabricloader', 'fabric-loader', 'quilt_loader', 'forge', 'neoforge', 'mixinextras', 'fml', 'javafml']);

/** Adds whatever mods need and the user's launchers have, such as Fabric API. */
export async function pickDependencies(mods, loader, version, home) {
  const added = [];
  const missing = [];
  const present = new Set(mods.flatMap(mod => mod.ids));
  const queue = [...mods];
  let installed = null;
  while (queue.length > 0) {
    const mod = queue.shift();
    if (mod.isClientOnly) continue;
    for (const wanted of mod.depends[loader] ?? []) {
      // Fabric API used to be called "fabric", and its parts come with it.
      const id = /^fabric(-.*)?$/.test(wanted) && wanted !== 'fabric-language-kotlin' ? 'fabric-api' : wanted;
      if (BUILT_IN.has(wanted) || present.has(id) || present.has(wanted)) continue;
      installed ??= await installedMods(home);
      const suitable = installed.filter(other =>
        other.loaders.includes(loader) && other.ids.includes(id) && satisfies(version, other.minecraft[loader]) && fs.existsSync(other.file));
      // Other mods may merely bring it along.
      const found = suitable.find(other => other.ids[0] === id) ?? suitable[0];
      present.add(id);
      if (!found) {
        missing.push({ id, by: mod.name });
        continue;
      }
      found.ids.forEach(other => present.add(other));
      added.push(found);
      queue.push(found);
    }
  }
  return { added, missing };
}
