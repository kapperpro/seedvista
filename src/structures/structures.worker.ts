import { createGenerator } from '../worldgen/generator.ts';
import { StructureFinder } from '../worldgen/structures.ts';
import type { StructureRequest, StructureResponse } from './types.ts';

let currentEpoch = -1;
let finder: StructureFinder | undefined;

const send = (message: StructureResponse) => self.postMessage(message);

self.onmessage = ({ data }: MessageEvent<StructureRequest>) => {
  const { epoch } = data;
  try {
    if (data.type === 'init') {
      currentEpoch = epoch;
      finder = undefined;
      const seed = BigInt(data.seed);
      finder = new StructureFinder(data.config, createGenerator(data.config, seed), data.data, seed);
      send({ type: 'ready', epoch, sources: finder.sources, warnings: finder.warnings });
      return;
    }
    if (epoch !== currentEpoch || !finder) return;
    const { set, minX, minZ, maxX, maxZ } = data.job;
    send({ type: 'found', epoch, key: data.key, found: finder.find(minX, minZ, maxX, maxZ, new Set([set])) });
  } catch (error) {
    finder = undefined;
    send({ type: 'error', epoch, message: error instanceof Error ? error.message : String(error) });
  }
};
