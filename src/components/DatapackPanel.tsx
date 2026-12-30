import { useEffect, useRef, useState } from 'react';
import type { ProjectFile } from '../modrinth.ts';
import { IS_WEBSITE } from '../target.ts';
import { readDatapack, type Datapack, type PackFile } from '../worldgen/datapack.ts';
import type { VersionId } from '../worldgen/versions.ts';
import { ModrinthDialog } from './ModrinthDialog.tsx';

interface Props {
  packs: Datapack[];
  /** The version chosen for the view, or null if packs decide. */
  version: VersionId | null;
  /** Whether Minecraft runs the mods. */
  isRunning: boolean;
  onChange: (update: (packs: PackFile[]) => PackFile[]) => void;
}

export function DatapackPanel({ packs, version, isRunning, onChange }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const menuRef = useRef<HTMLDivElement>(null);
  const [isChoosing, setIsChoosing] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  /** Projects of Modrinth by the pack that came from them. */
  const [projects, setProjects] = useState<ReadonlyMap<string, string>>(new Map());
  const known = new Set(packs.flatMap(pack => projects.get(pack.id) ?? []));

  useEffect(() => {
    if (!isChoosing) return;
    const leave = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !menuRef.current?.contains(event.target as Node)) setIsChoosing(false);
    };
    window.addEventListener('pointerdown', leave);
    window.addEventListener('keydown', leave);
    return () => {
      window.removeEventListener('pointerdown', leave);
      window.removeEventListener('keydown', leave);
    };
  }, [isChoosing]);

  const read = async (files: Iterable<File>) => {
    const results = await Promise.allSettled([...files].map(readDatapack));
    const added = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
    if (added.length > 0) onChange(current => [...current, ...added]);
    return results.map(r => (r.status === 'fulfilled' ? { pack: r.value.id } : { error: String(r.reason?.message ?? r.reason) }));
  };
  const addFiles = async (files: Iterable<File>) => {
    setIsChoosing(false);
    setErrors((await read(files)).flatMap(({ error }) => error ?? []));
  };
  const addProjects = async (files: ProjectFile[]) => {
    const results = await read(files.map(({ file }) => file));
    setProjects(current => new Map([...current, ...results.flatMap(({ pack }, i) => (pack ? [[pack, files[i].project] as const] : []))]));
    return new Map(results.flatMap(({ error }, i) => (error ? [[files[i].project, error] as const] : [])));
  };

  const swap = (index: number) =>
    onChange(current => {
      const next = [...current];
      [next[index], next[index + 1]] = [next[index + 1], next[index]];
      return next;
    });

  return (
    <div>
      <div ref={menuRef} className="relative">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={isChoosing}
          onClick={() => setIsChoosing(open => !open)}
          onDragOver={event => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={event => {
            event.preventDefault();
            setDragging(false);
            void addFiles(event.dataTransfer.files);
          }}
          className={`w-full rounded border border-dashed px-3 py-4 text-sm transition-colors ${
            dragging
              ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200'
              : 'border-slate-600 text-slate-400 hover:border-slate-400 hover:text-slate-200'
          }`}
        >
          Drop datapacks, resource packs or mods (.zip, .jar) here, or click to add
        </button>
        {isChoosing && (
          <div role="menu" className="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded border border-slate-600 bg-slate-800 shadow-lg">
            <MenuItem title="Upload your own files" text="Datapacks, resource packs and mods from this device" onClick={() => inputRef.current?.click()} />
            <MenuItem
              title="Search Modrinth"
              text="Find datapacks and mods, and add them directly"
              onClick={() => {
                setIsChoosing(false);
                setIsSearching(true);
              }}
            />
          </div>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".zip,.jar"
        multiple
        hidden
        onChange={event => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          void addFiles(files);
        }}
      />

      {isSearching && <ModrinthDialog version={version} known={known} onAdd={addProjects} onClose={() => setIsSearching(false)} />}

      {errors.map(error => (
        <p key={error} role="alert" className="mt-2 text-xs text-rose-300">{error}</p>
      ))}

      {packs.length > 0 && (
        <>
          <ol className="mt-3 space-y-1.5">
            {packs.map((pack, index) => (
              <li key={pack.id} className="rounded bg-slate-800 px-2.5 py-2">
                <div className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate text-sm text-slate-100" title={pack.name}>{pack.name}</span>
                  <IconButton label={`Move ${pack.name} up`} disabled={index === 0} onClick={() => swap(index - 1)}>↑</IconButton>
                  <IconButton label={`Move ${pack.name} down`} disabled={index === packs.length - 1} onClick={() => swap(index)}>↓</IconButton>
                  <IconButton label={`Remove ${pack.name}`} onClick={() => onChange(current => current.filter(p => p.id !== pack.id))}>×</IconButton>
                </div>
                <p className="text-xs text-slate-400">{pack.loaders.length > 0 && `${pack.loaders.join(' + ')} mod, `}{pack.fileCount} terrain {pack.fileCount === 1 ? 'file' : 'files'}
                  {pack.assets.size > 0 && `, ${pack.assets.size} texture and model files`}
                  {pack.madeFor && `, best shown with ${pack.madeFor}`}
                </p>
                <PackWarnings warnings={[...(isRunning ? [] : pack.codeWarnings), ...pack.warnings]} />
                {IS_WEBSITE && pack.needsCode && (
                  <p role="alert" className="mt-2 rounded border border-rose-400 px-2 py-1.5 text-xs text-rose-200">
                    Not supported on this website, which cannot run mods. The terrain shown is without that part and differs from the game.
                  </p>
                )}
              </li>
            ))}
          </ol>
          {packs.length > 1 && <p className="mt-2 text-xs text-slate-400">Lower packs override the ones above.</p>}
        </>
      )}
    </div>
  );
}

function MenuItem({ title, text, onClick }: { title: string; text: string; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-slate-700 focus-visible:bg-slate-700" onClick={onClick}>
      <span className="block text-sm text-slate-100">{title}</span>
      <span className="block text-xs text-slate-400">{text}</span>
    </button>
  );
}

function PackWarnings({ warnings }: { warnings: string[] }) {
  const show = (warning: string) => <p key={warning} className="mt-1 text-xs break-words text-amber-300">{warning}</p>;
  const rest = warnings.slice(4);
  return (
    <>
      {warnings.slice(0, 4).map(show)}
      {rest.length > 0 && (
        <details>
          <summary className="mt-1 cursor-pointer text-xs text-amber-300">{rest.length} more</summary>
          {rest.map(show)}
        </details>
      )}
    </>
  );
}

function IconButton({ label, children, ...props }: { label: string } & React.ComponentProps<'button'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="size-6 rounded text-slate-300 hover:bg-slate-700 disabled:opacity-30 disabled:hover:bg-transparent"
      {...props}
    >
      {children}
    </button>
  );
}
