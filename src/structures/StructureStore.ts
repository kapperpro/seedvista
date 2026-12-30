import type { FoundStructure, StructureSource } from '../worldgen/structures.ts';
import type { StructureData } from '../worldgen/structureData.ts';
import type { DimensionConfig } from '../worldgen/types.ts';
import { BuildingStore, type BuildingInput } from '../buildings/BuildingStore.ts';
import type { TerrainViewer } from '../views/types.ts';
import { groupKey, groupStructures, structureName } from './groups.ts';
import type { Marker, StructureGroup, StructureInfo, StructureJob, StructureRequest, StructureResponse } from './types.ts';

export interface StructureInput {
  config: DimensionConfig;
  data: StructureData;
}

/** Areas are this many times as wide as structures are apart. */
const REGIONS = 4;
const CHUNK = 16;
/** Areas kept in memory. */
const MAX_AREAS = 20_000;
/** Milliseconds between looking at what the view needs. */
const INTERVAL = 100;
/** Jobs a worker has at a time, so that it never runs dry. */
const JOBS_PER_WORKER = 2;

interface Area {
  key: string;
  job: StructureJob;
  distance: number;
}

/** Finds the structures a view needs, nearest first, and hands them over as markers. */
export class StructureStore {
  private readonly onInfo: (info: StructureInfo | null) => void;
  /** Follows the markers. */
  private readonly buildings = new BuildingStore();
  private readonly workers: { worker: Worker; jobs: number; isReady: boolean }[] = [];
  /** Least recently used first. */
  private readonly areas = new Map<string, Marker[]>();
  private readonly running = new Set<string>();
  private queue: Area[] = [];
  private epoch = 0;
  private input: StructureInput | null = null;
  private seed = 0n;
  private viewer: TerrainViewer | null = null;
  private hidden: ReadonlySet<string> = new Set();
  private sources: StructureSource[] = [];
  private groups: StructureGroup[] = [];
  private warnings: string[] = [];
  private error: string | null = null;
  private tooFar: string[] = [];
  private isReady = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastInfo = '';

  constructor(onInfo: (info: StructureInfo | null) => void) {
    this.onInfo = onInfo;
  }

  setViewer(viewer: TerrainViewer | null) {
    this.viewer = viewer;
    this.buildings.setViewer(viewer);
    this.changed();
  }

  setHidden(hidden: ReadonlySet<string>) {
    this.hidden = hidden;
    this.changed();
  }

  /** Sets the world whose structures to find, or none, and how they look, if that is known. */
  configure(input: StructureInput | null, buildings: BuildingInput | null, seed: bigint) {
    this.buildings.configure(input, buildings, seed);
    if (input?.config === this.input?.config && input?.data === this.input?.data && seed === this.seed) return;
    this.input = input;
    this.seed = seed;
    this.epoch += 1;
    this.areas.clear();
    this.running.clear();
    this.queue = [];
    this.sources = [];
    this.groups = [];
    this.warnings = [];
    this.tooFar = [];
    this.error = null;
    this.isReady = false;
    this.show([]);
    if (input) {
      this.startWorkers();
      for (const slot of this.workers) {
        slot.jobs = 0;
        slot.isReady = false;
        slot.worker.postMessage({ type: 'init', epoch: this.epoch, ...input, seed: seed.toString() } satisfies StructureRequest);
      }
    }
    this.report();
  }

  /** The view moved, or something else it depends on is different. */
  readonly changed = () => {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.update();
    }, INTERVAL);
  };

  dispose() {
    this.epoch += 1;
    clearTimeout(this.timer);
    this.viewer = null;
    this.buildings.dispose();
    this.workers.forEach(({ worker }) => worker.terminate());
    this.workers.length = 0;
  }

  private startWorkers() {
    if (this.workers.length > 0) return;
    const count = (navigator.hardwareConcurrency || 4) >= 6 ? 2 : 1;
    for (let i = 0; i < count; i += 1) {
      const worker = new Worker(new URL('./structures.worker.ts', import.meta.url), { type: 'module' });
      const slot = { worker, jobs: 0, isReady: false };
      worker.onmessage = ({ data }: MessageEvent<StructureResponse>) => {
        if (data.epoch !== this.epoch) return;
        if (data.type === 'error') this.fail(data.message);
        else if (data.type === 'ready') {
          slot.isReady = true;
          if (!this.isReady) {
            this.isReady = true;
            this.sources = data.sources;
            this.groups = groupStructures(data.sources);
            this.warnings = data.warnings;
            this.update();
          }
          this.dispatch();
        } else {
          slot.jobs -= 1;
          this.running.delete(data.key);
          this.areas.set(data.key, data.found.map(toMarker));
          this.dispatch();
          this.changed();
        }
      };
      worker.onerror = event => this.fail(event.message || 'The structure worker could not start');
      this.workers.push(slot);
    }
  }

  private fail(message: string) {
    this.epoch += 1;
    this.queue = [];
    this.running.clear();
    this.isReady = false;
    this.error = message;
    this.show([]);
    this.report();
  }

  private show(markers: Marker[]) {
    this.viewer?.setMarkers(markers);
    this.buildings.setMarkers(markers);
  }

  private isShown = ({ id, kinds }: StructureSource) => kinds.some(kind => !this.hidden.has(groupKey(id, kind)));

  /** Works out which areas the view needs, shows what is known of them, and searches the rest. */
  private update() {
    const { viewer } = this;
    if (!viewer || !this.isReady) return;
    const shown = this.sources.filter(this.isShown);
    const markers: Marker[] = [];
    const missing: Area[] = [];
    const tooFar = new Set<string>();
    for (const source of shown) {
      const spacing = source.spacing * CHUNK;
      const view = viewer.structureArea(spacing, shown.length);
      if (!view) {
        for (const kind of source.kinds) if (!this.hidden.has(groupKey(source.id, kind))) tooFar.add(groupKey(source.id, kind));
        continue;
      }
      const chunks = Math.max(4, source.spacing * REGIONS);
      const size = chunks * CHUNK;
      const [x0, x1, z0, z1] = [view.x - view.reachX, view.x + view.reachX, view.z - view.reachZ, view.z + view.reachZ].map(at => Math.floor(at / size));
      for (let j = z0; j <= z1; j += 1) {
        for (let i = x0; i <= x1; i += 1) {
          const key = `${source.id} ${i} ${j}`;
          const known = this.areas.get(key);
          if (known) {
            this.areas.delete(key);
            this.areas.set(key, known);
            for (const marker of known) {
              if (!this.hidden.has(marker.group) && Math.abs(marker.x - view.x) <= view.reachX && Math.abs(marker.z - view.z) <= view.reachZ) markers.push(marker);
            }
          } else if (!this.running.has(key)) {
            missing.push({
              key,
              job: { set: source.id, minX: i * chunks, minZ: j * chunks, maxX: (i + 1) * chunks - 1, maxZ: (j + 1) * chunks - 1 },
              distance: Math.hypot((i + 0.5) * size - view.x, (j + 0.5) * size - view.z) - size / 2,
            });
          }
        }
      }
    }
    this.queue = missing.sort((a, b) => b.distance - a.distance); // taken from the end
    for (const key of this.areas.keys()) {
      if (this.areas.size <= MAX_AREAS) break;
      this.areas.delete(key);
    }
    this.tooFar = [...tooFar];
    this.show(markers);
    this.dispatch();
    this.report();
  }

  private dispatch() {
    for (let round = 0; round < JOBS_PER_WORKER; round += 1) {
      for (const slot of this.workers) {
        if (!slot.isReady || slot.jobs > round) continue;
        const area = this.queue.pop();
        if (!area) return;
        slot.jobs += 1;
        this.running.add(area.key);
        slot.worker.postMessage({ type: 'find', epoch: this.epoch, key: area.key, job: area.job } satisfies StructureRequest);
      }
    }
  }

  private report() {
    const info: StructureInfo | null = this.input && {
      groups: this.groups,
      warnings: this.warnings,
      tooFar: this.tooFar,
      isLoading: !this.error && (!this.isReady || this.queue.length + this.running.size > 0),
      error: this.error,
    };
    const signature = JSON.stringify(info);
    if (signature === this.lastInfo) return;
    this.lastInfo = signature;
    this.onInfo(info);
  }
}

const toMarker = ({ id, set, chunkX, chunkZ, at }: FoundStructure): Marker => (
  { id, name: structureName(id), group: groupKey(set, id), chunkX, chunkZ, x: at[0], y: at[1], z: at[2] }
);
