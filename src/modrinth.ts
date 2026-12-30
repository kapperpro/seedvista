/** Searches Modrinth for datapacks and mods, and gets their files. Only asked once the user opens the search. */
import { IS_WEBSITE } from './target.ts';
import { VERSIONS, type VersionId } from './worldgen/versions.ts';

const API = 'https://api.modrinth.com/v2';
const FILES = 'https://cdn.modrinth.com/';
export const PAGE_SIZE = 20;

export const SORTS = { relevance: 'Relevance', downloads: 'Downloads', follows: 'Followers', newest: 'Newest', updated: 'Recently updated' } as const;
export type Sort = keyof typeof SORTS;

export const CATEGORIES = { worldgen: 'World generation', adventure: 'Adventure', decoration: 'Decoration', optimization: 'Optimization', '': 'All categories' } as const;
export type Category = keyof typeof CATEGORIES;

export interface Search {
  text: string;
  category: Category;
  /** Null for any. */
  version: VersionId | null;
  sort: Sort;
  includesMods: boolean;
}

export interface Project {
  id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  icon: string | null;
  downloads: number;
  isDatapack: boolean;
}

interface Hit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  icon_url: string | null;
  downloads: number;
  categories?: string[];
}

interface Release {
  name: string;
  version_number: string;
  version_type: string;
  game_versions: string[];
  loaders: string[];
  files: { url: string; filename: string; primary: boolean; size: number; hashes: { sha512: string } }[];
  dependencies: { project_id: string | null; dependency_type: string }[];
}

async function ask(path: string, query: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${API}/${path}?${new URLSearchParams(query)}`, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('Modrinth could not be reached. Check your internet connection.');
  }
  if (response.status === 429) throw new Error('Modrinth got too many requests. Wait a minute and try again.');
  if (!response.ok) throw new Error(`Modrinth answered with an error (HTTP ${response.status})`);
  return response.json();
}

export async function searchModrinth(search: Search, offset: number, signal: AbortSignal): Promise<{ projects: Project[]; total: number }> {
  const facets = [['project_type:datapack', ...(search.includesMods ? ['project_type:mod'] : [])]];
  if (search.category) facets.push([`categories:${search.category}`]);
  if (search.version) facets.push([`versions:${search.version}`]);
  const { hits, total_hits: total } = (await ask('search', {
    query: search.text, facets: JSON.stringify(facets), index: search.sort, offset: String(offset), limit: String(PAGE_SIZE),
  }, signal)) as { hits: Hit[]; total_hits: number };
  return {
    total,
    projects: hits.map(hit => ({
      id: hit.project_id, slug: hit.slug, title: hit.title, description: hit.description, author: hit.author,
      icon: hit.icon_url?.startsWith(FILES) ? hit.icon_url : null, downloads: hit.downloads, isDatapack: hit.categories?.includes('datapack') ?? false,
    })),
  };
}

/** The best file of a project for one of some versions, in order. Datapacks work without running a mod. */
function choose(releases: Release[], versions: readonly string[]): Release | null {
  const kinds = [(loaders: string[]) => loaders.includes('datapack'), (loaders: string[]) => loaders.includes('fabric'), () => true];
  for (const isKind of kinds) {
    const candidates = releases.filter(release => isKind(release.loaders) && release.files.length > 0);
    for (const version of versions) {
      const fitting = candidates.filter(release => release.game_versions.includes(version));
      // Newest first, as Modrinth lists them.
      const found = fitting.find(release => release.version_type === 'release') ?? fitting[0];
      if (found) return found;
    }
  }
  return null;
}

/** A file and the project it belongs to. */
export interface ProjectFile {
  project: string;
  file: File;
}

async function download({ files }: Release): Promise<File> {
  const { url, filename, hashes } = files.find(file => file.primary) ?? files[0];
  if (!url.startsWith(FILES)) throw new Error('Modrinth named a file that is somewhere else');
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${filename} could not be downloaded (HTTP ${response.status})`);
  const data = await response.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-512', data)), byte => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== hashes.sha512) throw new Error(`${filename} did not arrive intact. Try again.`);
  return new File([data], filename);
}

/**
 * Gets the file of a project that suits a version, or else the newest supported one, and whatever it needs besides.
 * `known` are the projects that are there already.
 */
export async function getFiles(project: Pick<Project, 'id' | 'title'>, version: VersionId | null, known: ReadonlySet<string>): Promise<{ files: ProjectFile[]; note: string }> {
  const list = (id: string) => ask(`project/${encodeURIComponent(id)}/version`, { include_changelog: 'false' }) as Promise<Release[]>;
  const supported = VERSIONS.map(({ id }) => id);
  const main = choose(await list(project.id), version ? [version] : supported);
  if (!main) throw new Error(`${project.title} has no file for Minecraft ${version ?? supported.join(', ')}`);
  // Others have to fit the same version.
  const fits = version ? [version] : supported.filter(id => main.game_versions.includes(id));
  const chosen = [{ project: project.id, release: main }];
  const missing: string[] = [];
  const added = new Set([project.id]);
  for (let i = 0; i < chosen.length; i += 1) {
    for (const { project_id: id, dependency_type: type } of chosen[i].release.dependencies) {
      if (type !== 'required' || !id || known.has(id) || added.has(id)) continue;
      added.add(id);
      const found = choose(await list(id), fits);
      // The website cannot run mods, so libraries for them would do nothing there.
      if (found && !(IS_WEBSITE && !found.loaders.includes('datapack'))) chosen.push({ project: id, release: found });
      else if (!found) missing.push(id);
    }
  }
  const files = await Promise.all(chosen.map(async ({ project: id, release }) => ({ project: id, file: await download(release) })));
  const others = chosen.slice(1).map(({ release }) => release.name);
  return {
    files,
    note: [
      `Version ${main.version_number}`,
      others.length > 0 && `with ${others.join(', ')}, which it needs`,
      missing.length > 0 && `It also needs ${missing.length} ${missing.length === 1 ? 'project' : 'projects'} without a file for this version.`,
    ].filter(Boolean).join(' '),
  };
}
