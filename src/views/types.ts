import type { TextureLayer } from '../assets/blocks.ts';
import type { Biome, TileJob, TileResult, World } from '../worldgen/types.ts';

export interface Point {
  x: number;
  z: number;
}

export interface HoverPoint extends Point {
  y: number;
  biome: Biome;
}

export interface ViewOptions {
  /** 3D render distance in blocks, or null to choose it automatically. */
  radius: number | null;
  /** How far single blocks are shown in 3D, as a factor. 0 shows nothing else, null chooses automatically. */
  detail: number | null;
  /** Whether blocks stop the camera. */
  isSolid: boolean;
  /** Highest Y to show, or null for the whole world. */
  layer: number | null;
}

export interface ViewEvents {
  onHover(point: HoverPoint | null): void;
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
  getStats(): ViewStats;
  dispose(): void;
}

/** Gives the keys back to the view, from whichever field was used last. */
export function takeFocus() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

/** For `mousedown`: keeps the middle button free for dragging. */
export function preventAutoscroll(event: MouseEvent) {
  if (event.button === 1) event.preventDefault();
}

/** Tracks held movement keys (WASD, arrows, space and shift), ignoring those typed into form fields. */
export class MovementKeys {
  private readonly held = new Set<string>();
  private readonly onPress: () => void;

  constructor(onPress: () => void) {
    this.onPress = onPress;
    window.addEventListener('keydown', this.down);
    window.addEventListener('keyup', this.up);
    window.addEventListener('blur', this.clear);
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
  }

  private readonly down = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('input, select, textarea')) return;
    if (event.code === 'Space' && event.target instanceof Element && event.target.closest('button')) return;
    if (!/^(Key[WASDEQ]|Space|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(event.code)) return;
    if (event.code.startsWith('Arrow') || event.code === 'Space') event.preventDefault();
    this.held.add(event.code);
    this.onPress();
  };

  private readonly up = (event: KeyboardEvent) => {
    this.held.delete(event.code);
  };

  private readonly clear = () => {
    this.held.clear();
  };
}
