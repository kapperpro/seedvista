import * as THREE from 'three';
import { PARTS, type Building } from '../buildings/types.ts';
import type { TextureLayer } from '../assets/blocks.ts';
import { onIconsChange, structureIcon } from '../structures/icons.ts';
import type { Marker } from '../structures/types.ts';
import { themeFor, type Theme } from '../worldgen/palette.ts';
import { VOID } from '../worldgen/SurfaceFinder.ts';
import { TILE_SAMPLES, tileKey, type QuadData, type TileJob, type TileResult, type World } from '../worldgen/types.ts';
import { BlockMaterials } from './blockMaterial.ts';
import { ICON_SIZE, iconSpacing, MovementKeys, preventAutoscroll, takeFocus, type Area, type BuildingArea, type Point, type TerrainViewer, type ViewEvents, type ViewOptions } from './types.ts';

/** Largest tiles: every 1024th column, 65536 blocks a side. */
const MAX_LEVEL = 10;
/** Every nth level is generated as a preview, while tiles of more detail are still missing. */
const PREVIEW_LEVELS = 2;
/** Tiles this many levels finer stand in for missing ones. */
const DETAIL_LEVELS = 2;
/** Limits of the automatic render distance, in blocks. */
const MIN_RADIUS = 12_288;
const MAX_RADIUS = 400_000;
/** Without level of detail, single blocks everywhere would otherwise overwhelm the graphics card. */
const MAX_RADIUS_WITHOUT_LOD = 768;
/** Frames measured before adapting quality. */
const FRAMES_PER_CHECK = 45;
/** The scene is shifted whenever the camera gets this far from its origin, to keep float precision. */
const ORIGIN_GRID = 2048;
const SHADOW_REACH = 320;
const SHADOW_MAP_SIZE = 4096;
/** How far to look for the ground in front of the camera. */
const LOOK_DISTANCE = 400_000;
/** Where the camera starts, seen from what it looks at. */
const OVERVIEW = new THREE.Vector3(90, 110, 130);
/** How high the camera can fly above the world. */
const MAX_ALTITUDE = 120_000;
/** Radians to turn per pixel dragged. */
const TURN_SPEED = 0.0032;
/** How many times faster it goes with Ctrl. */
const SPRINT = 2.5;
const MAX_PITCH = Math.PI / 2 - 0.01;
/** Tiles kept in memory after leaving the view. */
const SPARE_TILES = 250;
/** Caves are added last, to tiles this close. */
const CAVE_REACH = 200;
/** Milliseconds per frame to spend on new tiles, and more if frames are slow anyway. */
const TILE_BUDGET = 4;
/** Milliseconds between updates of what is shown while tiles arrive, and of shadows. */
const SHOW_INTERVAL = 120;
const SHADOW_INTERVAL = 400;
/** Frames should not take longer than this, which is more than 30 a second. */
const SLOW_FRAME = 27;
const FAST_FRAME = 12;
/** Icons in 3D are smaller than on the map and let the terrain shine through. */
const ICON_SIZE_3D = ICON_SIZE * 0.87;
const ICON_OPACITY = 0.75;
/** How far above a building its icon floats, in blocks, and how far above the ground while that is not there. */
const ICON_HEIGHT = 2;
const ICON_HEIGHT_ALONE = 6;
/** How far away there are buildings, in blocks, and how many. */
const BUILDING_REACH = 1500;
const MAX_BUILDINGS = 60;
/** Seen from the side, structures crowd together, so they are only shown this many times as far as they are apart. */
const MIN_ICON_REACH = 6;
const MAX_ICON_REACH = 16;
/** Icons shown at once; the nearest ones win. */
const MAX_ICONS = 400;
/** How close the camera gets to blocks. */
const BODY = 0.35;

/** A tile the view needs, or one that is split into tiles of more detail. */
interface TileNode {
  key: string;
  job: TileJob;
  /** Empty for tiles to be shown themselves. */
  children: TileNode[];
  /** How large it appears, roughly. */
  weight: number;
  distance: number;
}

interface Tile {
  job: TileJob;
  size: number;
  meshes: THREE.Mesh[];
  heights: Int16Array;
  biomes: Uint16Array;
  starts?: Uint16Array;
  runs?: Int16Array;
}

/** A square of the world, in blocks. */
interface Square {
  x: number;
  z: number;
  size: number;
}

/** A tile to be shown, or only the part of it where there is nothing better. */
interface Piece {
  key: string;
  part: Square | null;
}

interface Icon {
  marker: Marker;
  sprite: THREE.Sprite;
}

/** Frees the copy of data that the graphics card has by now. */
function forget(this: THREE.BufferAttribute) {
  (this as { array: unknown }).array = null;
}

/** A whole number for the place of a tile. */
const placeKey = (tx: number, tz: number) => tx * 2 ** 26 + tz;

const tileSize = (job: { level: number }) => TILE_SAMPLES << job.level;

const squareOf = ({ level, tx, tz }: Pick<TileJob, 'level' | 'tx' | 'tz'>): Square => {
  const size = tileSize({ level });
  return { x: tx * size, z: tz * size, size };
};

/** Block terrain around a camera that flies freely: single blocks nearby, coarser ones further away. */
export class View3D implements TerrainViewer {
  private readonly container: HTMLElement;
  private readonly events: ViewEvents;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(60, 1, 1, 20_000);
  private readonly sky = new THREE.HemisphereLight('#e6eff8', '#a8a299', 2.4);
  private readonly sun = new THREE.DirectionalLight('#fff3dd', 2.2);
  private readonly materials: BlockMaterials;
  private readonly resizeObserver: ResizeObserver;
  private readonly keys: MovementKeys;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  /** Shared by all tiles: the corners of a quad, and its two triangles. */
  private readonly corners = new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0]), 3);
  private readonly quadIndex = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1);
  /** Where the mouse was when dragging hid it. */
  private readonly ping = document.createElement('div');

  private options: ViewOptions;
  private world: World | null = null;
  private radius = MIN_RADIUS;
  /** Adapts to the speed of the graphics card: above 1 for more quality, below for less. */
  private quality = 1;
  private maxQuality = 1.5;
  private frameCount = 0;
  private frameTime = 0;
  private renderedLastFrame = false;
  private theme?: Theme;
  private dimension?: string;
  /** World position of the scene's origin. */
  private originX = 0;
  private originZ = 0;

  private readonly tiles = new Map<string, Tile>();
  /** How many tiles there are up to `DETAIL_LEVELS` below others, by the key of those. */
  private readonly below = new Map<string, number>();
  private wanted = new Map<string, TileJob>();
  private readonly shown = new Set<string>();
  /** Parts of coarse tiles that fill gaps between those shown. */
  private readonly patches = new Map<string, THREE.Mesh[]>();
  /** The tiles shown, per level by their place. */
  private shownAt: Map<number, Tile>[] = [];
  /** The tiles asked for last. */
  private requested = new Set<string>();
  private missing = new Set<string>();
  private roots: TileNode[] = [];
  /** Generated tiles waiting for their turn. */
  private arrived: TileResult[] = [];
  private isLoading = false;

  private readonly buildingMaterials: BlockMaterials;
  /** Buildings of structures, which move along with the scene's origin. */
  private readonly buildings = new THREE.Group();
  private readonly buildingMeshes = new Map<Building, THREE.Mesh>();
  private buildingOf = new Map<Marker, Building>();

  /** Icons of structures, which move along with the scene's origin. */
  private readonly icons = new THREE.Group();
  private readonly iconMaterials = new Map<HTMLCanvasElement, THREE.SpriteMaterial>();
  private shownIcons: Icon[] = [];
  private icon: Icon | null = null;
  private iconsChanged = false;
  private readonly forgetIcons: () => void;

  private pointerMoved = false;
  private needsRender = true;
  private isDisposed = false;
  private tilesChanged = false;
  private lastShown = 0;
  private buildingLayers: TextureLayer[] = [];
  private knownLayers = 0;
  private shadowsChanged = false;
  private lastShadows = 0;
  /** Lowered where even the least detail is too much. */
  private resolution = 1;
  private frame = 0;
  private lastTime = 0;
  private lastUpdate: THREE.Vector3 | null = null;
  /** The direction the tiles were last requested for. */
  private lastYaw = 0;
  /** Where the camera looks: 0 is north, and straight ahead. */
  private yaw = 0;
  private pitch = 0;
  /** What the camera looks at, in scene coordinates, and how far away that is. */
  private readonly focus = new THREE.Vector3();
  private focusDistance = 200;
  /** What is left of the flight started by scrolling. */
  private readonly flight = new THREE.Vector3();
  /** Seconds the movement keys have been held. */
  private heldFor = 0;
  /** Until the user takes over, the camera stays above the ground it was sent to. */
  private isSettling = true;
  /** After a change of world, the camera rises out of the ground if there is some now. */
  private isRising = false;
  private readonly pointers = new Map<number, { x: number; y: number; button: number }>();
  /** Blocks moved per pixel dragged; stays the same while dragging. */
  private dragScale = 1;
  private readonly lastShadow = new THREE.Vector3(Infinity, 0, 0);

  constructor(container: HTMLElement, center: Point, options: ViewOptions, events: ViewEvents) {
    this.container = container;
    this.events = events;
    this.options = options;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.autoUpdate = false;
    container.appendChild(this.renderer.domElement);
    this.materials = new BlockMaterials(this.renderer.capabilities.getMaxAnisotropy());
    this.buildingMaterials = new BlockMaterials(this.renderer.capabilities.getMaxAnisotropy(), true);

    this.sun.castShadow = true;
    const { shadow } = this.sun;
    shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    shadow.camera.left = shadow.camera.bottom = -SHADOW_REACH;
    shadow.camera.right = shadow.camera.top = SHADOW_REACH;
    shadow.camera.near = 1;
    shadow.camera.far = 2000;
    shadow.normalBias = 0.4;
    this.scene.add(this.sky, this.sun, this.sun.target, this.buildings, this.icons);

    this.keys = new MovementKeys(this.invalidate);
    this.forgetIcons = onIconsChange(() => this.renewIcons());

    this.ping.style.cssText = 'position:absolute;width:56px;height:56px;margin:-28px 0 0 -28px;border:4px solid #34d399;border-radius:50%;pointer-events:none;opacity:0;box-shadow:0 0 0 2px #0f172a, inset 0 0 0 2px #0f172a';
    container.appendChild(this.ping);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('webglcontextlost', () => {
      if (!this.isDisposed) setTimeout(() => { if (!this.isDisposed) events.onLost(); }, 500);
    });
    canvas.style.cursor = 'grab';
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerUp);
    canvas.addEventListener('contextmenu', event => event.preventDefault());
    canvas.addEventListener('mousedown', preventAutoscroll);
    this.renderer.domElement.addEventListener('wheel', this.handleWheel, { passive: false });
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove);
    this.renderer.domElement.addEventListener('pointerleave', this.handlePointerLeave);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();

    this.moveTo(center);
    this.frame = requestAnimationFrame(this.tick);
  }

  setWorld(world: World | null) {
    if (this.world) this.isRising = this.altitude > 0;
    this.clearPatches();
    this.tiles.forEach(tile => this.disposeTile(tile));
    this.tiles.clear();
    this.below.clear();
    this.shown.clear();
    this.shownAt = [];
    this.requested.clear();
    this.missing.clear();
    this.wanted.clear();
    this.roots = [];
    this.arrived = [];
    this.world = world;
    if (world) {
      const { config } = world;
      if (this.dimension !== undefined && this.dimension !== config.id) this.moveTo(this.center);
      this.dimension = config.id;
      this.theme = themeFor(config);
      this.scene.background = new THREE.Color(this.theme.sky);
      this.scene.fog = new THREE.Fog(this.theme.sky, 1, 2);
      this.materials.fluid.opacity = config.fluid === 'lava' ? 1 : 0.72;
      this.materials.fluid.emissive.set(config.fluid === 'lava' ? '#5a2000' : '#000000');
      this.updateTiles();
    }
    this.invalidate();
  }

  setTextures(layers: TextureLayer[], size: number) {
    this.materials.setTextures(layers, size);
    this.invalidate();
  }

  setOptions(options: ViewOptions) {
    this.options = options;
    this.updateTiles();
  }

  moveTo({ x, z }: Point) {
    this.focus.set(x + 0.5 - this.originX, 70, z + 0.5 - this.originZ);
    this.camera.position.copy(this.focus).add(OVERVIEW);
    this.yaw = Math.atan2(OVERVIEW.x, OVERVIEW.z);
    this.pitch = -Math.atan2(OVERVIEW.y, Math.hypot(OVERVIEW.x, OVERVIEW.z));
    this.focusDistance = OVERVIEW.length();
    this.flight.set(0, 0, 0);
    this.isSettling = true;
    this.turn();
    this.rebase();
    this.updateTiles();
  }

  addTile(result: TileResult) {
    this.arrived.push(result);
  }

  /** Takes over new tiles, but only so many per frame that the view stays smooth. */
  private addArrived(elapsed: number) {
    this.isLoading = this.arrived.length > 0 || this.missing.size > 0;
    if (this.arrived.length === 0) return;
    const start = performance.now();
    // Very long frames mean that the page is in the background.
    const budget = elapsed > 250 ? 250 : Math.max(TILE_BUDGET, Math.min(10, elapsed * 0.2));
    let count = 0;
    while (count < this.arrived.length && performance.now() - start < budget) {
      this.placeTile(this.arrived[count]);
      count += 1;
    }
    this.arrived.splice(0, count);
  }

  private placeTile(result: TileResult) {
    if (result.kind !== 'mesh') return;
    const { job, tile } = result;
    const key = tileKey(job);
    this.missing.delete(key);
    // The view may have moved on.
    if (!this.requested.has(key) && !this.wanted.has(key)) return;
    const old = this.tiles.get(key);
    if (old?.job.caves && job.caves === false) return;
    if (old) {
      this.disposePatches(key);
      this.disposeTile(old);
    } else this.countBelow(job, 1);
    const size = tileSize(job);
    const meshes: THREE.Mesh[] = [];
    // Caves are apart from the rest, as they throw no shadows.
    for (const [quads, material] of [[tile.solid, this.materials.solid], [tile.caves, this.materials.solid], [tile.fluid, this.materials.fluid]] as const) {
      if (quads.sizes.length === 0) continue;
      const mesh = this.createMesh(quads, size, tile.unit, material);
      mesh.castShadow = mesh.receiveShadow = quads === tile.solid;
      // Fluid surfaces sit slightly below the top of their block.
      mesh.position.set(job.tx * size - this.originX, quads === tile.fluid ? -0.11 : 0, job.tz * size - this.originZ);
      mesh.visible = this.shown.has(key);
      this.scene.add(mesh);
      meshes.push(mesh);
    }
    this.tiles.set(key, { job, size, meshes, heights: tile.heights, biomes: tile.biomes, starts: tile.starts, runs: tile.runs });
    if (this.shown.has(key)) this.shownAt[job.level]?.set(placeKey(job.tx, job.tz), this.tiles.get(key)!);
    if (job.level <= 2) this.shadowsChanged = true;
    this.tilesChanged = true;
    this.invalidate();
  }

  structureArea(spacing: number, kinds: number): Area | null {
    const reach = spacing * Math.min(MAX_ICON_REACH, Math.max(MIN_ICON_REACH, (3 * ICON_SIZE * MIN_ICON_REACH) / iconSpacing(kinds)));
    const { altitude } = this;
    if (altitude >= reach) return null;
    const { x, z } = this.worldCamera;
    const ground = Math.min(this.radius, Math.sqrt(reach ** 2 - altitude ** 2));
    return { x, z, reachX: ground, reachZ: ground };
  }

  setMarkers(markers: Marker[]) {
    if (markers.length === 0 && this.shownIcons.length === 0) return;
    const { x, z } = this.worldCamera;
    const distance = (marker: Marker) => Math.hypot(marker.x - x, marker.z - z);
    const shown = markers.length > MAX_ICONS ? markers.sort((a, b) => distance(a) - distance(b)).slice(0, MAX_ICONS) : markers;
    const old = new Map(this.shownIcons.map(icon => [icon.marker, icon]));
    this.shownIcons = shown.map(marker => {
      const known = old.get(marker);
      old.delete(marker);
      if (known) return known;
      const sprite = new THREE.Sprite(this.iconMaterial(marker.id));
      // After the water, which would cover them otherwise.
      sprite.renderOrder = 10;
      sprite.center.set(0.5, 0);
      sprite.position.set(marker.x + 0.5, marker.y, marker.z + 0.5);
      this.icons.add(sprite);
      return { marker, sprite };
    });
    for (const [, icon] of old) {
      this.icons.remove(icon.sprite);
      if (icon === this.icon) this.setIcon(null);
    }
    this.iconsChanged = true;
    this.invalidate();
  }

  buildingArea(): BuildingArea | null {
    if (this.altitude > BUILDING_REACH) return null;
    const { x, z } = this.worldCamera;
    return { x, z, reachX: BUILDING_REACH, reachZ: BUILDING_REACH, limit: MAX_BUILDINGS, layer: this.options.layer, isMap: false };
  }

  setBuildings(buildings: Map<Marker, Building>) {
    if (buildings.size === 0 && this.buildingOf.size === 0) return;
    this.buildingOf = buildings;
    const shown = new Set(buildings.values());
    for (const [building, mesh] of this.buildingMeshes) {
      if (shown.has(building)) continue;
      this.buildings.remove(mesh);
      this.disposeMesh(mesh);
      this.buildingMeshes.delete(building);
      this.shadowsChanged = true;
    }
    for (const building of shown) {
      if (this.buildingMeshes.has(building)) continue;
      const { x, y, z, quads, middle, reach } = building;
      if (!quads) continue;
      const mesh = this.createMesh(quads, 0, 1, this.buildingMaterials.solid);
      mesh.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(...middle).multiplyScalar(PARTS), reach * PARTS);
      mesh.scale.setScalar(1 / PARTS);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      this.buildings.add(mesh);
      this.buildingMeshes.set(building, mesh);
      this.shadowsChanged = true;
    }
    this.iconsChanged = true;
    this.invalidate();
  }

  setBuildingTextures(layers: TextureLayer[]) {
    // Textures are only ever added to a list; other structures come with a new one.
    const known = layers === this.buildingLayers ? this.knownLayers : 0;
    if (layers.length > 0) this.buildingMaterials.addTextures(layers, known, PARTS);
    this.buildingLayers = layers;
    this.knownLayers = layers.length;
    this.invalidate();
  }

  private iconMaterial(id: string): THREE.SpriteMaterial {
    const canvas = structureIcon(id, 6);
    let material = this.iconMaterials.get(canvas);
    if (!material) {
      const map = new THREE.CanvasTexture(canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      // Structures below the ground are to be seen as well.
      material = new THREE.SpriteMaterial({ map, opacity: ICON_OPACITY, sizeAttenuation: false, depthTest: false, depthWrite: false, fog: false });
      this.iconMaterials.set(canvas, material);
    }
    return material;
  }

  private disposeIconMaterials() {
    for (const material of this.iconMaterials.values()) {
      material.map?.dispose();
      material.dispose();
    }
    this.iconMaterials.clear();
  }

  /** Icons look different from before. */
  private renewIcons() {
    this.disposeIconMaterials();
    for (const { marker, sprite } of this.shownIcons) sprite.material = this.iconMaterial(marker.id);
    this.invalidate();
  }

  /** Puts icons right above their buildings, or above the ground as far as it is known, at their size on screen. */
  private placeIcons() {
    this.icons.position.set(-this.originX, 0, -this.originZ);
    this.buildings.position.copy(this.icons.position);
    if (this.iconsChanged) {
      this.iconsChanged = false;
      const isInside = this.world?.config.hasCeiling;
      for (const { marker, sprite } of this.shownIcons) {
        const building = this.buildingOf.get(marker);
        const ground = isInside ? NaN : this.heightAt(marker.x, marker.z);
        const surface = Number.isNaN(ground) ? marker.y : Math.max(ground, this.fluidY);
        // Those below the ground have their icon right above it.
        if (building) sprite.position.y = (building.top === null ? surface : isInside ? building.top : Math.max(surface, building.top)) + ICON_HEIGHT;
        else sprite.position.y = surface + ICON_HEIGHT_ALONE;
      }
    }
    const size = (ICON_SIZE_3D * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.container.clientHeight);
    for (const icon of this.shownIcons) icon.sprite.scale.setScalar(icon === this.icon ? size * 1.4 : size);
  }

  private setIcon(icon: Icon | null) {
    if (icon === this.icon) return;
    this.icon = icon;
    this.events.onStructure(icon?.marker ?? null);
    this.invalidate();
  }

  /** The nearest icon under the pointer. */
  private pickIcon(): Icon | null {
    const { clientWidth, clientHeight } = this.container;
    const place = new THREE.Vector3();
    let best: Icon | null = null;
    let nearest = Infinity;
    for (const icon of this.shownIcons) {
      place.copy(icon.sprite.position).add(this.icons.position);
      const distance = place.distanceTo(this.camera.position);
      if (distance >= nearest) continue;
      place.project(this.camera);
      // Icons stand on their position.
      place.y += (icon.sprite.scale.y / 2) / Math.tan((this.camera.fov * Math.PI) / 360);
      if (Math.abs(place.z) > 1) continue;
      if (Math.abs(place.x - this.pointer.x) * clientWidth > ICON_SIZE_3D || Math.abs(place.y - this.pointer.y) * clientHeight > ICON_SIZE_3D) continue;
      best = icon;
      nearest = distance;
    }
    return best;
  }

  getStats() {
    return { tiles: this.shown.size, triangles: this.renderer.info.render.triangles };
  }

  dispose() {
    this.isDisposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.keys.dispose();
    this.forgetIcons();
    this.clearPatches();
    this.tiles.forEach(tile => this.disposeTile(tile));
    this.disposeIconMaterials();
    this.buildingMeshes.forEach(mesh => this.disposeMesh(mesh));
    this.materials.dispose();
    this.buildingMaterials.dispose();
    this.sun.dispose();
    this.renderer.dispose();
    if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock();
    this.renderer.domElement.remove();
    this.ping.remove();
  }

  private readonly invalidate = () => {
    this.needsRender = true;
  };

  // ---- tiles ------------------------------------------------------------------------------------------------------

  private createMesh({ places, sizes, colors, low, high }: QuadData, size: number, unit: number, material: THREE.Material): THREE.Mesh {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', this.corners);
    geometry.setAttribute('quadPlace', new THREE.InstancedBufferAttribute(places, 4).onUpload(forget));
    geometry.setAttribute('quadSize', new THREE.InstancedBufferAttribute(sizes, 2).onUpload(forget));
    geometry.setAttribute('quadColor', new THREE.InstancedBufferAttribute(colors, 4).onUpload(forget));
    geometry.setIndex(this.quadIndex);
    geometry.instanceCount = sizes.length / 2;
    // In units along X and Z. Trees reach over the edges.
    const middle = (size / unit) / 2;
    geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(middle, (low + high) / 2, middle), Math.hypot(middle * Math.SQRT2 + 8, (high - low) / 2 / unit),
    );
    const mesh = new THREE.Mesh(geometry, material);
    mesh.customDepthMaterial = this.materials.depth;
    mesh.scale.set(unit, 1, unit);
    return mesh;
  }

  /** Shows a part of a tile, with the data the graphics card has already. */
  private createPatches({ job, size, meshes }: Tile, part: Square): THREE.Mesh[] {
    return meshes.map(mesh => {
      const source = mesh.geometry as THREE.InstancedBufferGeometry;
      const geometry = new THREE.InstancedBufferGeometry();
      for (const name of ['position', 'quadPlace', 'quadSize', 'quadColor']) geometry.setAttribute(name, source.getAttribute(name));
      geometry.setIndex(this.quadIndex);
      geometry.instanceCount = source.instanceCount;
      // One value for all quads, in units of the tile. The last number tells that there is one.
      const unit = mesh.scale.x;
      const square = new Float32Array([(part.x - job.tx * size) / unit, (part.z - job.tz * size) / unit, part.size / unit, 2]);
      geometry.setAttribute('quadPart', new THREE.InstancedBufferAttribute(square, 4, false, 1 << 24));
      const { center, radius } = source.boundingSphere!;
      const half = part.size / unit / 2;
      geometry.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(square[0] + half, center.y, square[1] + half), Math.hypot(half * Math.SQRT2, Math.sqrt(Math.max(0, radius ** 2 - (Math.SQRT2 * center.x) ** 2))),
      );
      const patch = new THREE.Mesh(geometry, mesh.material);
      patch.scale.copy(mesh.scale);
      patch.position.copy(mesh.position);
      patch.receiveShadow = mesh.receiveShadow;
      this.scene.add(patch);
      return patch;
    });
  }

  private disposePatch(patch: THREE.Mesh) {
    this.scene.remove(patch);
    // The tile still needs these.
    for (const name of ['quadPlace', 'quadSize', 'quadColor']) patch.geometry.deleteAttribute(name);
    this.disposeMesh(patch);
  }

  /** Removes the patches made of a tile. */
  private disposePatches(tile: string) {
    for (const [key, patches] of this.patches) {
      if (!key.startsWith(`${tile}|`)) continue;
      patches.forEach(patch => this.disposePatch(patch));
      this.patches.delete(key);
    }
  }

  private clearPatches() {
    for (const patches of this.patches.values()) patches.forEach(patch => this.disposePatch(patch));
    this.patches.clear();
  }

  private disposeTile({ meshes }: Tile) {
    for (const mesh of meshes) {
      this.scene.remove(mesh);
      this.disposeMesh(mesh);
    }
  }

  private disposeMesh({ geometry }: THREE.Mesh) {
    // These are shared, so they must survive the geometry.
    geometry.setIndex(null);
    geometry.deleteAttribute('position');
    geometry.dispose();
  }

  private get center(): Point {
    return { x: this.focus.x + this.originX, z: this.focus.z + this.originZ };
  }

  /** Works out which tiles the current position needs, and requests the missing ones. */
  private updateTiles() {
    if (!this.world) return;
    // Detail depends on the distance from the camera, as on-screen size does.
    this.lastUpdate = this.worldCamera;
    this.lastYaw = this.yaw;
    const { x, z } = this.lastUpdate;
    const altitude = this.altitude;
    const { layer } = this.options;
    const detail = this.options.detail ?? Math.max(1.4, 3.5 * this.quality);
    const radius = this.chooseRadius();
    if (radius !== this.radius) {
      this.radius = radius;
      this.events.onRadius(radius);
    }
    const wanted = new Map<string, TileJob>();
    const visit = (level: number, tx: number, tz: number): TileNode | null => {
      const size = TILE_SAMPLES << level;
      const dx = Math.max(tx * size - x, 0, x - (tx + 1) * size);
      const dz = Math.max(tz * size - z, 0, z - (tz + 1) * size);
      const ground = Math.hypot(dx, dz);
      if (ground > radius) return null;
      const distance = Math.hypot(ground, altitude);
      const job: TileJob = { kind: 'mesh', level, tx, tz, layer };
      // What is behind the camera can wait.
      const ahead = ((tx + 0.5) * size - x) * -Math.sin(this.yaw) + ((tz + 0.5) * size - z) * -Math.cos(this.yaw);
      const weight = (size / (distance + size / 4)) * (ahead + size > 0 ? 1 : 0.3);
      const node: TileNode = { key: tileKey(job), job, children: [], weight, distance };
      if (level > 0 && (detail === 0 || distance < size * detail)) {
        for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const child = visit(level - 1, tx * 2 + i, tz * 2 + j);
          if (child) node.children.push(child);
        }
      } else wanted.set(node.key, job);
      return node;
    };
    const rootSize = TILE_SAMPLES << MAX_LEVEL;
    this.roots = [];
    for (let tz = Math.floor((z - radius) / rootSize); tz <= Math.floor((z + radius) / rootSize); tz += 1) {
      for (let tx = Math.floor((x - radius) / rootSize); tx <= Math.floor((x + radius) / rootSize); tx += 1) {
        const root = visit(MAX_LEVEL, tx, tz);
        if (root) this.roots.push(root);
      }
    }
    this.wanted = wanted;

    const missing: TileNode[] = [];
    const withoutCaves: TileNode[] = [];
    // Worlds full of overhangs have to show them at once.
    const { engine, fluid, hasCeiling } = this.world.config;
    const cavesLast = layer === null && (engine !== undefined || (fluid !== 'none' && !hasCeiling));
    const arrived = new Set(this.arrived.map(({ job }) => tileKey(job)));
    /** Returns whether there is something to show in all of a node. */
    const collect = (node: TileNode): boolean => {
      const isPreview = node.children.length > 0;
      const own = this.tiles.has(node.key);
      let isCovered = true;
      for (const child of node.children) isCovered = collect(child) && isCovered;
      if (!isPreview && !own) isCovered = this.coverByDetails(node.job, []).length === 0;
      if (!own && !arrived.has(node.key) && (!isPreview || (node.job.level % PREVIEW_LEVELS === 0 && !isCovered))) missing.push(node);
      if (cavesLast && node.job.level === 0 && (this.tiles.get(node.key)?.job.caves ?? false) === false && node.distance < CAVE_REACH) withoutCaves.push(node);
      return own || isCovered;
    };
    this.roots.forEach(collect);
    // What appears largest comes first, so rough previews precede the details.
    missing.sort((a, b) => b.weight - a.weight);
    withoutCaves.sort((a, b) => a.distance - b.distance);
    this.requested = new Set([...missing, ...withoutCaves].map(({ key }) => key));
    this.missing = new Set(missing.map(({ key }) => key));
    this.events.onRequest([
      ...missing.map(({ job }) => (cavesLast ? { ...job, caves: false } : job)),
      ...withoutCaves.map(({ job }) => ({ ...job, caves: true })),
    ]);
    this.tilesChanged = true;
    this.invalidate();
  }

  /** The farther out the camera, the more there is to see. */
  private chooseRadius(): number {
    const { radius, detail } = this.options;
    const limit = detail === 0 ? MAX_RADIUS_WITHOUT_LOD : Infinity;
    if (radius !== null) return Math.min(limit, radius);
    const distance = this.altitude;
    const target = Math.min(limit, MAX_RADIUS, MIN_RADIUS + distance * 12);
    // Small changes are not worth generating new tiles.
    return Math.abs(target - this.radius) < this.radius * 0.15 ? Math.min(limit, this.radius) : Math.round(target / 64) * 64;
  }

  /** Measures how long frames take while the view moves, and adapts the quality. */
  private adaptQuality(milliseconds: number) {
    // Longer gaps are not from rendering: the page was in the background.
    if (!this.renderedLastFrame || milliseconds > 250) return;
    this.frameCount += 1;
    this.frameTime += milliseconds;
    if (this.frameCount < FRAMES_PER_CHECK) return;
    const average = this.frameTime / this.frameCount;
    this.frameCount = this.frameTime = 0;
    const old = this.quality;
    if (average > SLOW_FRAME) {
      this.maxQuality = this.quality * 0.95; // do not go back up to what was too slow
      if (this.quality <= 0.5) this.setResolution(Math.max(0.6, this.resolution * 0.85));
      this.quality = Math.max(0.5, this.quality * 0.8);
    } else if (average < FAST_FRAME && !this.isLoading) {
      if (this.resolution < 1) this.setResolution(Math.min(1, this.resolution * 1.15));
      else this.quality = Math.min(this.maxQuality, this.quality * 1.1);
    }
    if (this.quality !== old && this.options.detail === null) this.updateTiles();
  }

  private setResolution(resolution: number) {
    if (resolution === this.resolution) return;
    this.resolution = resolution;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * resolution);
    this.invalidate();
  }

  /**
   * Collects the tiles that fill a node, in as much detail as there is, and returns the gaps between them. Coarser
   * tiles only fill the gaps, rather than taking the place of everything around them.
   */
  private cover(node: TileNode, pieces: Piece[]): Square[] {
    const own = this.tiles.has(node.key);
    if (own && node.children.length === 0) {
      pieces.push({ key: node.key, part: null });
      return [];
    }
    const start = pieces.length;
    const gaps = node.children.length > 0
      ? node.children.flatMap(child => this.cover(child, pieces))
      : this.coverByDetails(node.job, pieces);
    if (gaps.length === 0) return gaps;
    const isEmpty = pieces.length === start;
    if (!own) return isEmpty ? [squareOf(node.job)] : gaps;
    if (isEmpty) pieces.push({ key: node.key, part: null });
    else for (const part of gaps) pieces.push({ key: node.key, part });
    return [];
  }

  private countBelow(job: TileJob, change: 1 | -1) {
    for (let up = 1; up <= DETAIL_LEVELS; up += 1) {
      const key = tileKey({ ...job, level: job.level + up, tx: job.tx >> up, tz: job.tz >> up });
      const count = (this.below.get(key) ?? 0) + change;
      if (count > 0) this.below.set(key, count);
      else this.below.delete(key);
    }
  }

  /** The same for tiles left over from when the view needed more detail. */
  private coverByDetails({ level, tx, tz, ...rest }: TileJob, pieces: Piece[], depth = DETAIL_LEVELS): Square[] {
    if (level === 0 || depth === 0 || !this.below.has(tileKey({ ...rest, level, tx, tz }))) return [squareOf({ level, tx, tz })];
    const start = pieces.length;
    const gaps: Square[] = [];
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const job = { ...rest, level: level - 1, tx: tx * 2 + i, tz: tz * 2 + j };
      const key = tileKey(job);
      if (this.tiles.has(key)) pieces.push({ key, part: null });
      else gaps.push(...this.coverByDetails(job, pieces, depth - 1));
    }
    return pieces.length === start ? [squareOf({ level, tx, tz })] : gaps;
  }

  /** Shows the wanted tiles that are ready, and others in place of those that are not. */
  private updateVisibility() {
    const pieces: Piece[] = [];
    this.roots.forEach(root => this.cover(root, pieces));
    this.shown.clear();
    this.shownAt = Array.from({ length: MAX_LEVEL + 1 }, () => new Map());
    /** Tiles of which only parts are shown. */
    const partial = new Set<string>();
    const unused = new Set(this.patches.keys());
    for (const { key, part } of pieces) {
      const tile = this.tiles.get(key)!;
      // Finer tiles are asked for heights first, so it does not matter that only a part of this one is there.
      this.shownAt[tile.job.level].set(placeKey(tile.job.tx, tile.job.tz), tile);
      if (!part) {
        this.shown.add(key);
        continue;
      }
      partial.add(key);
      const name = `${key}|${part.x} ${part.z} ${part.size}`;
      if (!unused.delete(name)) this.patches.set(name, this.createPatches(tile, part));
    }
    for (const name of unused) {
      this.patches.get(name)!.forEach(patch => this.disposePatch(patch));
      this.patches.delete(name);
    }

    let spare = this.tiles.size - this.wanted.size - SPARE_TILES;
    for (const [key, tile] of this.tiles) {
      const isShown = this.shown.has(key);
      for (const mesh of tile.meshes) {
        if (mesh.visible !== isShown && tile.job.level <= 2) this.shadowsChanged = true;
        mesh.visible = isShown;
      }
      if (!isShown && !partial.has(key) && !this.wanted.has(key) && spare > 0) {
        spare -= 1;
        this.disposeTile(tile);
        this.tiles.delete(key);
        this.countBelow(tile.job, -1);
      }
    }
  }

  /** Height of the water or lava, or -Infinity. */
  private get fluidY(): number {
    return Math.min(this.theme?.fluid?.y ?? -Infinity, (this.options.layer ?? Infinity) + 1);
  }

  /** Surface height at a world position, or NaN where nothing is shown. */
  private heightAt(x: number, z: number): number {
    return this.columnAt(x, z)?.y ?? NaN;
  }

  private tileAt(x: number, z: number): { tile: Tile; at: number } | null {
    for (const [level, tiles] of this.shownAt.entries()) {
      if (tiles.size === 0) continue;
      const size = TILE_SAMPLES << level;
      const tx = Math.floor(x / size);
      const tz = Math.floor(z / size);
      const tile = tiles.get(placeKey(tx, tz));
      if (!tile) continue;
      const i = Math.floor((x - tx * size) / (1 << level));
      const j = Math.floor((z - tz * size) / (1 << level));
      return { tile, at: j * TILE_SAMPLES + i };
    }
    return null;
  }

  private columnAt(x: number, z: number): { y: number; biome: number } | null {
    const found = this.tileAt(x, z);
    if (!found) return null;
    const { tile: { heights, biomes }, at } = found;
    return heights[at] === VOID ? null : { y: heights[at], biome: biomes[at] };
  }

  /** Whether there is a block at a place in the scene. */
  private isSolid(x: number, y: number, z: number): boolean {
    const found = this.tileAt(x + this.originX, z + this.originZ);
    if (!found) return false;
    const { tile: { heights, starts, runs }, at } = found;
    if (!starts || !runs) return heights[at] !== VOID && y < heights[at] && y >= (this.world?.config.minY ?? 0);
    for (let i = starts[at]; i < starts[at + 1]; i += 2) {
      if (y < runs[i] && y >= runs[i + 1]) return true;
    }
    return false;
  }

  /** Whether the camera would be inside of blocks. */
  private isBlocked({ x, y, z }: THREE.Vector3): boolean {
    for (const dx of [-BODY, BODY]) {
      for (const dy of [-BODY, BODY]) {
        for (const dz of [-BODY, BODY]) if (this.isSolid(x + dx, y + dy, z + dz)) return true;
      }
    }
    return false;
  }

  private get worldCamera(): THREE.Vector3 {
    const { x, y, z } = this.camera.position;
    return new THREE.Vector3(x + this.originX, y, z + this.originZ);
  }

  /** Height of the camera above the ground. */
  private get altitude(): number {
    const { x, y, z } = this.worldCamera;
    const ground = this.heightAt(x, z);
    return Math.max(0, y - (Number.isNaN(ground) ? 64 : ground));
  }

  /** Distance to the ground along a ray, or null if there is none in reach. */
  private distanceToGround({ origin, direction }: THREE.Ray): number | null {
    for (let t = 1; t < LOOK_DISTANCE; t += 0.5 + t * 0.01) {
      const column = this.columnAt(origin.x + direction.x * t + this.originX, origin.z + direction.z * t + this.originZ);
      if (column && origin.y + direction.y * t <= column.y) return t;
    }
    return null;
  }

  // ---- camera -----------------------------------------------------------------------------------------------------

  /** Moves the scene's origin near the camera. */
  private rebase() {
    const { position } = this.camera;
    if (Math.max(Math.abs(position.x), Math.abs(position.z)) < ORIGIN_GRID) return;
    const shiftX = Math.round(position.x / ORIGIN_GRID) * ORIGIN_GRID;
    const shiftZ = Math.round(position.z / ORIGIN_GRID) * ORIGIN_GRID;
    this.originX += shiftX;
    this.originZ += shiftZ;
    for (const object of [this.focus, position]) {
      object.x -= shiftX;
      object.z -= shiftZ;
    }
    for (const mesh of [...[...this.tiles.values()].flatMap(tile => tile.meshes), ...[...this.patches.values()].flat()]) {
      mesh.position.x -= shiftX;
      mesh.position.z -= shiftZ;
    }
    this.lastShadow.x = Infinity;
  }

  /** Makes the camera look where `yaw` and `pitch` say. */
  private turn() {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
    this.invalidate();
  }

  /** Finds out what the camera looks at. */
  private updateFocus() {
    const { position } = this.camera;
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    const isInside = this.altitude <= 0;
    const distance = isInside ? null : this.distanceToGround(new THREE.Ray(position, direction));
    // Looking at the sky, or at what is not there yet.
    this.focusDistance = Math.max(4, distance ?? (isInside ? 20 : Math.max(60, this.altitude * 1.5)));
    this.focus.copy(position).addScaledVector(direction, this.focusDistance);
  }

  /** How many blocks to move for a small step, such as a scroll notch: more from high above. */
  private get reach(): number {
    return this.altitude <= 0 ? 30 : Math.max(20, Math.min(this.focusDistance, this.altitude * 3));
  }

  private moveByKeys(seconds: number) {
    const direction = this.keys.direction;
    if (!direction) {
      this.heldFor = 0;
      return;
    }
    this.isSettling = this.isRising = false;
    this.heldFor += seconds;
    const step = new THREE.Vector3(
      -Math.sin(this.yaw) * direction.forward + Math.cos(this.yaw) * direction.right,
      direction.up,
      -Math.cos(this.yaw) * direction.forward - Math.sin(this.yaw) * direction.right,
    ).normalize();
    // Like in Minecraft, only faster from high above and the longer it goes on.
    const speed = this.options.speed ?? Math.max(24, this.altitude * 0.9) * (1 + Math.min(2, Math.max(0, this.heldFor - 0.8)));
    this.moveBy(step.multiplyScalar(speed * (this.keys.isSprinting ? SPRINT : 1) * seconds));
  }

  private moveBy(step: THREE.Vector3) {
    const { position } = this.camera;
    if (!this.options.isSolid || this.isBlocked(position)) position.add(step);
    else this.slide(step);
    // Not endlessly into the sky or the depths.
    const { minY, height } = this.world?.config ?? { minY: 0, height: 384 };
    position.y = Math.max(minY - 300, Math.min(minY + height + MAX_ALTITUDE, position.y));
    this.invalidate();
  }

  /** Moves as far as there is room, along walls if need be. */
  private slide(step: THREE.Vector3) {
    const { position } = this.camera;
    // From high above, small steps would take forever and make no difference.
    const stride = this.altitude < 64 ? 0.4 : Math.max(0.4, this.altitude * 0.1);
    const count = Math.max(1, Math.min(500, Math.ceil(step.length() / stride)));
    for (let n = 0; n < count; n += 1) {
      let isStuck = true;
      for (const axis of ['x', 'z', 'y'] as const) {
        if (step[axis] === 0) continue;
        const before = position[axis];
        position[axis] += step[axis] / count;
        if (this.isBlocked(position)) {
          position[axis] = before;
          this.flight[axis] = 0;
        } else isStuck = false;
      }
      if (isStuck) return;
    }
  }

  /** Dragging with the left button looks around; with any other it pulls the ground along. */
  private readonly handlePointerDown = (event: PointerEvent) => {
    const canvas = this.renderer.domElement;
    canvas.setPointerCapture(event.pointerId);
    takeFocus();
    canvas.style.cursor = 'grabbing';
    // Without a pointer there is no edge of the screen to run into.
    if (event.button === 0 && event.pointerType === 'mouse') {
      const locking = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
      locking?.catch(() => {});
    }
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, button: event.button });
    this.isSettling = this.isRising = false;
    this.flight.set(0, 0, 0);
    const distance = this.distanceToGround(this.rayAt(event)) ?? Infinity;
    const far = Math.min(distance, Math.max(40, this.altitude * 4));
    this.dragScale = (2 * Math.tan((this.camera.fov * Math.PI) / 360) * far) / Math.max(1, this.container.clientHeight);
  };

  private readonly handlePointerUp = (event: PointerEvent) => {
    const last = this.pointers.get(event.pointerId);
    this.pointers.delete(event.pointerId);
    if (last?.button === 0 && event.pointerType === 'mouse') {
      if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock();
      this.showPing(event);
    }
    if (this.pointers.size === 0) this.renderer.domElement.style.cursor = 'grab';
  };

  /** Shows where the mouse is, after looking around hid it. */
  private showPing(event: PointerEvent) {
    const rect = this.container.getBoundingClientRect();
    this.ping.style.left = `${event.clientX - rect.left}px`;
    this.ping.style.top = `${event.clientY - rect.top}px`;
    this.ping.animate([{ transform: 'scale(2.2)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.3 }, { transform: 'scale(0.15)', opacity: 0.9 }], { duration: 650, easing: 'ease-out' });
  }

  private drag(event: PointerEvent) {
    const last = this.pointers.get(event.pointerId);
    if (!last) return;
    const isLocked = document.pointerLockElement === this.renderer.domElement;
    const dx = isLocked ? event.movementX : event.clientX - last.x;
    const dy = isLocked ? event.movementY : event.clientY - last.y;
    const before = { x: last.x, y: last.y };
    last.x = event.clientX;
    last.y = event.clientY;
    const other = [...this.pointers.values()].find(pointer => pointer !== last);
    if (other && event.pointerType === 'touch') {
      // Two fingers pull the ground along, and fly by pinching.
      const change = Math.hypot(last.x - other.x, last.y - other.y) - Math.hypot(before.x - other.x, before.y - other.y);
      this.moveBy(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(change * this.dragScale));
      this.pull(dx / 2, dy / 2);
    } else if (last.button === 0) {
      this.yaw -= dx * TURN_SPEED;
      this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch - dy * TURN_SPEED));
      this.turn();
    } else this.pull(dx, dy);
  }

  private pull(dx: number, dy: number) {
    // Seen at a flat angle, the ground is foreshortened.
    const ahead = dy * this.dragScale / Math.max(0.35, Math.sin(Math.abs(this.pitch)));
    const aside = -dx * this.dragScale;
    this.moveBy(new THREE.Vector3(
      -Math.sin(this.yaw) * ahead + Math.cos(this.yaw) * aside,
      0,
      -Math.cos(this.yaw) * ahead - Math.sin(this.yaw) * aside,
    ));
  }

  private rayAt(event: MouseEvent): THREE.Ray {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((event.clientY - rect.top) / rect.height) * 2,
    ), this.camera);
    return this.raycaster.ray;
  }

  /** Scrolling flies towards the pointer, or away from it. */
  private readonly handleWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.isSettling = this.isRising = false;
    const ray = this.rayAt(event);
    const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
    const notches = Math.max(-5, Math.min(5, pixels / 100));
    const reach = this.altitude <= 0 ? 30 : (this.distanceToGround(ray) ?? this.reach);
    // Away from the ground the distance to it grows with every notch, so there is no need for an upper limit.
    this.flight.addScaledVector(ray.direction, -notches * Math.max(3, reach * 0.18));
    this.invalidate();
  };

  private fly(seconds: number) {
    if (this.flight.lengthSq() < 0.01) return;
    const step = this.flight.clone().multiplyScalar(1 - Math.exp(-12 * seconds));
    this.flight.sub(step);
    this.moveBy(step);
  }

  /** Lifts the camera to a fair height above the ground it was sent to, once that is known. */
  private settle(seconds: number) {
    const { position } = this.camera;
    if (this.isRising && !this.isSettling) {
      const missing = this.heightAt(position.x + this.originX, position.z + this.originZ) + 40 - position.y;
      if (!(missing > 0.5)) return;
      position.y += missing * (1 - Math.exp(-5 * seconds));
      this.invalidate();
    }
    if (!this.isSettling) return;
    const heights = [this.focus, position]
      .map(({ x, z }) => this.heightAt(x + this.originX, z + this.originZ))
      .filter(height => !Number.isNaN(height));
    if (heights.length === 0) return;
    const wanted = Math.max(Math.max(heights[0], this.fluidY) + OVERVIEW.y, Math.max(...heights) + 40);
    const offset = wanted - position.y;
    if (Math.abs(offset) < 0.5) return;
    position.y += offset * (1 - Math.exp(-5 * seconds));
    this.invalidate();
  }

  private placeLight() {
    const target = this.focus;
    if (this.lastShadow.distanceTo(target) > 24) {
      this.lastShadow.copy(target);
      // Whole texels, so that shadow edges do not crawl.
      const texel = (SHADOW_REACH * 2) / SHADOW_MAP_SIZE * 16;
      const snap = (value: number) => Math.round(value / texel) * texel;
      this.sun.target.position.set(snap(target.x), target.y, snap(target.z));
      this.sun.position.set(-0.55, 0.75, -0.4).normalize().multiplyScalar(900).add(this.sun.target.position);
      this.shadowsChanged = true;
    }
  }

  private render() {
    if (!this.isSettling) this.updateFocus();
    const distance = this.focusDistance;
    const { radius } = this;
    // Close to a slope, a distant near plane would cut a hole into it.
    const { x, y, z } = this.camera.position;
    const clearance = y - this.heightAt(x + this.originX, z + this.originZ);
    const scale = Math.min(distance, Number.isNaN(clearance) ? Infinity : Math.max(0, clearance));
    this.camera.near = Math.max(0.2, Math.min(distance * 0.02, scale * 0.1));
    this.camera.far = this.altitude + radius * 1.5 + 500;
    if (this.scene.fog instanceof THREE.Fog) {
      // The world fades out where it ends.
      const reach = Math.hypot(radius, this.altitude);
      this.scene.fog.near = reach * 0.72;
      this.scene.fog.far = reach;
    }
    const now = performance.now();
    if (this.shadowsChanged && now - this.lastShadows > SHADOW_INTERVAL) {
      this.shadowsChanged = false;
      this.lastShadows = now;
      // From high above there is nothing to see of them.
      this.renderer.shadowMap.needsUpdate = this.altitude < 1500;
    }
    this.camera.updateProjectionMatrix();
    this.placeLight();
    this.placeIcons();
    this.events.onZoom(this.container.clientHeight / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * distance));
    this.renderer.render(this.scene, this.camera);
  }

  private resize() {
    const { clientWidth, clientHeight } = this.container;
    if (clientWidth === 0 || clientHeight === 0) return;
    this.renderer.setSize(clientWidth, clientHeight);
    this.camera.aspect = clientWidth / clientHeight;
    // Resizing clears the canvas, so do not wait for the next frame.
    this.render();
  }

  private readonly handlePointerMove = (event: PointerEvent) => {
    this.drag(event);
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((event.clientY - rect.top) / rect.height) * 2,
    );
    this.pointerMoved = true;
  };

  private readonly handlePointerLeave = () => {
    this.pointerMoved = false;
    this.setIcon(null);
    this.events.onHover(null);
  };

  private readonly tick = (time: number) => {
    this.frame = requestAnimationFrame(this.tick);
    const elapsed = time - this.lastTime;
    const seconds = Math.min(0.1, elapsed / 1000);
    this.lastTime = time;

    this.addArrived(elapsed);
    this.moveByKeys(seconds);
    this.fly(seconds);
    this.settle(seconds);
    this.adaptQuality(elapsed);
    const moved = this.lastUpdate?.distanceTo(this.worldCamera) ?? Infinity;
    if (moved > Math.max(16, this.altitude * 0.06) || this.chooseRadius() !== this.radius) {
      this.rebase();
      this.updateTiles();
    } else if (this.isLoading && Math.abs(this.yaw - this.lastYaw) > 0.6) this.updateTiles();
    if (this.tilesChanged && time - this.lastShown > SHOW_INTERVAL) {
      this.lastShown = time;
      this.invalidate();
      this.tilesChanged = false;
      this.updateVisibility();
      this.iconsChanged = true;
    }
    if (this.shadowsChanged && performance.now() - this.lastShadows > SHADOW_INTERVAL) this.needsRender = true;
    this.renderedLastFrame = this.needsRender;
    if (this.needsRender) {
      this.needsRender = false;
      this.render();
      this.events.onMove(this.center);
    }
    if (this.pointerMoved) {
      this.pointerMoved = false;
      this.setIcon(this.pickIcon());
      this.events.onHover(this.pick());
    }
  };

  /** Walks the pointer ray through the terrain, much cheaper than testing every triangle. */
  private pick() {
    if (!this.world) return null;
    const { config, biomes } = this.world;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const { ray } = this.raycaster;
    const point = new THREE.Vector3();
    const top = config.minY + config.height;
    let t = 0;
    if (ray.origin.y > top) {
      if (ray.direction.y >= 0) return null;
      t = (top - ray.origin.y) / ray.direction.y;
    }
    for (const end = t + this.radius * 2; t < end; t += 0.5 + t * 0.001) {
      ray.at(t, point);
      if (point.y < config.minY) return null;
      const x = point.x + this.originX;
      const z = point.z + this.originZ;
      const column = this.columnAt(x, z);
      if (!column) continue;
      // Thin islands can be passed underneath, so only a hit near the surface counts.
      if (point.y <= column.y && point.y > column.y - 16) {
        return { x: Math.floor(x), y: column.y, z: Math.floor(z), biome: biomes[column.biome] };
      }
    }
    return null;
  }
}
