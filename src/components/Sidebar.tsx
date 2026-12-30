import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { IS_PHONE, IS_WEBSITE } from '../target.ts';
import { About } from './About.tsx';
import icon from '../icon.png';
import type { EngineState } from '../useEngine.ts';
import type { SavedWorldState } from '../useSavedWorld.ts';
import type { Datapack, PackFile } from '../worldgen/datapack.ts';
import { themeFor } from '../worldgen/palette.ts';
import { parseSeed, randomSeed } from '../worldgen/seed.ts';
import type { DimensionConfig, World } from '../worldgen/types.ts';
import { VERSIONS, type VersionChoice, type VersionId } from '../worldgen/versions.ts';
import { CachePanel } from './CachePanel.tsx';
import { DatapackPanel } from './DatapackPanel.tsx';
import { ModPanel } from './ModPanel.tsx';
import { StructurePanel } from './StructurePanel.tsx';
import { WorldPanel } from './WorldPanel.tsx';
import type { StructureInfo } from '../structures/types.ts';
import type { ViewMode } from './TerrainView.tsx';

export interface Settings {
  seedText: string;
  dimension: string;
  x: number;
  z: number;
  /** Counts presses of "Go". */
  jumps: number;
  /** In chunks, or null for automatic. */
  radius: number | null;
  /** Level of detail, see ViewOptions. */
  detail: number | null;
  isSolid: boolean;
  /** Flying speed in blocks per second, or null for automatic. */
  speed: number | null;
  showStats: boolean;
  /** Highest Y to show, or null for the surface. */
  layer: number | null;
  /** Pixels per block. */
  textureSize: number;
  style: World['style'];
}

interface Props {
  mode: ViewMode;
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  dimensions: string[];
  config: DimensionConfig | null;
  sceneryWarnings: string[];
  /** Render distance in use, in blocks. */
  autoRadius: number;
  packs: Datapack[];
  hasMods: boolean;
  isRunningMods: boolean;
  onRunMods: (isOn: boolean) => void;
  engine: EngineState;
  saved: SavedWorldState;
  onOpenWorld: (path: string) => void;
  onWorldType: (worldType: string) => void;
  versionChoice: VersionChoice;
  /** The version "Automatic" stands for. */
  autoVersion: VersionId;
  onVersionChange: (choice: VersionChoice) => void;
  onPacksChange: (update: (packs: PackFile[]) => PackFile[]) => void;
  showsStructures: boolean;
  onShowStructures: (isOn: boolean) => void;
  structureInfo: StructureInfo | null;
  structureError: string | null;
  onRetryStructures: () => void;
  hiddenStructures: ReadonlySet<string>;
  onHideStructures: (hidden: ReadonlySet<string>) => void;
  status: string | null;
  error: string | null;
  onRetry: (() => void) | null;
}

/** Flying speeds to choose from, in blocks per second. Small ones need finer steps. */
export const SPEEDS = [5, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000];
const DEFAULT_SPEED = 50;
const formatSpeed = (index: number) => `${SPEEDS[index]} blocks/s`;

/** Edge of the Minecraft world. */
const WORLD_LIMIT = 29_999_984;

const logo = <><img src={icon} alt="" width={24} height={24} />SeedVista</>;

const fieldClass =
  'w-full min-w-0 rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-sm text-slate-100 placeholder:text-slate-500';
const buttonClass =
  'rounded bg-slate-700 px-3 py-1.5 text-sm font-medium text-slate-100 hover:bg-slate-600';

export function Sidebar(props: Props) {
  const { mode, settings, onChange, dimensions, config, sceneryWarnings, autoRadius, packs, hasMods, isRunningMods, onRunMods, engine, onWorldType, onPacksChange, versionChoice, autoVersion, onVersionChange, status, error, onRetry } = props;
  const [seedText, setSeedText] = useState(settings.seedText);
  const [x, setX] = useState(String(settings.x));
  const [z, setZ] = useState(String(settings.z));
  useEffect(() => {
    setX(String(settings.x));
    setZ(String(settings.z));
  }, [settings.x, settings.z, settings.jumps]);
  const isSaved = props.saved.world !== null;
  /** Whether the terrain is what Minecraft made, rather than generated here. */
  const isReadyMade = isRunningMods || isSaved;
  const changeRadius = useCallback((radius: number) => onChange({ radius }), [onChange]);
  const changeSpeed = useCallback((index: number) => onChange({ speed: SPEEDS[index] }), [onChange]);
  const changeLayer = useCallback((layer: number) => onChange({ layer }), [onChange]);
  const differences = [
    ...(config?.warnings ?? []),
    ...(isReadyMade ? [] : packs.filter(pack => pack.needsCode).map(pack => `${pack.name} changes the world with program code, which is missing here.`)),
  ];

  const noted = packs.filter(pack => pack.warnings.length > 0 || (!isReadyMade && pack.codeWarnings.length > 0));

  const submitSeed = (event: FormEvent) => {
    event.preventDefault();
    onChange({ seedText });
  };

  const submitPosition = (event: FormEvent) => {
    event.preventDefault();
    const toBlock = (text: string) =>
      Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, Math.floor(Number(text) || 0)));
    const [blockX, blockZ] = [toBlock(x), toBlock(z)];
    setX(String(blockX));
    setZ(String(blockZ));
    onChange({ x: blockX, z: blockZ, jumps: settings.jumps + 1 });
  };

  const numericSeed = parseSeed(seedText).toString();

  return (
    <aside className="flex max-h-[45dvh] w-full shrink-0 flex-col overflow-y-auto border-slate-800 bg-slate-900 text-slate-200 max-md:order-last max-md:border-t md:max-h-none md:w-80 md:border-r">
      <header className="border-b border-slate-800 px-4 py-3">
        <h1 className="text-base font-semibold text-white">
          {IS_WEBSITE ? <a className="flex items-center gap-2" href="../" title="About SeedVista">{logo}</a> : <span className="flex items-center gap-2">{logo}</span>}
        </h1>
      </header>

      {(status || error || differences.length > 0 || sceneryWarnings.length > 0 || noted.length > 0) && (
        <div className="space-y-1.5 border-b border-slate-800 px-4 py-3 text-xs">
          {status && <p role="status" className="text-slate-300">{status}</p>}
          {error && <p role="alert" className="break-words text-rose-300">{error}</p>}
          {onRetry && <button type="button" className={buttonClass} onClick={onRetry}>Try again</button>}
          {differences.length > 0 && (
            <div role="alert" className="space-y-1.5 rounded border border-rose-400 px-2 py-1.5 break-words text-rose-200">
              <p className="font-semibold">This terrain differs from Minecraft</p>
              {differences.map(difference => <p key={difference}>{difference}</p>)}
              {!IS_WEBSITE && hasMods && !isRunningMods && <p>Turn on “Run mods in Minecraft” to see it like in the game.</p>}
            </div>
          )}
          {noted.length > 0 && <p className="break-words text-amber-300">Please read the notes on {noted.map(pack => pack.name).join(', ')} under “Packs and mods”.</p>}
          {sceneryWarnings.map(warning => <p key={warning} className="break-words text-amber-300">{warning}</p>)}
        </div>
      )}

      {!IS_WEBSITE && (
        <Section title="Saved world">
          <WorldPanel saved={props.saved} onOpen={props.onOpenWorld} />
        </Section>
      )}

      {!isSaved && <Section title="Minecraft version">
        <select
          aria-label="Minecraft version"
          className={fieldClass}
          value={versionChoice}
          onChange={event => onVersionChange(event.target.value as VersionChoice)}
        >
          <option value="auto">Automatic ({autoVersion})</option>
          {VERSIONS.map(({ id }) => <option key={id} value={id}>{id}</option>)}
        </select>
      </Section>}

      {!isSaved && <Section title="Seed">
        <form onSubmit={submitSeed} className="space-y-2">
          <input
            aria-label="Seed"
            className={`${fieldClass} font-mono`}
            value={seedText}
            onChange={event => setSeedText(event.target.value)}
            placeholder="Number or text"
            spellCheck={false}
          />
          {numericSeed !== seedText.trim() && (
            <p className="text-xs break-all text-slate-400">Seed used: <span className="font-mono">{numericSeed}</span></p>
          )}
          <div className="flex gap-2">
            <button type="submit" className="flex-1 rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500">
              Generate
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                const seed = randomSeed();
                setSeedText(seed);
                onChange({ seedText: seed });
              }}
            >
              Random
            </button>
          </div>
        </form>
      </Section>}

      <Section title="Dimension">
        <select
          aria-label="Dimension"
          className={fieldClass}
          value={settings.dimension}
          onChange={event => onChange({ dimension: event.target.value })}
        >
          {(dimensions.length > 0 ? dimensions : [settings.dimension]).map(id => <option key={id}>{id}</option>)}
        </select>
      </Section>

      <Section title="Location">
        <form onSubmit={submitPosition} className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-xs text-slate-400">
            X
            <input type="number" className={`${fieldClass} mt-1 font-mono`} value={x} onChange={event => setX(event.target.value)} />
          </label>
          <label className="min-w-0 flex-1 text-xs text-slate-400">
            Z
            <input type="number" className={`${fieldClass} mt-1 font-mono`} value={z} onChange={event => setZ(event.target.value)} />
          </label>
          <button type="submit" className={buttonClass}>Go</button>
        </form>
        <p className="mt-3 text-xs text-slate-400">
          {mode === '3d'
            ? 'Drag with the left button to look around, with the right one to move. Or fly like a spectator: WASD, space up, shift down, Ctrl or W twice to sprint. Scroll to fly to the pointer.'
            : IS_PHONE ? 'Drag to move, pinch to zoom. The 3D view needs a computer.' : 'Drag or WASD to move, scroll to zoom.'}
        </p>
        {mode === '3d' && IS_WEBSITE && (
          <p className="mt-2 text-xs text-slate-400">
            Better sprint by pressing W twice: browsers close the tab with Ctrl+W, except in full screen (F11).
          </p>
        )}
      </Section>

      {!isSaved && <Section title="Structures">
        <Checkbox label="Show structures" checked={props.showsStructures && !isReadyMade} isDisabled={isReadyMade} onChange={props.onShowStructures} />
        {isReadyMade
          ? <p className="mt-2 text-xs text-amber-300">Structures are not shown while Minecraft runs the mods.</p>
          : props.showsStructures && (
            <StructurePanel
              mode={mode}
              info={props.structureInfo}
              error={props.structureError}
              onRetry={props.onRetryStructures}
              hidden={props.hiddenStructures}
              onHide={props.onHideStructures}
              missingCode={packs.filter(pack => pack.needsCode).map(pack => pack.name)}
            />
          )}
      </Section>}

      {config && (
        <Section title="Height">
          <Checkbox
            label="Cut the world open at a layer"
            checked={settings.layer !== null}
            onChange={checked => onChange({ layer: checked ? Math.min(config.seaLevel, config.minY + config.height - 1) : null })}
          />
          {settings.layer !== null && (
            <>
              <Slider
                label="Highest layer (Y)"
                min={config.minY}
                max={config.minY + config.height - 1}
                value={settings.layer}
                onCommit={changeLayer}
              />
              <p className="mt-2 text-xs text-slate-400">Shows caves and rock below this height.</p>
            </>
          )}
        </Section>
      )}

      <Section title="Display">
        <label className="block text-xs text-slate-400">
          Block textures
          <select
            className={`${fieldClass} mt-1`}
            value={settings.style === 'elevation' ? 'elevation' : settings.textureSize}
            onChange={event => {
              const { value } = event.target;
              onChange(value === 'elevation' ? { style: 'elevation' } : { style: 'blocks', textureSize: Number(value) });
            }}
          >
            <option value={4}>Minecraft, 4x</option>
            <option value={8}>Minecraft, 8x</option>
            <option value={16}>Minecraft, 16x (original)</option>
            <option value="elevation">Colors by elevation</option>
          </select>
        </label>
        <div className="mt-3">
          <Checkbox label={IS_WEBSITE ? 'Show FPS (F3)' : 'Show FPS and load (F3)'} checked={settings.showStats} onChange={showStats => onChange({ showStats })} />
        </div>
        {mode === '3d' && (
          <>
            <label className="mt-3 mb-3 block text-xs text-slate-400">
              Level of detail (LOD)
              <select
                className={`${fieldClass} mt-1`}
                value={settings.detail ?? 'auto'}
                onChange={event => onChange({ detail: event.target.value === 'auto' ? null : Number(event.target.value) })}
              >
                <option value="auto">Automatic</option>
                <option value={0.75}>Low (fastest)</option>
                <option value={2}>Medium</option>
                <option value={3.5}>High</option>
                <option value={6}>Very high (slow)</option>
                <option value={0}>Off: single blocks only, up to 48 chunks</option>
              </select>
            </label>
            <div className="mb-2">
              <Checkbox label="Blocks are solid (no flying through)" checked={settings.isSolid} onChange={isSolid => onChange({ isSolid })} />
            </div>
            <Checkbox
              label={settings.radius === null && autoRadius > 0
                ? `Automatic render distance (${Math.round(autoRadius / 16)} chunks)`
                : 'Automatic render distance'}
              checked={settings.radius === null}
              onChange={checked => onChange({ radius: checked ? null : Math.max(8, Math.min(4096, Math.round(autoRadius / 32) * 2)) })}
            />
            {settings.radius !== null && (
              <Slider label="Render distance" unit=" chunks" min={8} max={4096} step={8} value={settings.radius} onCommit={changeRadius} />
            )}
            <div className="mt-2">
              <Checkbox
                label="Automatic flying speed"
                checked={settings.speed === null}
                onChange={checked => onChange({ speed: checked ? null : DEFAULT_SPEED })}
              />
            </div>
            {settings.speed === null
              ? <p className="mt-1 text-xs text-slate-400">Faster from high above, and the longer you fly.</p>
              : <Slider label="Flying speed" format={formatSpeed} min={0} max={SPEEDS.length - 1} value={SPEEDS.indexOf(settings.speed)} onCommit={changeSpeed} />}
          </>
        )}
      </Section>

      <Section title="Packs and mods">
        <DatapackPanel packs={packs} version={versionChoice === 'auto' ? null : versionChoice} isRunning={isReadyMade} onChange={onPacksChange} />
        {hasMods && !IS_WEBSITE && !isSaved && <ModPanel isOn={isRunningMods} onToggle={onRunMods} engine={engine} onWorldType={onWorldType} />}
      </Section>

      <Section title="Temporary files">
        <CachePanel canDelete={!hasMods} />
      </Section>

      {!isReadyMade && (
        <Section title="Accuracy">
          <details className="text-xs text-slate-400">
            <summary className="cursor-pointer text-slate-300">What is never quite like in Minecraft</summary>
            <ul className="mt-2 list-disc space-y-1 pl-4">
              <li>Water and lava below ground (aquifers) are missing, which also changes some shores and sea floors.</li>
              <li>Ore veins are not shown, and structures only as icons at their place. Very few of them can be wrong or missing.</li>
              <li>Trees stand in other places.</li>
              <li>Far terrain is rougher than near terrain.</li>
            </ul>
          </details>
        </Section>
      )}

      {config && settings.style === 'elevation' && <Legend config={config} />}

      <Section title="About">
        <About />
      </Section>
    </aside>
  );
}

interface SliderProps {
  label: string;
  unit?: string;
  /** How to write a value, if not as a number with a unit. */
  format?: (value: number) => string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onCommit: (value: number) => void;
}

/** A slider that moves freely and reports its value once it rests. */
function Slider({ label, unit = '', format, min, max, step = 1, value, onCommit }: SliderProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return undefined;
    const timer = setTimeout(() => onCommit(draft), 150);
    return () => clearTimeout(timer);
  }, [draft, value, onCommit]);
  return (
    <label className="mt-2 block text-xs text-slate-400">
      <span className="flex justify-between">
        {label}
        <span className="tabular-nums text-slate-200">{format?.(draft) ?? `${draft}${unit}`}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft}
        aria-valuetext={format?.(draft)}
        onChange={event => setDraft(Number(event.target.value))}
        className="mt-2 w-full accent-emerald-500"
      />
    </label>
  );
}

function Checkbox({ label, checked, isDisabled, onChange }: { label: string; checked: boolean; isDisabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-200">
      <input type="checkbox" checked={checked} disabled={isDisabled} onChange={event => onChange(event.target.checked)} className="accent-emerald-500" />
      {label}
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-slate-800 px-4 py-4">
      <h2 className="mb-2 text-sm font-medium text-slate-100">{title}</h2>
      {children}
    </section>
  );
}

function Legend({ config }: { config: DimensionConfig }) {
  const { stops, fluid } = themeFor(config);
  const low = stops[0].y;
  const high = stops[stops.length - 1].y;
  const percent = (y: number) => ((y - low) / (high - low)) * 100;
  const gradient = stops.map(stop => `${stop.color} ${percent(stop.y)}%`).join(', ');
  return (
    <Section title="Elevation">
      <div className="h-3 rounded" style={{ background: `linear-gradient(to right, ${gradient})` }} />
      <div className="relative mt-1 h-4 text-xs tabular-nums text-slate-400">
        <span className="absolute left-0">Y {low}</span>
        {fluid && percent(fluid.y) > 15 && percent(fluid.y) < 85 && (
          <span className="absolute -translate-x-1/2" style={{ left: `${percent(fluid.y)}%` }}>sea {fluid.y}</span>
        )}
        <span className="absolute right-0">Y {high}</span>
      </div>
    </Section>
  );
}
