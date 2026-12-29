/** Keeps finished tiles in the browser's own database, for the website. */

const NAME = 'terrain-tiles';
const MAX_BYTES = 512 * 2 ** 20;
/** Worlds not looked at for this long are deleted. */
const UNUSED = 7 * 24 * 60 * 60_000;
/** Tiles are written together, which is much faster than one by one. */
const BATCH = 16;
const BATCH_WAIT = 300;

interface StoredWorld {
  bytes: number;
  used: number;
}

let database: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('worlds');
      // By world and name.
      request.result.createObjectStore('tiles');
    };
    request.onsuccess = () => {
      const { result } = request;
      result.onversionchange = result.onclose = () => {
        result.close();
        database = undefined;
      };
      resolve(result);
    };
    request.onerror = () => reject(request.error);
  });
  database.catch(() => { database = undefined; });
  return database;
}

const resultOf = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const finished = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => {
  transaction.oncomplete = () => resolve();
  transaction.onerror = transaction.onabort = () => reject(transaction.error);
});

const tilesOf = (world: string) => IDBKeyRange.bound([world], [world, []]);

async function change(use: (worlds: IDBObjectStore, tiles: IDBObjectStore) => Promise<void>) {
  const transaction = (await open()).transaction(['worlds', 'tiles'], 'readwrite', { durability: 'relaxed' });
  const end = finished(transaction);
  await Promise.all([use(transaction.objectStore('worlds'), transaction.objectStore('tiles')), end]);
}

/** All worlds, the longest unused first. */
async function listWorlds(worlds: IDBObjectStore): Promise<[string, StoredWorld][]> {
  const [keys, values] = await Promise.all([resultOf(worlds.getAllKeys()), resultOf(worlds.getAll() as IDBRequest<StoredWorld[]>)]);
  return keys.map((key, i): [string, StoredWorld] => [String(key), values[i]]).sort((a, b) => a[1].used - b[1].used);
}

/** Names of the tiles there are of a world. */
export async function openWorld(world: string): Promise<string[]> {
  let names: string[] = [];
  await change(async (worlds, tiles) => {
    const now = Date.now();
    for (const [key, { used }] of await listWorlds(worlds)) {
      if (key === world || now - used < UNUSED) continue;
      worlds.delete(key);
      tiles.delete(tilesOf(key));
    }
    const { bytes = 0 } = (await resultOf(worlds.get(world) as IDBRequest<StoredWorld | undefined>)) ?? {};
    worlds.put({ bytes, used: now } satisfies StoredWorld, world);
    names = (await resultOf(tiles.getAllKeys(tilesOf(world)))).map(key => (key as string[])[1]);
  });
  return names;
}

export async function read(world: string, name: string): Promise<ArrayBuffer | null> {
  const tiles = (await open()).transaction('tiles').objectStore('tiles');
  const packed = await resultOf(tiles.get([world, name]) as IDBRequest<ArrayBuffer | undefined>);
  return packed ? new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer() : null;
}

let waiting: { world: string; name: string; data: ArrayBuffer }[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
/** Set once there is no space left. */
let isFull = false;

async function flush() {
  clearTimeout(timer);
  timer = undefined;
  const batch = waiting;
  waiting = [];
  try {
    await change(async (worlds, tiles) => {
      const all = await listWorlds(worlds);
      let total = all.reduce((sum, [, { bytes }]) => sum + bytes, 0);
      const current = new Set(batch.map(({ world }) => world));
      for (const world of current) {
        const own = batch.filter(tile => tile.world === world);
        const added = own.reduce((sum, { data }) => sum + data.byteLength, 0);
        for (const [key, { bytes }] of all) {
          if (total + added <= MAX_BYTES) break;
          if (current.has(key) || bytes === 0) continue;
          worlds.delete(key);
          tiles.delete(tilesOf(key));
          total -= bytes;
        }
        if (total + added > MAX_BYTES) continue;
        for (const { name, data } of own) tiles.put(data, [world, name]);
        const before = all.find(([key]) => key === world)?.[1].bytes ?? 0;
        worlds.put({ bytes: before + added, used: Date.now() } satisfies StoredWorld, world);
        total += added;
      }
    });
  } catch (error) {
    // The browser may allow less than that. Everything still works, only without keeping more.
    if ((error as DOMException | null)?.name === 'QuotaExceededError') isFull = true;
  }
}

export async function write(world: string, name: string, tile: Blob) {
  if (isFull) return;
  const data = await new Response(tile.stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  waiting.push({ world, name, data });
  if (waiting.length >= BATCH) await flush();
  else timer ??= setTimeout(flush, BATCH_WAIT);
}

export async function size(): Promise<number> {
  const worlds = (await open()).transaction('worlds').objectStore('worlds');
  return (await listWorlds(worlds)).reduce((sum, [, { bytes }]) => sum + bytes, 0);
}

export async function clear() {
  await change(async (worlds, tiles) => {
    worlds.clear();
    tiles.clear();
  });
}
