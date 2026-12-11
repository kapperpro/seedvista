import { useEffect, useState } from 'react';

const HEADERS = { 'X-Seed-Viewer': '1' };

async function fetchSize(path: string, method: string): Promise<number | null> {
  try {
    const response = await fetch(`/engine/${path}`, { method, headers: HEADERS });
    if (!response.ok) return null;
    return ((await response.json()) as { bytes: number }).bytes;
  } catch {
    return null;
  }
}

/** Shows how much terrain is kept on disk, and deletes it. */
export function CachePanel({ canDelete }: { canDelete: boolean }) {
  const [bytes, setBytes] = useState<number | null>(null);
  useEffect(() => {
    const update = () => { void fetchSize('cache', 'GET').then(setBytes); };
    update();
    const timer = setInterval(update, 4000);
    return () => clearInterval(timer);
  }, []);
  if (bytes === null) return <p className="text-xs text-slate-400">Only available in the Terrain Seed Viewer program.</p>;
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm tabular-nums text-slate-200">{(bytes / 2 ** 20).toFixed(bytes < 10 * 2 ** 20 ? 1 : 0)} MB of terrain</span>
        <button
          type="button"
          className="rounded bg-slate-700 px-3 py-1.5 text-sm font-medium text-slate-100 hover:bg-slate-600"
          onClick={() => { void fetchSize(canDelete ? 'cache/clear?mods=1' : 'cache/clear', 'POST').then(setBytes); }}
        >
          Delete
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-400">
        Worlds and mods you have seen open faster. Deleted when the program closes, or after 60 minutes without use.
      </p>
    </>
  );
}
