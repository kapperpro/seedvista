import { useMemo, useSyncExternalStore } from 'react';
import { currentIcons, onIconsChange, structureIcon } from '../structures/icons.ts';
import type { StructureInfo } from '../structures/types.ts';
import type { ViewMode } from './TerrainView.tsx';

interface Props {
  mode: ViewMode;
  info: StructureInfo | null;
  error: string | null;
  onRetry: () => void;
  hidden: ReadonlySet<string>;
  onHide: (hidden: ReadonlySet<string>) => void;
  /** Packs whose program code is missing. */
  missingCode: string[];
}

const smallButton = 'rounded bg-slate-700 px-2 py-0.5 text-xs font-medium text-slate-100 hover:bg-slate-600';

function Icon({ id }: { id: string }) {
  const icons = useSyncExternalStore(onIconsChange, currentIcons);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the picture depends on the icons as well
  const url = useMemo(() => structureIcon(id, 4).toDataURL(), [id, icons]);
  return <img src={url} alt="" className="size-[18px] shrink-0" />;
}

/** Chooses which structures to show, and says what cannot be. */
export function StructurePanel({ mode, info, error, onRetry, hidden, onHide, missingCode }: Props) {
  const problem = error ?? info?.error;
  if (problem) {
    return (
      <div role="alert" className="mt-2 space-y-2 text-xs break-words text-rose-300">
        <p>Structures cannot be shown: {problem}</p>
        {error && <button type="button" className={smallButton} onClick={onRetry}>Try again</button>}
      </div>
    );
  }
  if (!info || (info.groups.length === 0 && info.isLoading)) return <p role="status" className="mt-2 text-xs text-slate-400">Loading structures…</p>;

  const { groups, warnings, tooFar, isLoading } = info;
  const change = (keys: string[], isShown: boolean) => {
    const next = new Set(hidden);
    for (const key of keys) {
      if (isShown) next.delete(key);
      else next.add(key);
    }
    onHide(next);
  };
  const keys = groups.map(({ key }) => key);
  const isAnyShown = keys.some(key => !hidden.has(key));
  return (
    <div className="mt-2 space-y-2">
      {(warnings.length > 0 || missingCode.length > 0) && (
        <div role="alert" className="space-y-1.5 rounded border border-amber-400/70 px-2 py-1.5 text-xs break-words text-amber-200">
          {missingCode.length > 0 && <p>{missingCode.join(', ')}: structures added or moved by program code are missing here.</p>}
          {warnings.map(warning => <p key={warning}>{warning}</p>)}
        </div>
      )}
      {groups.length === 0 ? <p className="text-xs text-slate-400">There are none in this dimension.</p> : (
        <>
          <div className="flex items-center gap-2">
            <button type="button" className={smallButton} onClick={() => change(keys, true)}>All</button>
            <button type="button" className={smallButton} onClick={() => change(keys, false)}>None</button>
            {isLoading && <span role="status" className="text-xs text-slate-400">Searching…</span>}
          </div>
          <ul className="max-h-72 space-y-1 overflow-y-auto pr-2">
            {groups.map(({ key, name, kinds }) => (
              <li key={key}>
                <label className="flex items-center gap-2 text-sm text-slate-200" title={kinds.join('\n')}>
                  <input type="checkbox" checked={!hidden.has(key)} onChange={event => change([key], event.target.checked)} className="accent-emerald-500" />
                  <Icon id={kinds[0]} />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {tooFar.includes(key) && <span className="shrink-0 text-xs text-amber-300">{mode === '2d' ? 'zoom in' : 'go closer'}</span>}
                </label>
              </li>
            ))}
          </ul>
          <p className="text-xs text-slate-400">
            {mode === '2d'
              ? 'Point at an icon for its name and place. What is below the ground shows when you cut the world near it.'
              : 'Icons float above the place, also for structures below the ground, and only near the camera. The 2D map shows more.'}
            {' Buildings are a simplified concept, not an exact copy of the game.'}
            {!isAnyShown && ' All are switched off.'}
          </p>
        </>
      )}
    </div>
  );
}
