/** Minecraft versions whose vanilla data the viewer works with, newest first. */
export const VERSIONS = [
  { id: '26.2', packFormat: 107 },
  { id: '1.21.1', packFormat: 48 },
] as const;

export type VersionId = (typeof VERSIONS)[number]['id'];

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

export function packFormatOf(id: VersionId): number {
  return VERSIONS.find(version => version.id === id)!.packFormat;
}
