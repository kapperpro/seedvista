/** SeedVista as a program of its own. */
import { app, BrowserWindow, dialog, Menu, session, shell } from 'electron';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const PAGES = path.join(ROOT, 'dist');
/** Always the same if possible, as settings belong to an address. */
const PORT = 47815;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm',
};

// The folder keeps the first name of the program, for those who have it already.
// All of it may be deleted at any time, so it belongs neither to documents nor to what Windows copies between computers.
const data = process.env.SEED_VIEWER_DATA ??= path.join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'Terrain Seed Viewer');
fs.mkdirSync(data, { recursive: true });
app.setPath('userData', path.join(data, 'window'));
app.setAppUserModelId('TerrainSeedViewer');
// Where there are two graphics cards, the fast one.
app.commandLine.appendSwitch('force_high_performance_gpu');

/** @type {BrowserWindow | null} */
let window = null;

function sendFile(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  const file = path.join(PAGES, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
  if (!file.startsWith(PAGES + path.sep)) {
    response.writeHead(403).end();
    return;
  }
  fs.readFile(file, (error, content) => {
    if (error) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    response.end(content);
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}

async function serve() {
  const { begin, handle, setFolderDialog } = await import('../engine/engine.mjs');
  setFolderDialog(async () => {
    const { filePaths } = await dialog.showOpenDialog(window, { title: 'Choose the folder of a Minecraft world', properties: ['openDirectory', 'dontAddToRecent'] });
    return filePaths[0];
  });
  begin();
  const server = http.createServer((request, response) => {
    const work = async () => handle(request, response, () => sendFile(request, response));
    work().catch(() => {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    });
  });
  return listen(server, PORT).catch(() => listen(server, 0));
}

function open(url) {
  window = new BrowserWindow({
    width: 1500, height: 900, minWidth: 480, minHeight: 400, title: 'SeedVista', backgroundColor: '#0f172a', show: false,
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => { window = null; });
  const { webContents } = window;
  webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https://')) void shell.openExternal(target);
    return { action: 'deny' };
  });
  webContents.on('will-navigate', (event, target) => {
    if (new URL(target).origin !== new URL(url).origin) event.preventDefault();
  });
  let crashes = 0;
  webContents.on('render-process-gone', (event, { reason }) => {
    if (reason === 'clean-exit') return;
    crashes += 1;
    if (crashes <= 3) webContents.reload();
    else dialog.showErrorBox('SeedVista', `The view crashed several times (${reason}). Please start the program again.`);
  });
  webContents.on('before-input-event', (event, { type, key }) => {
    if (type !== 'keyDown' || !window) return;
    if (key === 'F11') window.setFullScreen(!window.isFullScreen());
    if (key === 'F5') webContents.reload();
    if (key === 'F12') webContents.toggleDevTools();
  });
  void window.loadURL(url);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  Menu.setApplicationMenu(null);
  app.whenReady().then(async () => {
    const isAllowed = permission => permission === 'pointerLock' || permission === 'fullscreen';
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(isAllowed(permission)));
    const port = await serve();
    open(`http://127.0.0.1:${port}/`);
  }).catch(error => {
    dialog.showErrorBox('SeedVista', `The program could not start: ${error.message}`);
    app.exit(1);
  });
}
