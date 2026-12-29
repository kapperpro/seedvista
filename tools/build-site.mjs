/** Puts the website together in "dist-site": the introduction, and the viewer at /app. Run it with "npm run build:site". */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const SITE = path.join(ROOT, 'dist-site');

fs.rmSync(SITE, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'website'), SITE, { recursive: true });
fs.cpSync(path.join(ROOT, 'dist-web'), path.join(SITE, 'app'), { recursive: true });

// Without this, "/app" would look for its files next to the folder instead of inside it; "/app/" would not.
const page = path.join(SITE, 'app', 'index.html');
const html = fs.readFileSync(page, 'utf8');
fs.writeFileSync(page, html.replaceAll('"./', '"/app/'));

const files = fs.readdirSync(SITE, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
// Minecraft's own files must not be passed on.
const odd = files.filter(({ name }) => !/^(_headers|.+\.(html|css|js|txt|png|webp))$/.test(name));
if (odd.length > 0) throw new Error(`These do not belong to the website: ${odd.map(({ name }) => name).join(', ')}`);
const bytes = files.reduce((sum, { parentPath, name }) => sum + fs.statSync(path.join(parentPath, name)).size, 0);
console.log(`dist-site: ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB`);
