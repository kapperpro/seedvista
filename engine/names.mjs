/**
 * Up to 1.21.11, Fabric renames everything in Minecraft. This lists the official names next to Fabric's, in the format
 * that Names.java reads.
 */
import fs from 'node:fs';
import JSZip from 'jszip';

const PRIMITIVES = { void: 'V', boolean: 'Z', byte: 'B', char: 'C', short: 'S', int: 'I', long: 'J', float: 'F', double: 'D' };

export async function writeNames(version, file, download) {
  const { versions } = await (await download('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')).json();
  const entry = versions.find(({ id }) => id === version);
  if (!entry) throw new Error(`Mojang does not know Minecraft ${version}`);
  const { downloads } = await (await download(entry.url)).json();
  const official = await (await download(downloads.server_mappings.url)).text();
  const jar = await (await download(`https://maven.fabricmc.net/net/fabricmc/intermediary/${version}/intermediary-${version}-v2.jar`)).arrayBuffer();
  const tiny = await (await JSZip.loadAsync(jar)).file('mappings/mappings.tiny').async('string');

  // Obfuscated name -> Fabric's name.
  const classes = new Map();
  const members = new Map();
  let owner = '';
  for (const line of tiny.split('\n')) {
    const part = line.trimEnd().split('\t');
    if (part[0] === 'c') {
      owner = part[1];
      classes.set(owner, part[2]);
    } else if (part[0] === '' && (part[1] === 'm' || part[1] === 'f')) {
      members.set(`${owner} ${part[3]} ${part[1] === 'm' ? part[2] : ''}`, part[4]);
    }
  }

  const lines = official.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  /** Official class name -> obfuscated. */
  const obfuscated = new Map();
  for (const line of lines) {
    const match = /^(\S+) -> (\S+):$/.exec(line);
    if (match) obfuscated.set(match[1], match[2].replaceAll('.', '/'));
  }
  const describe = type => {
    const name = type.replace(/(\[\])+$/, '');
    return '['.repeat((type.length - name.length) / 2)
      + (PRIMITIVES[name] ?? `L${obfuscated.get(name) ?? name.replaceAll('.', '/')};`);
  };

  const out = [];
  let officialOwner = '';
  for (const line of lines) {
    const type = /^(\S+) -> (\S+):$/.exec(line);
    if (type) {
      officialOwner = type[1];
      owner = type[2].replaceAll('.', '/');
      if (classes.has(owner)) out.push(`C ${officialOwner} ${classes.get(owner).replaceAll('/', '.')}`);
      continue;
    }
    const member = /^\s+(?:\d+:\d+:)?(\S+) ([^\s(]+)(?:\(([^)]*)\))?(?::\d+)* -> (\S+)$/.exec(line);
    if (!member) continue;
    const [, result, name, parameters, short] = member;
    const descriptor = parameters === undefined ? '' : `(${parameters ? parameters.split(',').map(describe).join('') : ''})${describe(result)}`;
    const found = members.get(`${owner} ${short} ${descriptor}`);
    if (found) out.push(`M ${officialOwner} ${name} ${found}`);
  }
  fs.writeFileSync(file, out.join('\n'));
}
