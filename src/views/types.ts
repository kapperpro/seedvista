import type { TextureLayer } from '../assets/blocks.ts';
import type { Building } from '../buildings/types.ts';
import type { Marker } from '../structures/types.ts';
import type { Biome, TileJob, TileResult, World } from '../worldgen/types.ts';

export interface Point {
  x: number;
  z: number;
}

export interface HoverPoint extends Point {
  y: number;
  biome: Biome;
}

/** Part of the world around a point, in blocks. */
export interface Area extends Point {
  reachX: number;
  reachZ: number;
}

/** Where a view shows buildings. */
export interface BuildingArea extends Area {
  /** Whether buildings are seen from above, on the map. */
  isMap: boolean;
  /** How many there may be at once. */
  limit: number;
  /** Highest Y to show, or null for everything. */
  layer: number | null;
}

export interface ViewOptions {
  /** 3D render distance in blocks, or null to choose it automatically. */
  radius: number | null;
  /** How far single blocks are shown in 3D, as a factor. 0 shows nothing else, null chooses automatically. */
  detail: number | null;
  /** Whether blocks stop the camera. */
  isSolid: boolean;
  /** How fast keys move the camera in 3D, in blocks per second, or null to go by its height and by how long it flies. */
  speed: number | null;
  /** Highest Y to show, or null for the whole world. */
  layer: number | null;
}

export interface ViewEvents {
  onHover(point: HoverPoint | null): void;
  /** The pointer is on this structure. */
  onStructure(marker: Marker | null): void;
  /** The center of the view moved, in blocks. */
  onMove(center: Point): void;
  /** The tiles the view is missing, most important first. Replaces earlier requests. */
  onRequest(jobs: TileJob[]): void;
  /** Screen pixels per block, in the middle of the view. */
  onZoom(scale: number): void;
  /** The graphics card failed, so a new view is needed. */
  onLost(): void;
  /** The 3D render distance in use, in blocks. */
  onRadius(radius: number): void;
}

export interface ViewStats {
  tiles: number;
  triangles?: number;
}

/** A way of looking at the world: 3D or map. */
export interface TerrainViewer {
  /** Shows another world, dropping all tiles. */
  setWorld(world: World | null): void;
  /** Uses these block textures, scaled to `size` pixels. */
  setTextures(layers: TextureLayer[], size: number): void;
  setOptions(options: ViewOptions): void;
  moveTo(center: Point): void;
  addTile(result: TileResult): void;
  /**
   * Where to show structures that are `spacing` blocks apart, or null if they would be too close together on screen.
   * With more `kinds` of them, there is less room for each.
   */
  structureArea(spacing: number, kinds: number): Area | null;
  setMarkers(markers: Marker[]): void;
  /** Where to show the buildings of structures, or null if they would be too small. */
  buildingArea(): BuildingArea | null;
  setBuildings(buildings: Map<Marker, Building>): void;
  /** Uses these textures for buildings. More are added at the end as time goes on. */
  setBuildingTextures(layers: TextureLayer[]): void;
  getStats(): ViewStats;
  dispose(): void;
}

/** Size of structure icons in screen pixels. */
export const ICON_SIZE = 22;

/** Screen pixels there have to be between structures of one kind. */
export const iconSpacing = (kinds: number) => Math.min(60, Math.max(ICON_SIZE, 14 * Math.sqrt(kinds)));

/** Gives the keys back to the view, from whichever field was used last. */
export function takeFocus() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

/** Whether something is being typed in here. */
const isTyping = ({ target }: Event) => target instanceof Element && target.closest('input:not([type=checkbox]):not([type=range]), select, textarea') !== null;

/** Fills the screen with the page, or stops that. Only then may a page have Ctrl+W, in Chrome and Edge. */
export function toggleFullScreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else document.documentElement.requestFullscreen().then(() => (navigator as { keyboard?: { lock?(keys: string[]): Promise<void> } }).keyboard?.lock?.(['KeyW', 'KeyT', 'KeyN'])).catch(() => {});
}

/** How long after flying or pressing Ctrl the page still asks before it closes, in milliseconds. */
const RECENT = 5000;

/**
 * Keeps the keys for flying from doing something else in the browser, such as Ctrl+D or Ctrl+S. Browsers do not let a
 * page have Ctrl+W, T and N: there it asks before closing, and gets them in full screen, where browsers allow it.
 * It only asks in 3D, where W and Ctrl are used for flying.
 */
export function guardKeys(isWebsite: boolean, isFlying: boolean): () => void {
  let lastFlown = -Infinity;
  /** The page is not told about W with Ctrl, only about Ctrl before. */
  let isCtrlHeld = false;
  const down = (event: KeyboardEvent) => {
    if (isTyping(event)) return;
    const { code, ctrlKey, metaKey, altKey, shiftKey } = event;
    if (/^Control/.test(code)) isCtrlHeld = true;
    if (/^(Key[WASDEQ]|Space|(Shift|Control)(Left|Right))$/.test(code)) lastFlown = performance.now();
    if (isWebsite && code === 'F11') {
      event.preventDefault();
      toggleFullScreen();
      return;
    }
    const isCombined = ctrlKey || metaKey || altKey;
    // Copying, the size of the page, and the tools for developers stay.
    const isWanted = (code === 'KeyC' && !altKey) || (ctrlKey && shiftKey && /^Key[IJ]$/.test(code)) || (metaKey && altKey) || (altKey && code === 'F4');
    if (isCombined ? /^(Key[A-Z]|Space|Alt(Left|Right)|Arrow\w+|F\d+)$/.test(code) && !isWanted : /^(F1|F7|F10|Slash|Quote|Alt(Left|Right))$/.test(code)) event.preventDefault();
  };
  const up = (event: KeyboardEvent) => {
    // Lets go of Alt, which would open the menu.
    if (event.code === 'AltLeft') event.preventDefault();
    if (/^Control/.test(event.code)) {
      isCtrlHeld = false;
      lastFlown = performance.now();
    }
  };
  const blur = () => { isCtrlHeld = false; };
  const leave = (event: BeforeUnloadEvent) => {
    if (isCtrlHeld || performance.now() - lastFlown < RECENT) event.preventDefault();
    // The page is not told about keys let go while the browser asks.
    isCtrlHeld = false;
  };
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  if (isWebsite && isFlying) window.addEventListener('beforeunload', leave);
  return () => {
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
    window.removeEventListener('beforeunload', leave);
  };
}

/** For `mousedown`: keeps the middle button free for dragging. */
export function preventAutoscroll(event: MouseEvent) {
  if (event.button === 1) event.preventDefault();
}

/** Pressing W twice within this many milliseconds starts to sprint. */
const DOUBLE_PRESS = 350;

/** Tracks held movement keys (WASD, arrows, space, shift and Ctrl), ignoring those typed into form fields. */
export class MovementKeys {
  private readonly held = new Set<string>();
  private readonly onPress: () => void;
  private sprints = false;
  private lastForward = -Infinity;

  constructor(onPress: () => void) {
    this.onPress = onPress;
    window.addEventListener('keydown', this.down);
    window.addEventListener('keyup', this.up);
    window.addEventListener('blur', this.clear);
    // While the browser asks whether to close the page, it is not told about keys let go, and would fly on forever.
    window.addEventListener('beforeunload', this.clear);
  }

  /** As in Minecraft, Ctrl or pressing W twice starts to sprint, until all other keys are let go. */
  get isSprinting(): boolean {
    return this.sprints;
  }

  /** Right, forward and up, each from -1 to 1, or null when no key is held. */
  get direction(): { right: number; forward: number; up: number } | null {
    const axis = (plus: string[], minus: string[]) =>
      Number(plus.some(k => this.held.has(k))) - Number(minus.some(k => this.held.has(k)));
    const right = axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']);
    const forward = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);
    const up = axis(['Space', 'KeyE'], ['ShiftLeft', 'ShiftRight', 'KeyQ']);
    if (right === 0 && forward === 0 && up === 0) return null;
    return { right, forward, up };
  }

  dispose() {
    window.removeEventListener('keydown', this.down);
    window.removeEventListener('keyup', this.up);
    window.removeEventListener('blur', this.clear);
    window.removeEventListener('beforeunload', this.clear);
  }

  private readonly down = (event: KeyboardEvent) => {
    if (event.metaKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('input:not([type=checkbox]), select, textarea')) return;
    if (event.code === 'Space' && event.target instanceof Element && event.target.closest('button, input')) return;
    if (/^Control/.test(event.code) || event.ctrlKey) this.sprints = true;
    if (event.code === 'KeyW' && !event.repeat) {
      if (event.timeStamp - this.lastForward < DOUBLE_PRESS) this.sprints = true;
      this.lastForward = event.timeStamp;
    }
    if (!/^(Key[WASDEQ]|Space|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(event.code)) return;
    if (event.code.startsWith('Arrow') || event.code === 'Space') event.preventDefault();
    this.held.add(event.code);
    this.onPress();
  };

  private readonly up = (event: KeyboardEvent) => {
    this.held.delete(event.code);
    if (this.held.size === 0 && !event.ctrlKey) this.sprints = false;
  };

  private readonly clear = () => {
    this.sprints = false;
    this.held.clear();
  };
}
