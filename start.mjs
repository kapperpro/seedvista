/** Starts the Terrain Seed Viewer as a program with a window of its own, and ends when that is closed. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const home = path.dirname(fileURLToPath(import.meta.url));
process.chdir(home);
const PORT = 5180;
const url = `http://localhost:${PORT}/`;

/** Time of the last change to a file or anything in a folder. */
function changed(file) {
  const stat = fs.statSync(file);
  return stat.isDirectory() ? Math.max(0, ...fs.readdirSync(file).map(name => changed(path.join(file, name)))) : stat.mtimeMs;
}

function findBrowser() {
  const { ProgramFiles = '', LOCALAPPDATA = '' } = process.env;
  const programs86 = process.env['ProgramFiles(x86)'] ?? '';
  return [programs86, ProgramFiles, LOCALAPPDATA]
    .flatMap(root => ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map(name => path.join(root, name)))
    .find(file => fs.existsSync(file));
}

const built = path.join(home, 'dist', 'index.html');
if (!fs.existsSync(built) || ['src', 'index.html', 'package-lock.json'].some(name => changed(path.join(home, name)) > changed(built))) {
  console.log('Preparing the program…');
  await build({ logLevel: 'warn' });
}

try {
  await preview({ preview: { port: PORT, strictPort: true } });
  process.on('deserted', () => process.exit());
} catch {
  console.log(`Port ${PORT} is taken, so the viewer seems to be running already. Opening another window.`);
}

const browser = findBrowser();
if (!browser) {
  console.log(`Open ${url} in a browser. Close this window to end the program.`);
} else {
  console.log('The viewer is running. Close its window to end the program.');
  spawn(browser, [
    `--app=${url}`, `--user-data-dir=${path.join(home, 'engine', 'window')}`, '--no-first-run', '--no-default-browser-check', '--window-size=1500,900',
  ], { stdio: 'ignore', detached: true }).unref();
}
