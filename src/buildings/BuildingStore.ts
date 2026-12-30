import type { TextureLayer } from '../assets/blocks.ts';
import type { StructureInput } from '../structures/StructureStore.ts';
import type { Marker } from '../structures/types.ts';
import type { BuildingArea, TerrainViewer } from '../views/types.ts';
import type { BiomeColors, Building, BuildingRequest, BuildingResponse } from './types.ts';

/** What buildings look like. */
export interface BuildingInput {
  /** Reads a file of Minecraft or of a pack. */
  read(path: string): Promise<Uint8Array | null>;
  colors: BiomeColors;
}

/** Buildings kept in memory. */
const MAX_BUILDINGS = 240;
/** Jobs the worker has at a time, so that it never runs dry. */
const MAX_JOBS = 2;
/** Structures below the ground can wait as if they were this much further away, in blocks. */
const UNDERGROUND = 1200;

/** Builds the structures a view shows, nearest first. */
export class BuildingStore {
  private worker: Worker | null = null;
  /** Least recently used first. Null for those that cannot be built. */
  private readonly buildings = new Map<string, Building | null>();
  /** The key a place was last shown with. */
  private readonly lastShown = new Map<string, string>();
  private readonly running = new Set<string>();
  private queue: { key: string; marker: Marker }[] = [];
  private epoch = 0;
  private structures: StructureInput | null = null;
  private input: BuildingInput | null = null;
  private seed = 0n;
  private viewer: TerrainViewer | null = null;
  private markers: Marker[] = [];
  private layers: TextureLayer[] = [];

  setViewer(viewer: TerrainViewer | null) {
    this.viewer = viewer;
    viewer?.setBuildingTextures(this.layers);
    this.update();
  }

  /** Sets the structures that can be seen. */
  setMarkers(markers: Marker[]) {
    this.markers = markers;
    this.update();
  }

  configure(structures: StructureInput | null, input: BuildingInput | null, seed: bigint) {
    if (structures?.config === this.structures?.config && structures?.data === this.structures?.data && input === this.input && seed === this.seed) return;
    this.structures = structures;
    this.input = input;
    this.seed = seed;
    this.epoch += 1;
    this.buildings.clear();
    this.lastShown.clear();
    this.running.clear();
    this.queue = [];
    this.layers = [];
    this.viewer?.setBuildings(new Map());
    this.viewer?.setBuildingTextures(this.layers);
    if (!structures || !input) return;
    if (!this.worker) {
      this.worker = new Worker(new URL('./buildings.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<BuildingResponse>) => this.receive(data);
      this.worker.onerror = event => console.warn(`Structures cannot be built: ${event.message}`);
    }
    this.post({ type: 'init', epoch: this.epoch, config: structures.config, data: structures.data, seed: seed.toString(), colors: input.colors });
    this.update();
  }

  dispose() {
    this.epoch += 1;
    this.viewer = null;
    this.worker?.terminate();
    this.worker = null;
  }

  private post(message: BuildingRequest) {
    this.worker?.postMessage(message);
  }

  private receive(data: BuildingResponse) {
    if (data.type === 'read') {
      // Answered in any case, as the worker waits for it.
      const reply = (bytes: Uint8Array | null) => this.post({ type: 'file', path: data.path, bytes });
      const reading = data.epoch === this.epoch ? this.input?.read(data.path) : undefined;
      if (reading) reading.then(reply, () => reply(null));
      else reply(null);
      return;
    }
    if (data.epoch !== this.epoch) return;
    if (data.type === 'error') console.warn(`${data.key ?? 'Structures'} cannot be built: ${data.message}`);
    if (data.key === null) return;
    this.running.delete(data.key);
    this.buildings.set(data.key, data.type === 'built' ? data.building : null);
    if (data.type === 'built' && data.layers.length > 0) {
      this.layers.push(...data.layers);
      this.viewer?.setBuildingTextures(this.layers);
    }
    this.update();
  }

  /** Works out which buildings the view needs, shows those there are, and has the others built. */
  private update() {
    const { viewer } = this;
    if (!viewer || !this.structures || !this.input) return;
    const area = viewer.buildingArea();
    const shown = new Map<Marker, Building>();
    this.queue = [];
    if (area) {
      const { structures } = this.structures.data;
      const isHidden = (marker: Marker) => area.layer === null && /^(underground_|strongholds)/.test(String(structures[marker.id]?.step));
      const distance = (marker: Marker) => Math.hypot(marker.x - area.x, marker.z - area.z) + (isHidden(marker) ? UNDERGROUND : 0);
      const near = this.markers
        // The map would not show them anyway.
        .filter(marker => !(area.isMap && isHidden(marker)) && Math.abs(marker.x - area.x) <= area.reachX && Math.abs(marker.z - area.z) <= area.reachZ)
        .sort((a, b) => distance(a) - distance(b))
        .slice(0, area.limit);
      for (const marker of near) {
        const place = `${marker.id} ${marker.chunkX} ${marker.chunkZ} ${area.isMap ? 'map' : '3d'} `;
        const key = place + area.layer;
        let building = this.buildings.get(key);
        if (building !== undefined) {
          this.buildings.delete(key);
          this.buildings.set(key, building);
        } else {
          if (!this.running.has(key)) this.queue.push({ key, marker });
          // How it was with another layer stands in.
          building = this.buildings.get(this.lastShown.get(place) ?? '');
        }
        if (!building) continue;
        if (this.buildings.has(key)) this.lastShown.set(place, key);
        shown.set(marker, building);
      }
      this.queue.reverse(); // taken from the end
      for (const key of this.buildings.keys()) {
        if (this.buildings.size <= MAX_BUILDINGS) break;
        this.buildings.delete(key);
      }
    }
    viewer.setBuildings(shown);
    if (area) this.dispatch(area);
  }

  private dispatch({ layer, isMap }: BuildingArea) {
    while (this.running.size < MAX_JOBS) {
      const next = this.queue.pop();
      if (!next) return;
      const { key, marker: { id, chunkX, chunkZ, x, z } } = next;
      this.running.add(key);
      this.post({ type: 'build', epoch: this.epoch, key, job: { id, chunkX, chunkZ, x, z, layer, isMap } });
    }
  }
}
