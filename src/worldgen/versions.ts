const UNSCRAMBLED = {
  overworld: 'net/minecraft/world/level/biome/OverworldBiomeBuilder',
  nether: 'net/minecraft/world/level/biome/MultiNoiseBiomeSourceParameterList$Preset$1',
  biomes: 'net/minecraft/world/level/biome/Biomes',
};

/**
 * Minecraft versions whose vanilla data the viewer works with, newest first: with Mojang's file, and the classes in it
 * that lay out biomes, whose names are scrambled up to 1.21.11. Worlds are saved with the data version.
 */
export const VERSIONS = [
  {
    id: '26.4.1',
    packFormat: 129,
    dataVersion: 5141,
    jar: { url: 'https://piston-data.mojang.com/v1/objects/c51ee711a01fe08367403248f57ab6be85b372ac/client.jar', size: 42_629_497 },
    classes: UNSCRAMBLED,
  },
  {
    id: '26.3',
    packFormat: 121,
    dataVersion: 5023,
    jar: { url: 'https://piston-data.mojang.com/v1/objects/e877b6a07acd633fb3bb475002175cec036e7b87/client.jar', size: 41_483_720 },
    classes: UNSCRAMBLED,
  },
  {
    id: '26.2',
    packFormat: 107,
    dataVersion: 4903,
    jar: { url: 'https://piston-data.mojang.com/v1/objects/2dc72797acbc1b63fc16a11c4ac393605f453754/client.jar', size: 39_193_383 },
    classes: UNSCRAMBLED,
  },
  {
    id: '1.21.1',
    packFormat: 48,
    dataVersion: 3955,
    jar: { url: 'https://piston-data.mojang.com/v1/objects/30c73b1c5da787909b2f73340419fdf13b9def88/client.jar', size: 26_836_906 },
    classes: { overworld: 'dem', nether: 'dek$a$1', biomes: 'ded' },
  },
] as const;

export type VersionId = (typeof VERSIONS)[number]['id'];

/** Whether the upper end of a biome's climate is no longer part of it. */
export function excludesClimateMax(id: VersionId): boolean {
  return compareVersions(id, '26.4.1') >= 0;
}

/** What the user picked: a version, or whichever suits the datapacks. */
export type VersionChoice = VersionId | 'auto';

export const DEFAULT_VERSION: VersionId = '1.21.1';

/** The supported version closest to a data pack format. */
export function closestVersion(packFormat: number): VersionId {
  return VERSIONS.reduce((best, version) =>
    (Math.abs(version.packFormat - packFormat) < Math.abs(best.packFormat - packFormat) ? version : best)).id;
}

/** The supported version closest to any version, preferring older ones. */
export function nearestVersion(id: string): VersionId {
  const rank = (text: string) => text.split('.').reduce((sum, part, i) => sum + Number(part) * [1e6, 1e3, 1][i], 0);
  return (VERSIONS.find(version => rank(version.id) <= rank(id)) ?? VERSIONS[VERSIONS.length - 1]).id;
}

/** The supported version closest to the number that worlds are saved with, preferring older ones. */
export function versionOfData(dataVersion: number): VersionId {
  return (VERSIONS.find(version => version.dataVersion <= dataVersion) ?? VERSIONS[VERSIONS.length - 1]).id;
}

function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map(text => text.replace(/[-+].*$/, '').split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** Whether a version fits what a mod asks for, such as "~1.21.1", ">=1.21 <1.21.2" or "[1.21,1.22)". Null if that cannot be told. */
export function accepts(requirement: string, version: string): boolean | null {
  const text = requirement.trim();
  if (/^[[(]/.test(text)) {
    const ranges = [...text.matchAll(/([[(])\s*([\d.]*)[^,\])]*(?:(,)\s*([\d.]*)[^\])]*)?([\])])/g)];
    if (ranges.length === 0) return null;
    return ranges.some(([, open, from, comma, to, close]) => {
      if (!comma) return compareVersions(version, from) === 0;
      const low = from ? compareVersions(version, from) : 1;
      const high = to ? compareVersions(version, to) : -1;
      return (low > 0 || (low === 0 && open === '[')) && (high < 0 || (high === 0 && close === ']'));
    });
  }
  let isUnclear = false;
  const fits = text.split('||').some(all => all.trim().split(/\s+/).every(part => {
    if (part === '*') return true;
    const [, operator, number] = /^(>=|<=|>|<|=|~|\^)?v?(\d+(?:\.(?:\d+|[xX*]))*)(?:[-+].*)?$/.exec(part) ?? [];
    if (number === undefined) {
      isUnclear = true;
      return false;
    }
    const digits = number.replace(/\.[xX*].*$/, '');
    const isWithin = (count: number) => version.split('.').slice(0, count).join('.') === digits.split('.').slice(0, count).join('.');
    if (digits !== number) return isWithin(digits.split('.').length);
    const order = compareVersions(version, digits);
    switch (operator) {
      case '>=': return order >= 0;
      case '<=': return order <= 0;
      case '>': return order > 0;
      case '<': return order < 0;
      case '~': return order >= 0 && isWithin(Math.min(2, digits.split('.').length));
      case '^': return order >= 0 && isWithin(1);
      default: return order === 0;
    }
  }));
  return fits || (isUnclear ? null : false);
}

export function packFormatOf(id: VersionId): number {
  return VERSIONS.find(version => version.id === id)!.packFormat;
}
