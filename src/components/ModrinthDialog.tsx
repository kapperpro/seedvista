import { useEffect, useRef, useState } from 'react';
import { CATEGORIES, getFiles, PAGE_SIZE, searchModrinth, SORTS, type Category, type Project, type ProjectFile, type Search, type Sort } from '../modrinth.ts';
import { IS_WEBSITE } from '../target.ts';
import { VERSIONS, type VersionId } from '../worldgen/versions.ts';

interface Props {
  /** The version chosen for the view, or null if packs decide. */
  version: VersionId | null;
  /** Projects that are there already. */
  known: ReadonlySet<string>;
  /** Resolves to what went wrong, by project. */
  onAdd: (files: ProjectFile[]) => Promise<Map<string, string>>;
  onClose: () => void;
}

type Progress = { state: 'loading' } | { state: 'added' | 'failed'; text: string };

const fieldClass = 'rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-sm text-slate-100 placeholder:text-slate-500';
const count = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** Finds datapacks and mods on Modrinth, and adds them. */
export function ModrinthDialog({ version, known, onAdd, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState<Search>({ text: '', category: 'worldgen', version, sort: 'relevance', includesMods: false });
  /** Counts the pages asked for. */
  const [page, setPage] = useState(0);
  const [found, setFound] = useState<{ projects: Project[]; total: number } | null>(null);
  const [isSearching, setIsSearching] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, Progress>>({});

  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    dialogRef.current?.showModal();
    searchRef.current?.focus();
  }, []);

  const change = (patch: Partial<Search>) => {
    setSearch(current => ({ ...current, ...patch }));
    setPage(0);
  };

  useEffect(() => {
    const abort = new AbortController();
    setIsSearching(true);
    setError(null);
    // Not for every letter.
    const timer = setTimeout(() => {
      searchModrinth(search, page * PAGE_SIZE, abort.signal).then(
        result => {
          setFound(old => {
            if (page === 0 || !old) return result;
            const ids = new Set(old.projects.map(project => project.id));
            return { ...result, projects: [...old.projects, ...result.projects.filter(project => !ids.has(project.id))] };
          });
          setIsSearching(false);
        },
        (reason: Error) => {
          if (abort.signal.aborted) return;
          setError(reason.message);
          setIsSearching(false);
        },
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [search, page]);

  const add = async (project: Project) => {
    const report = (now: Progress) => setProgress(current => ({ ...current, [project.id]: now }));
    report({ state: 'loading' });
    try {
      const { files, note } = await getFiles(project, search.version, known);
      const problems = await onAdd(files);
      const own = problems.get(project.id);
      if (own) throw new Error(own);
      report({ state: 'added', text: [note, ...problems.values()].join(' ') });
    } catch (reason) {
      report({ state: 'failed', text: (reason as Error).message });
    }
  };

  const projects = found?.projects ?? [];
  return (
    <dialog
      ref={dialogRef}
      aria-label="Search Modrinth"
      onClose={onClose}
      onClick={event => { if (event.target === dialogRef.current) dialogRef.current.close(); }}
      className="m-auto h-[min(48rem,92dvh)] w-[min(46rem,94vw)] rounded-lg border border-slate-700 bg-slate-900 p-0 text-slate-200 backdrop:bg-slate-950/70"
    >
      <div className="flex h-full flex-col">
        <header className="space-y-3 border-b border-slate-800 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white">Add from Modrinth</h2>
            <button type="button" aria-label="Close" className="size-8 rounded text-lg text-slate-300 hover:bg-slate-700" onClick={() => dialogRef.current?.close()}>×</button>
          </div>
          <input
            ref={searchRef}
            type="search"
            aria-label="Search"
            placeholder={search.includesMods ? 'Search datapacks and mods' : 'Search datapacks'}
            className={`${fieldClass} w-full`}
            value={search.text}
            onChange={event => change({ text: event.target.value })}
          />
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Category" className={fieldClass} value={search.category} onChange={event => change({ category: event.target.value as Category })}>
              {Object.entries(CATEGORIES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
            <select aria-label="Version" className={fieldClass} value={search.version ?? ''} onChange={event => change({ version: (event.target.value || null) as VersionId | null })}>
              <option value="">Any version</option>
              {VERSIONS.map(({ id }) => <option key={id} value={id}>{id}</option>)}
            </select>
            <select aria-label="Sort by" className={fieldClass} value={search.sort} onChange={event => change({ sort: event.target.value as Sort })}>
              {Object.entries(SORTS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
            <label className="ml-auto flex items-center gap-2 text-sm">
              <input type="checkbox" checked={search.includesMods} onChange={event => change({ includesMods: event.target.checked })} className="accent-emerald-500" />
              Include mods
            </label>
          </div>
          {search.includesMods && (
            <p className="text-xs text-slate-400">
              {IS_WEBSITE
                ? 'This website cannot run mods: it shows their data, but not what they change with program code.'
                : 'Mods that make terrain with program code only work if they are made for Fabric.'}
            </p>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4" aria-busy={isSearching}>
          {error && <p role="alert" className="mb-3 text-sm text-rose-300">{error}</p>}
          {!error && found && projects.length === 0 && !isSearching && <p className="text-sm text-slate-400">Nothing was found. Try other words or filters.</p>}
          <ul className={`space-y-2 ${isSearching && page === 0 ? 'opacity-50' : ''}`}>
            {projects.map(project => {
              const now = progress[project.id] ?? (known.has(project.id) ? { state: 'added', text: '' } as const : undefined);
              return (
                <li key={project.id} className="flex gap-3 rounded bg-slate-800 p-3">
                  {project.icon
                    ? <img src={project.icon} alt="" loading="lazy" width={48} height={48} className="size-12 shrink-0 rounded bg-slate-700 object-cover" />
                    : <span className="size-12 shrink-0 rounded bg-slate-700" />}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      <a className="font-medium text-white hover:underline" href={`https://modrinth.com/project/${project.slug}`} target="_blank" rel="noreferrer">{project.title}</a>
                      <span className="text-slate-400"> by {project.author}</span>
                    </p>
                    <p className="line-clamp-2 text-xs text-slate-300">{project.description}</p>
                    <p className="mt-1 text-xs text-slate-400">{project.isDatapack ? 'Datapack' : 'Mod'} · {count.format(project.downloads)} downloads</p>
                    {now && now.state !== 'loading' && now.text && (
                      <p role={now.state === 'failed' ? 'alert' : 'status'} className={`mt-1 text-xs break-words ${now.state === 'failed' ? 'text-rose-300' : 'text-emerald-300'}`}>{now.text}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label={`Add ${project.title}`}
                    disabled={now?.state === 'loading' || now?.state === 'added'}
                    onClick={() => void add(project)}
                    className="self-center rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white enabled:hover:bg-emerald-500 disabled:bg-slate-700 disabled:text-slate-300"
                  >
                    {now?.state === 'loading' ? 'Adding…' : now?.state === 'added' ? 'Added' : 'Add'}
                  </button>
                </li>
              );
            })}
          </ul>
          {isSearching && <p role="status" className="py-3 text-center text-sm text-slate-400">Searching…</p>}
          {!isSearching && found && projects.length < found.total && (
            <button type="button" className="mt-3 w-full rounded bg-slate-700 px-3 py-2 text-sm font-medium hover:bg-slate-600" onClick={() => setPage(n => n + 1)}>
              Show more
            </button>
          )}
        </div>
        <footer className="border-t border-slate-800 px-4 py-2 text-xs text-slate-400">
          Searches and downloads go directly to Modrinth. Each project has its own license.
        </footer>
      </div>
    </dialog>
  );
}
