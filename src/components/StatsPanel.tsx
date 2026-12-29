import { useEffect, useState } from 'react';
import { IS_WEBSITE } from '../target.ts';
import type { ViewStats } from '../views/types.ts';

interface Usage {
  cpu: number;
  cores: number;
  memory: number;
  totalMemory: number;
  gpu: { load: number; memory: number } | null;
}

interface Frames {
  fps: number;
  /** Milliseconds of the longest frame. */
  longest: number;
}

const gigabytes = (bytes: number) => `${(bytes / 2 ** 30).toFixed(1)} GB`;

/** Frames per second and how busy the parts of the computer are. */
export function StatsPanel({ getStats }: { getStats: () => ViewStats | null }) {
  const [frames, setFrames] = useState<Frames | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [stats, setStats] = useState<ViewStats | null>(null);
  const [pageMemory, setPageMemory] = useState<number | null>(null);

  useEffect(() => {
    let request = 0;
    let count = 0;
    let longest = 0;
    let last = performance.now();
    let start = last;
    const tick = (now: number) => {
      request = requestAnimationFrame(tick);
      count += 1;
      longest = Math.max(longest, now - last);
      last = now;
      if (now - start < 500) return;
      setFrames({ fps: Math.round((count * 1000) / (now - start)), longest: Math.round(longest) });
      setStats(getStats());
      setPageMemory((performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null);
      count = longest = 0;
      start = now;
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [getStats]);

  useEffect(() => {
    // Pages cannot find that out by themselves.
    if (IS_WEBSITE) return undefined;
    let isCancelled = false;
    let timer = 0;
    const ask = async () => {
      try {
        const response = await fetch('/engine/usage', { headers: { 'X-Seed-Viewer': '1' } });
        const result = response.ok ? ((await response.json()) as Usage) : null;
        if (!isCancelled) setUsage(result);
      } catch {
        if (!isCancelled) setUsage(null);
      }
      if (!isCancelled) timer = window.setTimeout(ask, 1500);
    };
    void ask();
    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, []);

  if (!frames) return null;
  const color = frames.fps >= 50 ? 'text-emerald-300' : frames.fps >= 30 ? 'text-amber-300' : 'text-rose-300';
  return (
    <div className="pointer-events-none absolute top-3 left-3 w-56 space-y-1 rounded bg-slate-950/80 px-3 py-2 font-mono text-xs tabular-nums text-slate-200">
      <p className="flex items-baseline justify-between">
        <span className={`text-lg font-semibold ${color}`}>{frames.fps} FPS</span>
        <span className="text-slate-400">max {frames.longest} ms</span>
      </p>
      {usage && (
        <>
          <Bar label="CPU" share={usage.cpu / 100} text={`${usage.cpu}%`} />
          {usage.gpu && <Bar label="GPU" share={usage.gpu.load / 100} text={`${usage.gpu.load}%`} />}
          <Bar label="RAM" share={usage.memory / usage.totalMemory} text={`${gigabytes(usage.memory)} / ${Math.round(usage.totalMemory / 2 ** 30)}`} />
          {usage.gpu && <Row label="VRAM" text={gigabytes(usage.gpu.memory)} />}
        </>
      )}
      {pageMemory !== null && <Row label="Viewer" text={`${Math.round(pageMemory / 2 ** 20)} MB`} />}
      {stats && <Row label="Tiles" text={String(stats.tiles)} />}
      {stats?.triangles !== undefined && <Row label="Triangles" text={`${(stats.triangles / 1e6).toFixed(1)} M`} />}
    </div>
  );
}

function Row({ label, text }: { label: string; text: string }) {
  return <p className="flex justify-between"><span className="text-slate-400">{label}</span>{text}</p>;
}

function Bar({ label, share, text }: { label: string; share: number; text: string }) {
  return (
    <div>
      <Row label={label} text={text} />
      <div className="h-1 overflow-hidden rounded bg-slate-700">
        <div className={`h-full ${share > 0.9 ? 'bg-rose-400' : 'bg-emerald-400'}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
      </div>
    </div>
  );
}
