import { useCallback, useEffect, useRef, useState } from 'react';
import type { TextureLayer } from '../assets/blocks.ts';
import { MapView } from '../views/MapView.ts';
import { View3D } from '../views/View3D.ts';
import { guardKeys, takeFocus, toggleFullScreen, type HoverPoint, type Point, type TerrainViewer, type ViewOptions } from '../views/types.ts';
import { IS_PHONE, IS_WEBSITE } from '../target.ts';
import type { BuildingInput } from '../buildings/BuildingStore.ts';
import { StructureStore, type StructureInput } from '../structures/StructureStore.ts';
import type { Marker, StructureInfo } from '../structures/types.ts';
import { StatsPanel } from './StatsPanel.tsx';
import { TilePool } from '../worldgen/TilePool.ts';
import type { World } from '../worldgen/types.ts';

export type ViewMode = '3d' | '2d';

interface Props {
  mode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
  world: World | null;
  textures: TextureLayer[] | null;
  /** Pixels per block. */
  textureSize: number;
  seed: bigint;
  /** Changes whenever the view should jump somewhere. */
  jump: Point;
  options: ViewOptions;
  showStats: boolean;
  /** What is needed to find structures, or null to show none. */
  structures: StructureInput | null;
  /** What is needed to build them, or null while that is unknown. */
  buildings: BuildingInput | null;
  /** Keys of the structure groups not to show. */
  hiddenStructures: ReadonlySet<string>;
  onStructures: (info: StructureInfo | null) => void;
  onRadius: (blocks: number) => void;
  onError: (message: string | null) => void;
}

export function TerrainView(props: Props) {
  const { mode, onModeChange, world, textures, textureSize, seed, jump, options, showStats, structures, buildings, hiddenStructures, onStructures, onRadius, onError } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const poolRef = useRef<TilePool | null>(null);
  const storeRef = useRef<StructureStore | null>(null);
  const viewerRef = useRef<TerrainViewer | null>(null);
  /** Where the view currently is; survives switching between 2D and 3D. */
  const centerRef = useRef<Point>(jump);
  const optionsRef = useRef(options);
  const [hover, setHover] = useState<HoverPoint | null>(null);
  const [structure, setStructure] = useState<Marker | null>(null);
  const [center, setCenter] = useState<Point>(jump);
  const [pending, setPending] = useState(0);
  /** Counts failures of the graphics card. */
  const [losses, setLosses] = useState(0);
  const [zoom, setZoom] = useState<string | null>(null);

  const getStats = useCallback(() => viewerRef.current?.getStats() ?? null, []);

  useEffect(() => guardKeys(IS_WEBSITE, mode === '3d'), [mode]);

  useEffect(() => {
    const pool = new TilePool({
      onTile: result => viewerRef.current?.addTile(result),
      onPending: setPending,
      onError,
    });
    poolRef.current = pool;
    return () => {
      poolRef.current = null;
      pool.dispose();
    };
  }, [onError]);

  useEffect(() => {
    const store = new StructureStore(onStructures);
    storeRef.current = store;
    return () => {
      storeRef.current = null;
      store.dispose();
    };
  }, [onStructures]);

  useEffect(() => {
    const events = {
      onHover: setHover,
      onStructure: setStructure,
      onMove: ({ x, z }: Point) => {
        storeRef.current?.changed();
        const point = { x: Math.floor(x), z: Math.floor(z) };
        centerRef.current = point;
        setCenter(old => (old.x === point.x && old.z === point.z ? old : point));
      },
      onRequest: (jobs: Parameters<TilePool['request']>[0]) => poolRef.current?.request(jobs),
      onRadius,
      onLost: () => setLosses(n => n + 1),
      onZoom: (scale: number) => {
        const percent = scale * 100;
        setZoom(percent >= 10 ? String(Math.round(percent)) : percent.toFixed(1));
      },
    };
    const viewer = mode === '3d'
      ? new View3D(containerRef.current!, centerRef.current, optionsRef.current, events)
      : new MapView(containerRef.current!, centerRef.current, optionsRef.current, events);
    viewerRef.current = viewer;
    storeRef.current?.setViewer(viewer);
    return () => {
      storeRef.current?.setViewer(null);
      setStructure(null);
      viewerRef.current = null;
      viewer.dispose();
      setHover(null);
    };
  }, [mode, losses, onRadius]);

  useEffect(() => {
    if (textures) viewerRef.current?.setTextures(textures, textureSize);
  }, [mode, losses, textures, textureSize]);

  useEffect(() => {
    onError(null);
    if (world) poolRef.current?.configure(world, seed);
    else poolRef.current?.request([]);
    viewerRef.current?.setWorld(world);
  }, [mode, losses, world, seed, onError]);

  useEffect(() => {
    if (optionsRef.current === options) return;
    optionsRef.current = options;
    viewerRef.current?.setOptions(options);
  }, [options]);

  useEffect(() => storeRef.current?.configure(structures, buildings, seed), [structures, buildings, seed, onStructures]);
  useEffect(() => storeRef.current?.setHidden(hiddenStructures), [hiddenStructures, onStructures]);

  const lastJump = useRef(jump);
  useEffect(() => {
    if (lastJump.current === jump) return;
    lastJump.current = jump;
    viewerRef.current?.moveTo(jump);
  }, [jump]);

  return (
    <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-slate-900">
      <div ref={containerRef} className="absolute inset-0 touch-none" />

      {showStats && <StatsPanel getStats={getStats} />}

      {!IS_PHONE && <div role="group" aria-label="View" className="absolute top-3 right-3 flex overflow-hidden rounded bg-slate-950/80 text-lg font-semibold">
        {(['2d', '3d'] as const).map(value => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => onModeChange(value)}
            className={`px-6 py-3 uppercase ${
              mode === value ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            {value}
          </button>
        ))}
      </div>}
      {IS_WEBSITE && mode === '3d' && (
        <button
          type="button"
          title="Ctrl+W then no longer closes the tab, in Chrome and Edge"
          onClick={() => {
            toggleFullScreen();
            // Otherwise, space would press the button again.
            takeFocus();
          }}
          className="absolute top-18 right-3 rounded bg-slate-950/80 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800"
        >
          Full screen (F11)
        </button>
      )}

      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-col items-start gap-1.5 font-mono text-xs tabular-nums text-slate-200">
        {pending > 0 && (
          <span className="rounded bg-slate-950/80 px-2.5 py-1.5">Generating: {pending} tiles left</span>
        )}
        {structure && (
          <span className="rounded border border-white/60 bg-slate-950/90 px-2.5 py-1.5 font-sans text-sm font-medium text-white">
            {structure.name}
            <span className="ml-2 font-mono text-xs font-normal text-slate-300">
              {!structure.id.startsWith('minecraft:') && <>{structure.id} · </>}X {structure.x} · Z {structure.z}
            </span>
          </span>
        )}
        {hover && (
          <span className="rounded bg-slate-950/80 px-2.5 py-1.5 font-sans text-sm font-medium text-white">
            {hover.biome.name}
            {!hover.biome.id.startsWith('minecraft:') && (
              <span className="ml-2 font-mono text-xs font-normal text-slate-400">{hover.biome.id}</span>
            )}
          </span>
        )}
        <span className="rounded bg-slate-950/80 px-2.5 py-1.5">
          {hover
            ? <>X {hover.x} · Y {hover.y} · Z {hover.z}</>
            : <>Center X {center.x} · Z {center.z}</>}
          {zoom && <> · Zoom {zoom}%</>}
        </span>
      </div>
    </div>
  );
}
