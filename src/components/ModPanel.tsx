import type { EngineState } from '../useEngine.ts';

interface Props {
  isOn: boolean;
  onToggle: (isOn: boolean) => void;
  engine: EngineState;
  onWorldType: (worldType: string) => void;
}

/** Controls for mods that a Minecraft server runs in the background. */
export function ModPanel({ isOn, onToggle, engine, onWorldType }: Props) {
  return (
    <div className="mt-3 border-t border-slate-800 pt-3">
      <label className="flex items-center gap-2 text-sm text-slate-200">
        <input type="checkbox" checked={isOn} onChange={event => onToggle(event.target.checked)} className="accent-emerald-500" />
        Run mods in Minecraft
      </label>
      <p className="mt-1 text-xs text-slate-400">
        Needed for mods that make terrain with program code. Other mods show faster without it.
      </p>
      {isOn && engine.needsConsent && (
        <div className="mt-3 text-xs text-slate-300">
          <p>
            This downloads Minecraft's server, which requires you to agree to
            the <a className="underline" href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">Minecraft EULA</a>.
          </p>
          <button
            type="button"
            className="mt-2 rounded bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500"
            onClick={engine.consent}
          >
            I agree to the EULA
          </button>
        </div>
      )}
      {isOn && !engine.needsConsent && (
        <div className="mt-2 space-y-2 text-xs">
          {engine.progress && <p role="status" className="text-slate-300">{engine.progress}</p>}
          {engine.error && <p role="alert" className="break-words whitespace-pre-line text-rose-300">{engine.error}</p>}
          {engine.dimensions && <p className="text-emerald-300">Running on {engine.loader}</p>}
          {engine.added.length > 0 && <p className="text-slate-400">Also using {engine.added.join(', ')} from your launcher</p>}
          {engine.broken.length > 0 && <p className="text-amber-300">Could not be generated: {engine.broken.join(', ')}</p>}
          {engine.worldTypes.length > 0 && (
            <label className="block text-slate-400">
              World type
              <select
                className="mt-1 w-full rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-sm text-slate-100"
                value={engine.worldType ?? ''}
                onChange={event => onWorldType(event.target.value)}
              >
                {['minecraft:normal', ...engine.worldTypes].map(type => <option key={type}>{type}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
