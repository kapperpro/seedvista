/** Runs the program's own generator, unchanged, in a browser window and compares it with what Minecraft made. */
import { loadScenery } from '/src/assets/world.ts';
import { BlockBits } from '/src/worldgen/BlockBits.ts';
import { mergeRegistries, readDatapack } from '/src/worldgen/datapack.ts';
import { resolveDimension } from '/src/worldgen/dimension.ts';
import { GpuGenerator } from '/src/worldgen/gpu/GpuGenerator.ts';
import { VOID } from '/src/worldgen/SurfaceFinder.ts';
import { TileBuilder } from '/src/worldgen/tiles.ts';
import { loadVanilla } from '/src/worldgen/vanilla.ts';

const N = 64;
const LEVELS = [0, 1, 2, 3, 4];

async function loadReference(world, place, side) {
  const [info, buffer] = await Promise.all([
    fetch(`/_reference/${world}/${place}.json`).then(r => r.json()),
    fetch(`/_reference/${world}/${place}.bin`).then(r => r.arrayBuffer()),
  ]);
  const bits = side * side * Math.ceil(info.height / 32);
  const quarts = (side / 4) ** 2 * (info.height / 4);
  return {
    ...info,
    solid: new Uint32Array(buffer, 0, bits),
    biomeAt: new Uint16Array(buffer, bits * 4, quarts),
    topBlock: new Uint16Array(buffer, bits * 4 + quarts * 2, side * side),
  };
}

/** Counts differences in height, and in biome at the same spot. */
class Tally {
  columns = 0; same = 0; within1 = 0; within4 = 0; sum = 0; worst = 0; biomes = 0; wrongBiomes = 0; blocks = 0; wrongBlocks = 0; ms = 0; tiles = 0; gpuMs = 0;
  causes = {};
  swaps = {};
  examples = [];

  height(own, real, cause) {
    this.columns += 1;
    const d = own === real ? 0 : own === VOID || real === VOID ? 999 : Math.abs(own - real);
    if (d === 0) this.same += 1;
    if (d <= 1) this.within1 += 1;
    if (d <= 4) this.within4 += 1;
    else this.causes[cause] = (this.causes[cause] ?? 0) + 1;
    if (d < 999) { this.sum += d; this.worst = Math.max(this.worst, d); }
  }

  biome(own, real) {
    this.biomes += 1;
    if (own === real) return;
    this.wrongBiomes += 1;
    const key = `${real} shown as ${own}`.replaceAll('minecraft:', '');
    this.swaps[key] = (this.swaps[key] ?? 0) + 1;
  }
}

/** One world. Returns per dimension, level and way of computing what was counted. */
export async function compare({ version, pack, places, side, seed, world, names }) {
  const started = performance.now();
  const vanilla = await loadVanilla(version, () => {});
  const packs = pack ? [(await readDatapack(new File([await (await fetch(`/_packs/${pack}`)).arrayBuffer()], pack))).forVersion(version)] : [];
  const registries = mergeRegistries(vanilla, packs);
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter?.requestDevice({ requiredLimits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 27 } });
  const problems = [];
  device?.addEventListener('uncapturederror', event => problems.push(event.error.message.slice(0, 300)));
  const results = [];

  for (const [dimension, list] of Object.entries(places)) {
    const config = resolveDimension(registries, dimension, vanilla, version);
    problems.push(...config.warnings);
    const scenery = await loadScenery(config, registries, packs, version);
    const builder = new TileBuilder({ config, biomes: scenery.biomes, blocks: scenery.blocks, style: 'blocks' }, BigInt(seed));
    const compiling = performance.now();
    const gpu = device && new GpuGenerator(device, config, BigInt(seed));
    await gpu?.ready;
    const readyMs = Math.round(performance.now() - compiling);
    const tallies = new Map();
    const tally = (level, way) => {
      const key = `${level} ${way}`;
      if (!tallies.has(key)) tallies.set(key, new Tally());
      return tallies.get(key);
    };

    for (const place of list) {
      const [px, pz] = place;
      const real = await loadReference(world, names[dimension][place.join()], side);
      // Chunks may reach higher than the terrain in them.
      if (real.minY !== config.minY || real.height < config.height) problems.push(`${dimension}: Minecraft has ${real.minY} + ${real.height}, here it is ${config.minY} + ${config.height}`);
      // The same rules for what counts as the surface, such as below the roof of the nether, but Minecraft's blocks.
      const { tops: realTops, runs: realRuns } = builder.generator.surface.sampleRuns(px, pz, 1, side, { stepY: 1, maxDepth: Infinity, blocks: new BlockBits(side, real.height, real.solid) });
      const words = Math.ceil(real.height / 32);
      for (const level of LEVELS) {
        const step = 1 << level;
        const width = N * step;
        const jobs = [];
        for (let tz = Math.floor(pz / width); tz * width < pz + side; tz += 1) for (let tx = Math.floor(px / width); tx * width < px + side; tx += 1) jobs.push({ kind: 'mesh', level, tx, tz, layer: null });
        const ways = { cpu: jobs.map(() => ({ isUnavailable: true })) };
        const requests = jobs.map(job => builder.gpuRequests(job, 'mesh')[0]);
        const usable = request => (gpu.can(request) ? request : request.instead);
        let gpuMs = 0;
        if (gpu && requests[0] && gpu.can(usable(requests[0]))) {
          const used = requests.map(usable);
          const from = performance.now();
          const found = await gpu.run(used);
          gpuMs = performance.now() - from;
          ways.gpu = found.map((values, i) => ({ [used[i].kind]: values }));
        }
        for (const [way, data] of Object.entries(ways)) {
          const t = tally(level, way);
          if (way === 'gpu') t.gpuMs += gpuMs;
          jobs.forEach((job, n) => {
            const from = performance.now();
            const grid = builder.sample(job, 1, true, data[n], true);
            t.ms += performance.now() - from;
            t.tiles += 1;
            for (let j = 0; j < N; j += 1) {
              for (let i = 0; i < N; i += 1) {
                const x = job.tx * width + i * step - px;
                const z = job.tz * width + j * step - pz;
                if (x < 0 || z < 0 || x >= side || z >= side) continue;
                const at = (j + 1) * grid.size + i + 1;
                const column = z * side + x;
                const top = grid.tops[at];
                const y = config.fluid === 'water' && top < config.seaLevel ? config.seaLevel : top;
                const quartY = Math.floor((Math.max(config.minY, y) - real.minY) / 4);
                const realBiome = real.biomes[real.biomeAt[(Math.min(real.height / 4 - 1, quartY) * (side / 4) + (z >> 2)) * (side / 4) + (x >> 2)]];
                t.height(top, realTops[column], config.hasCeiling ? realBiome : `${realBiome} (${real.blocks[real.topBlock[column]]})`.replaceAll('minecraft:', ''));
                if (top !== VOID) t.biome(scenery.biomes[grid.biomes[at]].id, realBiome);
                if (level !== 0) continue;
                // Every single block, which includes caves.
                const difference = new Uint32Array(words);
                for (const run of [grid.runs[at], realRuns[column]]) {
                  for (let k = 0; k < run.length; k += 2) for (let b = run[k + 1] - config.minY; b < run[k] - config.minY; b += 1) difference[b >> 5] ^= 1 << (b & 31);
                }
                for (let word of difference) for (; word !== 0; word &= word - 1) t.wrongBlocks += 1;
                t.blocks += config.height;
                if (way === 'cpu' && Math.abs(top - realTops[column]) > 4 && t.examples.length < 400) t.examples.push([place[0] + x, place[1] + z, top, realTops[column], real.blocks[real.topBlock[column]]]);
              }
            }
          });
        }
      }
    }
    gpu?.dispose();
    results.push({ dimension, readyMs, tallies: Object.fromEntries([...tallies].map(([key, t]) => [key, { ...t }])) });
  }
  device?.destroy();
  return { world, seconds: Math.round((performance.now() - started) / 1000), hasGpu: Boolean(device), problems: [...new Set(problems)], results };
}
