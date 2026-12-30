/** Puts the program together, and makes its installer and the portable version with Inno Setup 6. Run it with "npm run installer". */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { icon } from './icon.mjs';

const HERE = import.meta.dirname;
const ROOT = path.join(HERE, '..');
const APP = path.join(HERE, 'app');
const OUTPUT = path.join(HERE, 'output');
const NAME = 'SeedVista';
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
/** For Windows, which wants four numbers: 0.1.0-alpha.1 is 0.1.0.1. */
const numbers = [...version.matchAll(/\d+/g), 0, 0, 0, 0].slice(0, 4).map(Number);

/** A part of the details Windows shows about a program. */
function block(key, value, children = []) {
  const isText = typeof value === 'string';
  const data = isText ? Buffer.from(`${value}\0`, 'utf16le') : value;
  const pad = buffer => Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4)]);
  const head = pad(Buffer.concat([Buffer.alloc(6), Buffer.from(`${key}\0`, 'utf16le')]));
  const result = [head, data].concat(children).reduce((all, part) => Buffer.concat([pad(all), part]), Buffer.alloc(0));
  result.writeUInt16LE(result.length, 0);
  result.writeUInt16LE(isText ? data.length / 2 : data.length, 2);
  result.writeUInt16LE(isText || data.length === 0 ? 1 : 0, 4);
  return result;
}

function details() {
  const none = Buffer.alloc(0);
  const [high, low] = [numbers[0] * 65536 + numbers[1], numbers[2] * 65536 + numbers[3]];
  const fixed = Buffer.alloc(52);
  [0xfeef04bd, 0x10000, high, low, high, low, 0x3f, 0, 0x40004, 1].forEach((value, i) => fixed.writeUInt32LE(value, i * 4));
  const translation = Buffer.alloc(4);
  translation.writeUInt16LE(0x409, 0);
  translation.writeUInt16LE(1200, 2);
  const texts = { FileDescription: NAME, ProductName: NAME, FileVersion: version, ProductVersion: version, InternalName: NAME, OriginalFilename: `${NAME}.exe` };
  return block('VS_VERSION_INFO', fixed, [
    block('StringFileInfo', none, [block('040904b0', none, Object.entries(texts).map(([key, text]) => block(key, text)))]),
    block('VarFileInfo', none, [block('Translation', translation)]),
  ]);
}

fs.rmSync(APP, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'node_modules', 'electron', 'dist'), APP, { recursive: true });
for (const file of fs.readdirSync(path.join(APP, 'locales'))) if (!/^(en-US|de)\.pak$/.test(file)) fs.rmSync(path.join(APP, 'locales', file));
for (const file of ['version', path.join('resources', 'default_app.asar')]) fs.rmSync(path.join(APP, file), { force: true });
const program = path.join(APP, `${NAME}.exe`);
fs.renameSync(path.join(APP, 'electron.exe'), program);

const inside = path.join(APP, 'resources', 'app');
fs.mkdirSync(path.join(inside, 'engine', 'bridge'), { recursive: true });
fs.cpSync(path.join(ROOT, 'dist'), path.join(inside, 'dist'), { recursive: true });
fs.cpSync(path.join(ROOT, 'app'), path.join(inside, 'app'), { recursive: true });
for (const file of ['LICENSE', 'NOTICE']) fs.copyFileSync(path.join(ROOT, file), path.join(inside, file));
const engine = path.join(ROOT, 'engine');
for (const file of fs.readdirSync(engine).filter(name => name.endsWith('.mjs'))) fs.copyFileSync(path.join(engine, file), path.join(inside, 'engine', file));
fs.copyFileSync(path.join(engine, 'bridge', 'seedbridge.jar'), path.join(inside, 'engine', 'bridge', 'seedbridge.jar'));
fs.writeFileSync(path.join(inside, 'package.json'), JSON.stringify({ name: 'mc-terrain-seed-viewer', productName: NAME, version, main: 'app/main.mjs', type: 'module' }, null, 2));
// The only library that the engine uses; this file has everything in it.
const zip = path.join(inside, 'node_modules', 'jszip');
fs.mkdirSync(zip, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'node_modules', 'jszip', 'dist', 'jszip.min.js'), path.join(zip, 'index.js'));
fs.copyFileSync(path.join(ROOT, 'node_modules', 'jszip', 'LICENSE.markdown'), path.join(zip, 'LICENSE.markdown'));
fs.writeFileSync(path.join(zip, 'package.json'), '{ "name": "jszip", "main": "index.js" }\n');

fs.mkdirSync(OUTPUT, { recursive: true });
const iconFile = path.join(OUTPUT, 'icon.ico');
const detailsFile = path.join(OUTPUT, 'details.bin');
fs.writeFileSync(iconFile, icon());
fs.writeFileSync(detailsFile, details());
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'brand.ps1'), program, iconFile, detailsFile], { stdio: 'inherit' });
fs.rmSync(detailsFile);

const compiler = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, path.join(process.env.LOCALAPPDATA ?? '', 'Programs')]
  .map(folder => path.join(folder ?? '', 'Inno Setup 6', 'ISCC.exe')).find(file => fs.existsSync(file));
if (!compiler) throw new Error('Inno Setup 6 was not found. It is at https://jrsoftware.org/isdl.php');
await Promise.all(['setup.iss', 'portable.iss'].map(script => new Promise((resolve, reject) => {
  execFile(compiler, ['/Q', `/DVersion=${version}`, `/DNumericVersion=${numbers.join('.')}`, path.join(HERE, script)], (error, output, problems) => {
    process.stdout.write(output + problems);
    if (error) reject(error);
    else resolve();
  });
})));
