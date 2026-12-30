import { useCallback, useEffect, useMemo, useState } from 'react';
import { Sidebar, SPEEDS, type Settings } from './components/Sidebar.tsx';
import { TerrainView, type ViewMode } from './components/TerrainView.tsx';
import { Assets } from './assets/assets.ts';
import { loadScenery, type Scenery } from './assets/world.ts';
import { mergeRegistries, type PackFile } from './worldgen/datapack.ts';
import { IS_WEBSITE } from './target.ts';
import { setMinecraftIcons } from './structures/icons.ts';
import { loadMinecraftIcons } from './structures/minecraftIcons.ts';
import type { BuildingInput } from './buildings/BuildingStore.ts';
import type { StructureInput } from './structures/StructureStore.ts';
import type { StructureInfo } from './structures/types.ts';
import { useEngine, type EngineRequest } from './useEngine.ts';
import { useSavedWorld } from './useSavedWorld.ts';
import { listDimensions, resolveDimension } from './worldgen/dimension.ts';
import { parseSeed } from './worldgen/seed.ts';
import { loadStructures, structureFiles, type Reader, type StructureData } from './worldgen/structureData.ts';
import type { DimensionConfig, Registries, World } from './worldgen/types.ts';
import { loadVanilla } from './worldgen/vanilla.ts';
import { DEFAULT_VERSION, type VersionChoice, type VersionId } from './worldgen/versions.ts';

const DEFAULT_DIMENSION = 'minecraft:overworld';

/** The flying speed the user chose last time, or null for automatic. */
const readSpeed = () => SPEEDS.find(speed => String(speed) === localStorage.getItem('speed')) ?? null;

/** The structures the user switched off last time. */
function readHidden(): { all: boolean; groups: Set<string> } {
  try {
    const groups = JSON.parse(localStorage.getItem('hiddenStructures') ?? '[]') as unknown;
    return { all: localStorage.getItem('showStructures') === 'no', groups: new Set(Array.isArray(groups) ? groups.map(String) : []) };
  } catch {
    return { all: false, groups: new Set() };
  }
}

export function App() {
  const [settings, setSettings] = useState<Settings>({
    seedText: '12345',
    dimension: DEFAULT_DIMENSION,
    x: 0,
    z: 0,
    jumps: 0,
    radius: null,
    detail: null,
    isSolid: true,
    speed: readSpeed(),
    showStats: localStorage.getItem('showStats') !== 'no',
    layer: null,
    textureSize: 8,
    style: 'blocks',
  });
  const [mode, setMode] = useState<ViewMode>('2d');
  const [packFiles, setPackFiles] = useState<PackFile[]>([]);
  const [versionChoice, setVersionChoice] = useState<VersionChoice>('auto');
  // By default, packs get the data of the version they were made for.
  const autoVersion = packFiles.map(pack => pack.madeFor).filter(made => made !== null).pop() ?? DEFAULT_VERSION;
  const hasMods = packFiles.some(pack => pack.isMod);
  /** Null to decide by the mods. */
  const [runsMods, setRunsMods] = useState<boolean | null>(null);
  const saved = useSavedWorld();
  const savedWorld = saved.world;
  const isRunningMods = !IS_WEBSITE && !savedWorld && hasMods && (runsMods ?? packFiles.some(pack => pack.needsCode));
  const [worldType, setWorldType] = useState<string | null>(null);
  const savedSeed = savedWorld?.seed;
  const seed = useMemo(() => (savedSeed ? BigInt(savedSeed) : parseSeed(settings.seedText)), [savedSeed, settings.seedText]);
  const request = useMemo<EngineRequest | null>(
    () => (isRunningMods
      ? { packs: packFiles, seed: seed.toString(), version: versionChoice === 'auto' ? null : versionChoice, worldType }
      : null),
    [isRunningMods, packFiles, seed, versionChoice, worldType],
  );
  const engine = useEngine(request);
  /** Where terrain comes from if it is not generated here. */
  const readyDimensions = savedWorld?.dimensions ?? engine.dimensions;
  const isReadyMade = isRunningMods || savedWorld !== null;
  const version = savedWorld?.looksLike ?? engine.version ?? (versionChoice === 'auto' ? autoVersion : versionChoice);
  const packs = useMemo(() => packFiles.map(pack => pack.forVersion(version)), [packFiles, version]);
  const [loaded, setLoaded] = useState<{ version: VersionId; registries: Registries } | null>(null);
  const vanilla = loaded?.version === version ? loaded.registries : null;
  const [loadStatus, setLoadStatus] = useState<string | null>('Loading vanilla worldgen data…');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [terrainError, setTerrainError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    loadVanilla(version, (done, total) => {
      if (!cancelled) setLoadStatus(`Loading vanilla worldgen data… ${done} / ${total}`);
    }).then(
      registries => {
        if (cancelled) return;
        setLoaded({ version, registries });
        setLoadStatus(null);
      },
      (error: Error) => {
        if (cancelled) return;
        setLoadError(error.message);
        setLoadStatus(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [version, attempt]);

  const registries = useMemo(() => vanilla && mergeRegistries(vanilla, packs), [vanilla, packs]);
  const dimensions = useMemo(
    () => readyDimensions?.map(({ id }) => id) ?? (registries ? listDimensions(registries) : []),
    [registries, readyDimensions],
  );
  // The selected dimension disappears when the datapack that added it is removed.
  const dimension = !registries || (isRunningMods && !engine.dimensions) || dimensions.includes(settings.dimension) ? settings.dimension
    : dimensions.includes(DEFAULT_DIMENSION) ? DEFAULT_DIMENSION : dimensions[0] ?? DEFAULT_DIMENSION;

  const { config, configError } = useMemo<{ config: DimensionConfig | null; configError: string | null }>(() => {
    if (!registries) return { config: null, configError: null };
    if (isReadyMade) return { config: readyDimensions?.find(({ id }) => id === dimension) ?? null, configError: null };
    try {
      return { config: resolveDimension(registries, dimension, vanilla!, version), configError: null };
    } catch (error) {
      return { config: null, configError: (error as Error).message };
    }
  }, [registries, dimension, vanilla, version, isReadyMade, readyDimensions]);

  const [scenery, setScenery] = useState<Scenery | null>(null);
  const [sceneryError, setSceneryError] = useState<string | null>(null);
  useEffect(() => {
    if (!config || !registries) return undefined;
    let cancelled = false;
    setSceneryError(null);
    loadScenery(config, registries, packs, version).then(
      result => {
        if (!cancelled) setScenery(result);
      },
      (error: Error) => {
        if (!cancelled) setSceneryError(error.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [config, registries, packs, version]);

  const [hidden] = useState(readHidden);
  const [showsStructures, setShowsStructures] = useState(!hidden.all);
  const [hiddenStructures, setHiddenStructures] = useState<ReadonlySet<string>>(hidden.groups);
  const [structureData, setStructureData] = useState<{ packs: typeof packs; version: VersionId; data: StructureData; files: Map<string, Reader[]> } | null>(null);
  const [structureError, setStructureError] = useState<string | null>(null);
  const [structureAttempt, setStructureAttempt] = useState(0);
  const [structureInfo, setStructureInfo] = useState<StructureInfo | null>(null);
  useEffect(() => localStorage.setItem('showStructures', showsStructures ? 'yes' : 'no'), [showsStructures]);
  useEffect(() => localStorage.setItem('hiddenStructures', JSON.stringify([...hiddenStructures])), [hiddenStructures]);
  // The terrain comes first; so nothing is read before there is some, or if structures are off.
  const needsStructures = showsStructures && !isReadyMade && vanilla !== null;
  const hasStructures = structureData?.packs === packs && structureData.version === version;
  useEffect(() => {
    if (!needsStructures || hasStructures) return undefined;
    let cancelled = false;
    setStructureError(null);
    structureFiles(version, packs).then(async files => ({ files, data: await loadStructures(version, packs, files) })).then(
      found => {
        if (!cancelled) setStructureData({ packs, version, ...found });
      },
      (error: Error) => {
        if (!cancelled) setStructureError(error.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [needsStructures, hasStructures, version, packs, structureAttempt]);
  useEffect(() => {
    if (!needsStructures) return undefined;
    let cancelled = false;
    loadMinecraftIcons(new Assets(packs, version)).then(
      icons => {
        if (!cancelled) setMinecraftIcons(icons);
      },
      (error: Error) => console.warn(`Structures keep their simple icons: ${error.message}`),
    );
    return () => {
      cancelled = true;
    };
  }, [needsStructures, packs, version]);
  const structures = useMemo<StructureInput | null>(
    () => (needsStructures && hasStructures && config ? { config, data: structureData.data } : null),
    [needsStructures, hasStructures, structureData, config],
  );

  const { style, textureSize, layer } = settings;
  // Textures of the previous dimension must not be used while those of the next one load.
  const isCurrent = scenery !== null && scenery.config === config;
  const world = useMemo<World | null>(
    () => (isCurrent ? { config: scenery.config, biomes: scenery.biomes, blocks: scenery.blocks, style } : null),
    [isCurrent, scenery, style],
  );
  const buildings = useMemo<BuildingInput | null>(() => {
    if (!structures || !isCurrent) return null;
    const assets = new Assets(packs, version);
    const files = structureData!.files;
    return {
      colors: Object.fromEntries(scenery.biomes.map(({ id, grass, foliage, water }) => [id, { grass, foliage, water }])),
      read: async path => {
        if (!path.startsWith('assets/')) return await files.get(path)?.at(-1)?.() ?? null;
        const blob = await assets.blob(path);
        return blob && new Uint8Array(await blob.arrayBuffer());
      },
    };
  }, [structures, isCurrent, scenery, structureData, packs, version]);
  const [autoRadius, setAutoRadius] = useState(0);

  const { x, z, radius, detail, isSolid, speed, jumps } = settings;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- "Go" jumps back even when X and Z are unchanged
  const jump = useMemo(() => ({ x, z }), [x, z, jumps]);
  const options = useMemo(() => ({ radius: radius && radius * 16, detail, isSolid, speed, layer }), [radius, detail, isSolid, speed, layer]);

  const changeSettings = useCallback(
    (patch: Partial<Settings>) => setSettings(current => ({
      ...current,
      ...patch,
      // Other dimensions have other heights.
      ...(patch.dimension !== undefined && { layer: null }),
    })),
    [],
  );

  const { open: openSaved } = saved;
  const openWorld = useCallback(async (path: string) => {
    const world = await openSaved(path);
    if (world) setSettings(current => ({ ...current, dimension: DEFAULT_DIMENSION, layer: null, x: world.x, z: world.z, jumps: current.jumps + 1 }));
  }, [openSaved]);

  const { showStats } = settings;
  useEffect(() => localStorage.setItem('showStats', showStats ? 'yes' : 'no'), [showStats]);
  useEffect(() => localStorage.setItem('speed', String(speed ?? 'auto')), [speed]);
  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      if (event.code !== 'F3') return;
      event.preventDefault();
      setSettings(current => ({ ...current, showStats: !current.showStats }));
    };
    window.addEventListener('keydown', toggle);
    return () => window.removeEventListener('keydown', toggle);
  }, []);

  return (
    <div className="flex h-dvh flex-col md:flex-row">
      <Sidebar
        mode={mode}
        settings={{ ...settings, dimension }}
        onChange={changeSettings}
        dimensions={dimensions}
        config={config}
        sceneryWarnings={isCurrent ? scenery.warnings : []}
        autoRadius={autoRadius}
        packs={packs}
        onPacksChange={setPackFiles}
        hasMods={hasMods}
        isRunningMods={isRunningMods}
        onRunMods={setRunsMods}
        engine={engine}
        saved={saved}
        onOpenWorld={openWorld}
        onWorldType={setWorldType}
        versionChoice={versionChoice}
        autoVersion={autoVersion}
        onVersionChange={setVersionChoice}
        showsStructures={showsStructures}
        onShowStructures={setShowsStructures}
        structureInfo={structureInfo}
        structureError={structureError}
        onRetryStructures={() => setStructureAttempt(n => n + 1)}
        hiddenStructures={hiddenStructures}
        onHideStructures={setHiddenStructures}
        status={loadStatus ?? engine.progress}
        error={loadError ?? engine.error ?? configError ?? sceneryError ?? terrainError}
        onRetry={loadError ? () => setAttempt(n => n + 1) : null}
      />
      <TerrainView
        mode={mode}
        onModeChange={setMode}
        world={world}
        textures={isCurrent ? scenery.layers : null}
        textureSize={textureSize}
        onRadius={setAutoRadius}
        seed={seed}
        jump={jump}
        options={options}
        showStats={settings.showStats}
        structures={structures}
        buildings={buildings}
        hiddenStructures={hiddenStructures}
        onStructures={setStructureInfo}
        onError={setTerrainError}
      />
    </div>
  );
}
