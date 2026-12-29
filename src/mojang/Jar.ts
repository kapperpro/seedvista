/** Reads single files out of Minecraft's own .jar on Mojang's servers, downloading only the parts they are in. */

interface Entry {
  at: number;
  packedSize: number;
  size: number;
  isPacked: boolean;
  /** Bytes in front of the data, roughly: the archive repeats the name there. */
  header: number;
}

const BLOCK = 1 << 17;
/** Blocks per request; several requests at once are faster than a long one. */
const MAX_RUN = 8;
/** These files never change, so downloaded parts are kept between visits. */
const CACHE_NAME = 'minecraft-jars';
/** Where versions before this one kept single files. */
const OLD_CACHE_NAME = 'minecraft-assets';
const UNREACHABLE = "Could not reach Mojang's servers, where Minecraft's files come from";

async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Runs once everything that is about to happen anyway has happened. Unlike a timer, this is not slowed down in hidden pages. */
function soon(run: () => void) {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    run();
  };
  port2.postMessage(null);
}

export class Jar {
  private readonly url: string;
  private readonly size: number;
  private readonly blocks = new Map<number, Promise<Uint8Array<ArrayBuffer>>>();
  private wanted: { index: number; resolve: (bytes: Uint8Array<ArrayBuffer>) => void; reject: (error: unknown) => void }[] = [];
  private directory: Promise<Map<string, Entry>> | null = null;
  /** The complete file, if parts of it cannot be had. */
  private whole: Promise<Uint8Array<ArrayBuffer>> | null = null;
  private givesParts = false;
  private readonly cache: Promise<Cache | null>;

  constructor(url: string, size: number) {
    this.url = url;
    this.size = size;
    // Not available on insecure pages.
    this.cache = 'caches' in globalThis ? caches.open(CACHE_NAME).catch(() => null) : Promise.resolve(null);
    if ('caches' in globalThis) caches.delete(OLD_CACHE_NAME).catch(() => {});
  }

  /** Paths of all files. */
  async list(): Promise<string[]> {
    return [...(await this.entries()).keys()];
  }

  /** Null if there is no such file. */
  async read(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const entry = (await this.entries()).get(path);
    if (!entry) return null;
    const { at, packedSize, size, isPacked, header } = entry;
    let bytes = await this.bytes(at, Math.min(this.size, at + header + packedSize));
    const view = new DataView(bytes.buffer);
    if (view.getUint32(0, true) !== 0x04034b50) throw new Error(`Minecraft's file is damaged at ${path}`);
    const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    if (start > header) bytes = await this.bytes(at, at + start + packedSize);
    const packed = bytes.slice(start, start + packedSize);
    const data = isPacked ? await inflate(packed) : packed;
    if (data.length !== size) throw new Error(`Minecraft's file is damaged at ${path}`);
    return data;
  }

  private entries(): Promise<Map<string, Entry>> {
    if (!this.directory) {
      this.directory = this.readDirectory();
      this.directory.catch(() => { this.directory = null; }); // offline: try again next time
    }
    return this.directory;
  }

  private async readDirectory(): Promise<Map<string, Entry>> {
    // The directory is at the end, and says itself where it starts.
    const tail = await this.bytes(Math.max(0, this.size - 1024), this.size);
    const end = new DataView(tail.buffer);
    let at = tail.length - 22;
    while (at >= 0 && end.getUint32(at, true) !== 0x06054b50) at -= 1;
    if (at < 0) throw new Error("Minecraft's file cannot be read");
    const count = end.getUint16(at + 10, true);
    const start = end.getUint32(at + 16, true);
    const bytes = await this.bytes(start, start + end.getUint32(at + 12, true));
    const view = new DataView(bytes.buffer);
    const decoder = new TextDecoder();
    const entries = new Map<string, Entry>();
    for (let i = 0, p = 0; i < count; i += 1) {
      const nameLength = view.getUint16(p + 28, true);
      const extraLength = view.getUint16(p + 30, true);
      entries.set(decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength)), {
        isPacked: view.getUint16(p + 10, true) !== 0,
        packedSize: view.getUint32(p + 20, true),
        size: view.getUint32(p + 24, true),
        at: view.getUint32(p + 42, true),
        header: 30 + nameLength + extraLength + 32,
      });
      p += 46 + nameLength + extraLength + view.getUint16(p + 32, true);
    }
    return entries;
  }

  private async bytes(from: number, to: number): Promise<Uint8Array<ArrayBuffer>> {
    const first = Math.floor(from / BLOCK);
    const blocks = await Promise.all(Array.from({ length: Math.ceil(to / BLOCK) - first }, (_, i) => this.block(first + i)));
    const result = new Uint8Array(to - from);
    blocks.forEach((block, i) => {
      const start = (first + i) * BLOCK;
      result.set(block.subarray(Math.max(0, from - start), Math.max(0, to - start)), Math.max(0, start - from));
    });
    return result;
  }

  private block(index: number): Promise<Uint8Array<ArrayBuffer>> {
    let block = this.blocks.get(index);
    if (!block) {
      block = new Promise((resolve, reject) => {
        if (this.wanted.push({ index, resolve, reject }) === 1) soon(() => void this.load());
      });
      block.catch(() => this.blocks.delete(index));
      this.blocks.set(index, block);
    }
    return block;
  }

  private lengthOf(index: number): number {
    return Math.min(BLOCK, this.size - index * BLOCK);
  }

  /** Gets all blocks that are wanted, neighbours in one go. */
  private async load() {
    const wanted = this.wanted.sort((a, b) => a.index - b.index);
    this.wanted = [];
    const cache = await this.cache;
    const stored = await Promise.all(wanted.map(async ({ index }) => {
      const response = await cache?.match(this.keyOf(index)).catch(() => undefined);
      const bytes = response && new Uint8Array(await response.arrayBuffer());
      return bytes?.length === this.lengthOf(index) ? bytes : null;
    }));
    const runs: (typeof wanted)[] = [];
    wanted.forEach((block, i) => {
      const bytes = stored[i];
      const run = runs.at(-1);
      if (bytes) block.resolve(bytes);
      else if (run && run.length < MAX_RUN && run[run.length - 1].index === block.index - 1) run.push(block);
      else runs.push([block]);
    });
    await Promise.all(runs.map(async run => {
      try {
        const from = run[0].index * BLOCK;
        const bytes = await this.download(from, Math.min(this.size, from + run.length * BLOCK));
        for (const [i, { index, resolve }] of run.entries()) {
          const block = bytes.slice(i * BLOCK, i * BLOCK + this.lengthOf(index));
          resolve(block);
          cache?.put(this.keyOf(index), new Response(block)).catch(() => {});
        }
      } catch (error) {
        run.forEach(({ reject }) => reject(error));
      }
    }));
  }

  private keyOf(index: number): string {
    return `${this.url}?block=${index}`;
  }

  private async download(from: number, to: number): Promise<Uint8Array<ArrayBuffer>> {
    let isRefused = false;
    for (let attempt = 0; attempt < 2 && !this.whole && !isRefused; attempt += 1) {
      try {
        // Chromium's own cache turns every other request for a part into one for the complete file.
        const response = await fetch(this.url, { headers: { Range: `bytes=${from}-${to - 1}` }, cache: 'no-store' });
        if (response.status === 206) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length === to - from) {
            this.givesParts = true;
            return bytes;
          }
        } else {
          isRefused = true;
          await response.body?.cancel();
        }
      } catch {
        // Offline, or a browser that first asks whether parts may be requested, which Mojang's servers turn down.
      }
    }
    if (this.givesParts && !isRefused) throw new Error(UNREACHABLE); // then the complete file would not arrive either
    if (!this.whole) {
      this.whole = this.downloadWhole();
      this.whole.catch(() => { this.whole = null; });
    }
    return (await this.whole).subarray(from, to);
  }

  private async downloadWhole(): Promise<Uint8Array<ArrayBuffer>> {
    let response: Response;
    try {
      response = await fetch(this.url);
    } catch {
      throw new Error(UNREACHABLE);
    }
    if (!response.ok) throw new Error(`Could not download Minecraft's files from Mojang (HTTP ${response.status})`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== this.size) throw new Error("Minecraft's file from Mojang is incomplete");
    return bytes;
  }
}
