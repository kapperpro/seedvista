import { useState } from 'react';
import type { SavedWorldState, WorldEntry } from '../useSavedWorld.ts';

interface Props {
  saved: SavedWorldState;
  onOpen: (path: string) => void;
}

const buttonClass = 'rounded bg-slate-700 px-3 py-1.5 text-sm font-medium text-slate-100 hover:bg-slate-600 disabled:opacity-50';

/** Shows a world saved on this computer instead of what a seed generates. */
export function WorldPanel({ saved, onOpen }: Props) {
  const { world, isOpening, error } = saved;
  const [found, setFound] = useState<{ worlds: WorldEntry[]; canBrowse: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const message = problem ?? error;
  const attempt = (work: Promise<unknown>) => {
    setProblem(null);
    work.catch((reason: Error) => setProblem(reason.message));
  };
  const open = (path: string) => {
    setFound(null);
    onOpen(path);
  };
  const browse = async () => {
    const path = await saved.browse();
    if (path) open(path);
  };

  return (
    <div className="space-y-2">
      {world && (
        <div className="rounded bg-slate-800 px-2.5 py-2">
          <p className="truncate text-sm text-slate-100" title={world.path}>{world.name}</p>
          <p className="text-xs text-slate-400">
            {world.version && `Minecraft ${world.version}`}
            {world.seed && <>, seed <span className="font-mono break-all select-text">{world.seed}</span></>}
          </p>
          <p className="mt-1 text-xs text-slate-400">Only parts that someone has visited exist. Nothing in the world is changed.</p>
        </div>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          className={`${buttonClass} flex-1`}
          disabled={isOpening}
          aria-expanded={found !== null}
          onClick={() => (found ? setFound(null) : attempt(saved.find().then(setFound)))}
        >
          {isOpening ? 'Reading the world…' : world ? 'Open another world' : 'Open a saved world'}
        </button>
        {world && <button type="button" className={buttonClass} onClick={saved.close}>Close</button>}
      </div>
      {message && <p role="alert" className="text-xs break-words text-rose-300">{message}</p>}
      {found && (
        <>
          {found.worlds.length === 0 && <p className="text-xs text-slate-400">No worlds were found on this computer.</p>}
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {found.worlds.map(({ path, name, version, lastPlayed, place, isTooOld }) => (
              <li key={path}>
                <button
                  type="button"
                  title={path}
                  disabled={isTooOld}
                  className="w-full rounded bg-slate-800 px-2.5 py-1.5 text-left enabled:hover:bg-slate-700 disabled:opacity-50"
                  onClick={() => open(path)}
                >
                  <span className="block truncate text-sm text-slate-100">{name}</span>
                  <span className="block truncate text-xs text-slate-400">
                    {[place, version ?? 'very old', isTooOld ? 'only from 1.18 on' : lastPlayed > 0 && new Date(lastPlayed).toLocaleDateString()].filter(Boolean).join(' · ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {found.canBrowse && <button type="button" className={`${buttonClass} w-full`} onClick={() => attempt(browse())}>Choose another folder…</button>}
        </>
      )}
    </div>
  );
}
