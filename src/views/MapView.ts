import type { TextureLayer } from '../assets/blocks.ts';
import { onIconsChange, structureIcon } from '../structures/icons.ts';
import type { Marker } from '../structures/types.ts';
import { IS_PHONE } from '../target.ts';
import { themeFor } from '../worldgen/palette.ts';
import { VOID } from '../worldgen/SurfaceFinder.ts';
import { TILE_SAMPLES, tileKey, type TileJob, type TileResult, type World } from '../worldgen/types.ts';
import type { Building } from '../buildings/types.ts';
import { ICON_SIZE, iconSpacing, MovementKeys, preventAutoscroll, takeFocus, type Area, type BuildingArea, type Point, type TerrainViewer, type ViewEvents, type ViewOptions } from './types.ts';

const N = TILE_SAMPLES;
/** Screen pixels per block. */
const MAX_SCALE = 32;
const MAX_LEVEL = 11;
/** Generated beyond the screen edge: 2 chunks. */
const MARGIN_BLOCKS = 32;
/** Tiles kept in memory, or three screens full if that is more. */
const MAX_TILES = 4000;
/** Tiles this many levels coarser are generated first, as a preview. */
const PREVIEW_LEVELS = 2;
/** From this many pixels per block on, there are buildings, and also those below the ground. */
const BUILDING_SCALE = 0.35;
const HIDDEN_BUILDING_SCALE = 0.9;
const MAX_BUILDINGS = 120;
/** Buildings reach this far from where they are said to be, in blocks. */
const BUILDING_REACH = 128;
/** How many device pixels per screen pixel get columns of their own. */
const MAX_SHARPNESS = IS_PHONE ? 1 : 2;

interface Tile {
  image: HTMLCanvasElement;
  heights: Int16Array;
  biomes: Uint16Array;
}

/** Top-down map without a render distance: whatever is on screen gets generated. */
export class MapView implements TerrainViewer {
  private readonly container: HTMLElement;
  private readonly events: ViewEvents;
  private readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D;
  private readonly resizeObserver: ResizeObserver;
  private readonly keys: MovementKeys;
  /** Least recently used first. */
  private readonly tiles = new Map<string, Tile>();
  private readonly pointers = new Map<number, { x: number; y: number }>();

  private markers: Marker[] = [];
  private buildings = new Map<Marker, Building>();
  /** Buildings from above. */
  private readonly plans = new Map<Building, HTMLCanvasElement>();
  private marker: Marker | null = null;
  private world: World | null = null;
  private layer: number | null;
  /** The layer shown before, whose tiles stand in while new ones load. */
  private oldLayer: number | null;
  private background = '#0f172a';
  private x: number;
  private z: number;
  private scale = 3;
  private hover: { x: number; y: number } | null = null;
  private requested = '';
  private maxTiles = MAX_TILES;
  private needsDraw = true;
  private readonly forgetIcons: () => void;
  private frame = 0;
  private lastTime = 0;

  constructor(container: HTMLElement, center: Point, options: ViewOptions, events: ViewEvents) {
    this.container = container;
    this.events = events;
    this.layer = this.oldLayer = options.layer;
    this.x = center.x + 0.5;
    this.z = center.z + 0.5;
    this.context = this.canvas.getContext('2d', { alpha: false })!;
    this.canvas.style.cssText = 'display:block;width:100%;height:100%;cursor:grab';
    container.appendChild(this.canvas);
    this.keys = new MovementKeys(this.invalidate);
    this.forgetIcons = onIconsChange(this.invalidate);

    this.canvas.addEventListener('pointerdown', this.handleDown);
    this.canvas.addEventListener('pointermove', this.handleMove);
    this.canvas.addEventListener('pointerup', this.handleUp);
    this.canvas.addEventListener('pointercancel', this.handleUp);
    this.canvas.addEventListener('pointerleave', this.handleLeave);
    this.canvas.addEventListener('contextmenu', event => event.preventDefault());
    this.canvas.addEventListener('mousedown', preventAutoscroll);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.frame = requestAnimationFrame(this.tick);
  }

  setWorld(world: World | null) {
    this.tiles.clear();
    this.requested = '';
    this.world = world;
    this.background = world ? themeFor(world.config).sky : '#0f172a';
    this.invalidate();
  }

  setTextures(_layers: TextureLayer[], _size: number) {
    // The map shows each block in a single color.
  }

  setOptions({ layer }: ViewOptions) {
    if (layer === this.layer) return;
    this.oldLayer = this.layer;
    this.layer = layer;
    this.invalidate();
  }

  moveTo({ x, z }: Point) {
    this.x = x + 0.5;
    this.z = z + 0.5;
    this.invalidate();
  }

  addTile(result: TileResult) {
    if (result.kind !== 'map') return;
    const image = document.createElement('canvas');
    image.width = image.height = N;
    image.getContext('2d')!.putImageData(new ImageData(result.tile.pixels, N, N), 0, 0);
    this.tiles.set(tileKey(result.job), { image, heights: result.tile.heights, biomes: result.tile.biomes });
    for (const key of this.tiles.keys()) {
      if (this.tiles.size <= this.maxTiles) break;
      this.tiles.delete(key);
    }
    this.invalidate();
  }

  structureArea(spacing: number, kinds: number): Area | null {
    if (spacing * this.scale < iconSpacing(kinds)) return null;
    // Icons can reach into the screen from outside.
    const reach = (size: number) => (size / 2 + ICON_SIZE) / this.scale;
    return { x: this.x, z: this.z, reachX: reach(this.width), reachZ: reach(this.height) };
  }

  setMarkers(markers: Marker[]) {
    if (markers.length === 0 && this.markers.length === 0) return;
    // Those further south are in front.
    this.markers = markers.sort((a, b) => a.z - b.z);
    this.reportHover();
    this.invalidate();
  }

  buildingArea(): BuildingArea | null {
    if (this.scale < BUILDING_SCALE) return null;
    const reach = (size: number) => size / 2 / this.scale + BUILDING_REACH;
    return { x: this.x, z: this.z, reachX: reach(this.width), reachZ: reach(this.height), limit: MAX_BUILDINGS, layer: this.layer, isMap: true };
  }

  setBuildings(buildings: Map<Marker, Building>) {
    if (buildings.size === 0 && this.buildings.size === 0) return;
    this.buildings = buildings;
    const shown = new Set(buildings.values());
    for (const building of this.plans.keys()) if (!shown.has(building)) this.plans.delete(building);
    for (const building of shown) {
      const { plan } = building;
      if (!plan || this.plans.has(building)) continue;
      const image = document.createElement('canvas');
      image.width = plan.width;
      image.height = plan.depth;
      image.getContext('2d')!.putImageData(new ImageData(plan.pixels, plan.width, plan.depth), 0, 0);
      this.plans.set(building, image);
    }
    this.reportHover();
    this.invalidate();
  }

  setBuildingTextures(_layers: TextureLayer[]) {
    // Neither do buildings have any here.
  }

  getStats() {
    return { tiles: this.tiles.size };
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.keys.dispose();
    this.forgetIcons();
    this.canvas.remove();
  }

  private readonly invalidate = () => {
    this.needsDraw = true;
  };

  /** The level whose columns are about a device pixel wide, or single blocks when zoomed in. */
  private get level(): number {
    return Math.max(0, Math.min(MAX_LEVEL, Math.ceil(Math.log2(1 / (this.scale * Math.min(MAX_SHARPNESS, window.devicePixelRatio || 1))) - 0.25)));
  }

  private get width() {
    return this.container.clientWidth;
  }

  private get height() {
    return this.container.clientHeight;
  }

  private toWorld(px: number, py: number): Point {
    return { x: this.x + (px - this.width / 2) / this.scale, z: this.z + (py - this.height / 2) / this.scale };
  }

  private visibleTiles(level: number, margin: number): TileJob[] {
    const size = N << level;
    const from = this.toWorld(0, 0);
    const to = this.toWorld(this.width, this.height);
    const jobs: TileJob[] = [];
    for (let tz = Math.floor((from.z - margin) / size); tz <= Math.floor((to.z + margin) / size); tz += 1) {
      for (let tx = Math.floor((from.x - margin) / size); tx <= Math.floor((to.x + margin) / size); tx += 1) {
        jobs.push({ kind: 'map', level, tx, tz, layer: this.layer });
      }
    }
    return jobs;
  }

  /** Requests the tiles on screen and a little beyond, whenever that set changes. */
  private requestTiles() {
    if (!this.world || this.width === 0) return;
    const jobs = this.visibleTiles(this.level, MARGIN_BLOCKS);
    const signature = `${this.layer} ${this.level} ${jobs.length} ${jobs[0].tx} ${jobs[0].tz}`;
    if (signature === this.requested) return;
    this.requested = signature;
    // What is on screen must never make room for something else.
    this.maxTiles = Math.max(MAX_TILES, jobs.length * 3);
    const distance = ({ tx, tz, level }: TileJob) => {
      const size = N << level;
      return Math.hypot((tx + 0.5) * size - this.x, (tz + 0.5) * size - this.z);
    };
    const missing = jobs.filter(job => !this.tiles.has(tileKey(job))).sort((a, b) => distance(a) - distance(b));
    const previews = new Map<string, TileJob>();
    if (this.level + PREVIEW_LEVELS <= MAX_LEVEL) {
      for (const job of missing) {
        const preview = { ...job, level: job.level + PREVIEW_LEVELS, tx: job.tx >> PREVIEW_LEVELS, tz: job.tz >> PREVIEW_LEVELS };
        const key = tileKey(preview);
        if (!this.tiles.has(key)) previews.set(key, preview);
      }
    }
    this.events.onRequest([...previews.values(), ...missing]);
  }

  private draw() {
    const { context, canvas } = this;
    const ratio = canvas.width / Math.max(1, this.width);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    // Large pixels stay crisp, while ones smaller than those of the screen blend.
    context.imageSmoothingEnabled = this.scale * ratio * (1 << this.level) < 1;
    context.fillStyle = this.background;
    context.fillRect(0, 0, this.width, this.height);
    if (!this.world) return;

    // Edges are rounded to device pixels, so that neighbouring tiles meet exactly.
    const toScreenX = (x: number) => Math.round(((x - this.x) * this.scale + this.width / 2) * ratio) / ratio;
    const toScreenY = (z: number) => Math.round(((z - this.z) * this.scale + this.height / 2) * ratio) / ratio;
    const drawPart = (tile: Tile, sx: number, sy: number, part: number, x: number, z: number, size: number) => {
      const [x0, y0] = [toScreenX(x), toScreenY(z)];
      context.drawImage(tile.image, sx, sy, part, part, x0, y0, toScreenX(x + size) - x0, toScreenY(z + size) - y0);
    };
    const drawTile = (job: TileJob, depth: number): boolean => {
      const key = tileKey(job);
      const tile = this.tiles.get(key);
      const size = N << job.level;
      if (tile) {
        this.tiles.delete(key);
        this.tiles.set(key, tile);
        drawPart(tile, 0, 0, N, job.tx * size, job.tz * size, size);
        return true;
      }
      // Finer tiles stand in after zooming out.
      if (depth > 0 && job.level > 0) {
        for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          drawTile({ ...job, level: job.level - 1, tx: job.tx * 2 + i, tz: job.tz * 2 + j }, depth - 1);
        }
      }
      return false;
    };
    for (const job of this.visibleTiles(this.level, 0)) {
      const size = N << job.level;
      if (!this.tiles.has(tileKey(job))) {
        const old = this.tiles.get(tileKey({ ...job, layer: this.oldLayer }));
        if (old) {
          drawPart(old, 0, 0, N, job.tx * size, job.tz * size, size);
          continue;
        }
        // Coarser tiles stand in after zooming in.
        for (let up = 1; up <= 4; up += 1) {
          const parent = this.tiles.get(tileKey({ ...job, level: job.level + up, tx: job.tx >> up, tz: job.tz >> up }));
          if (!parent) continue;
          const part = N >> up;
          const mask = (1 << up) - 1;
          drawPart(parent, (job.tx & mask) * part, (job.tz & mask) * part, part, job.tx * size, job.tz * size, size);
          break;
        }
      }
      drawTile(job, 2);
    }
    for (const building of this.buildings.values()) {
      const image = this.plans.get(building);
      if (!image || !building.plan || (building.top === null && this.scale < HIDDEN_BUILDING_SCALE)) continue;
      const { x, z, width, depth } = building.plan;
      const [x0, y0] = [toScreenX(x), toScreenY(z)];
      context.drawImage(image, x0, y0, toScreenX(x + width) - x0, toScreenY(z + depth) - y0);
    }
    this.drawMarkers(ratio);
  }

  private drawMarkers(ratio: number) {
    const { context } = this;
    context.imageSmoothingEnabled = true;
    const draw = (marker: Marker, size: number) => {
      const x = Math.round(((marker.x + 0.5 - this.x) * this.scale + (this.width - size) / 2) * ratio) / ratio;
      const y = Math.round(((marker.z + 0.5 - this.z) * this.scale + this.height / 2 - size / 2 - this.lift(marker)) * ratio) / ratio;
      context.drawImage(structureIcon(marker.id, Math.max(2, Math.round(2 * ratio))), x, y, size, size);
    };
    for (const marker of this.markers) if (marker !== this.marker) draw(marker, ICON_SIZE);
    if (this.marker) draw(this.marker, ICON_SIZE * 1.4);
  }

  /** Icons are somewhat above the place they stand for, once that can be seen, in pixels. */
  private lift(marker: Marker): number {
    return this.buildings.get(marker)?.plan ? Math.min(ICON_SIZE, 4 * this.scale) + ICON_SIZE / 2 : 0;
  }

  /** The icon drawn at a place on screen. */
  private markerAt(px: number, py: number): Marker | null {
    const { x, z } = this.toWorld(px, py);
    const reach = ICON_SIZE / 2 / this.scale;
    // The last one drawn is on top.
    for (let i = this.markers.length - 1; i >= 0; i -= 1) {
      const marker = this.markers[i];
      if (Math.abs(marker.x + 0.5 - x) <= reach && Math.abs(marker.z + 0.5 - this.lift(marker) / this.scale - z) <= reach) return marker;
    }
    return null;
  }

  private columnAt(x: number, z: number): { y: number; biome: number } | null {
    for (let level = 0; level <= MAX_LEVEL; level += 1) {
      const size = N << level;
      const tx = Math.floor(x / size);
      const tz = Math.floor(z / size);
      const tile = this.tiles.get(tileKey({ kind: 'map', level, tx, tz, layer: this.layer }));
      if (!tile) continue;
      const i = Math.floor((x - tx * size) / (1 << level));
      const j = Math.floor((z - tz * size) / (1 << level));
      const at = j * N + i;
      return tile.heights[at] === VOID ? null : { y: tile.heights[at], biome: tile.biomes[at] };
    }
    return null;
  }

  private reportHover() {
    const marker = this.hover && this.markerAt(this.hover.x, this.hover.y);
    if (marker?.id !== this.marker?.id || marker?.x !== this.marker?.x || marker?.z !== this.marker?.z) this.events.onStructure(marker);
    if (marker !== this.marker) this.invalidate();
    this.marker = marker;
    if (!this.hover) {
      this.events.onHover(null);
      return;
    }
    const { x, z } = this.toWorld(this.hover.x, this.hover.y);
    const column = this.columnAt(x, z);
    this.events.onHover(
      column && this.world
        ? { x: Math.floor(x), y: column.y, z: Math.floor(z), biome: this.world.biomes[column.biome] }
        : null,
    );
  }

  private zoomAt(px: number, py: number, factor: number) {
    const before = this.toWorld(px, py);
    // Any farther out, tiles would get ever smaller and more numerous.
    const minScale = 1 / ((1 << MAX_LEVEL) * (window.devicePixelRatio || 1));
    this.scale = Math.max(minScale, Math.min(MAX_SCALE, this.scale * factor));
    const after = this.toWorld(px, py);
    this.x += before.x - after.x;
    this.z += before.z - after.z;
    this.invalidate();
  }

  private resize() {
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    // Resizing clears the canvas, so do not wait for the next frame.
    this.draw();
    this.invalidate();
  }

  private local(event: MouseEvent) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private readonly handleDown = (event: PointerEvent) => {
    this.canvas.setPointerCapture(event.pointerId);
    takeFocus();
    this.pointers.set(event.pointerId, this.local(event));
    this.canvas.style.cursor = 'grabbing';
    // Fingers touch without moving there first.
    this.hover = this.local(event);
    this.reportHover();
  };

  private readonly handleMove = (event: PointerEvent) => {
    const position = this.local(event);
    this.hover = position;
    const previous = this.pointers.get(event.pointerId);
    if (previous) {
      const other = [...this.pointers].find(([id]) => id !== event.pointerId)?.[1];
      if (other) {
        // Pinch: each finger accounts for its own share of the movement.
        const before = Math.hypot(previous.x - other.x, previous.y - other.y);
        const after = Math.hypot(position.x - other.x, position.y - other.y);
        if (before > 0) this.zoomAt(other.x, other.y, after / before);
      } else {
        this.x -= (position.x - previous.x) / this.scale;
        this.z -= (position.y - previous.y) / this.scale;
      }
      this.pointers.set(event.pointerId, position);
      this.invalidate();
    }
    this.reportHover();
  };

  private readonly handleUp = (event: PointerEvent) => {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size === 0) this.canvas.style.cursor = 'grab';
  };

  private readonly handleLeave = () => {
    this.hover = null;
    this.reportHover();
  };

  private readonly handleWheel = (event: WheelEvent) => {
    event.preventDefault();
    const { x, y } = this.local(event);
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1;
    this.zoomAt(x, y, Math.exp(-event.deltaY * lines * 0.0015));
  };

  private readonly tick = (time: number) => {
    this.frame = requestAnimationFrame(this.tick);
    const seconds = Math.min(0.1, (time - this.lastTime) / 1000);
    this.lastTime = time;
    const direction = this.keys.direction;
    if (direction && (direction.right !== 0 || direction.forward !== 0)) {
      const step = (500 * seconds) / this.scale;
      this.x += direction.right * step;
      this.z -= direction.forward * step;
      this.invalidate();
    }
    if (!this.needsDraw) return;
    this.needsDraw = false;
    this.requestTiles();
    this.draw();
    this.events.onMove({ x: this.x, z: this.z });
    this.events.onZoom(this.scale);
  };
}
