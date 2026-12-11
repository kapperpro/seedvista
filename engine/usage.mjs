/** How busy the computer is. */
import { spawn } from 'node:child_process';
import os from 'node:os';

/** Every two seconds, how busy the busiest part of a graphics card is and how much of its memory is in use. */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
while ($true) {
  $busy = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.UtilizationPercentage -gt 0 } |
    Group-Object { $_.Name -replace '^pid_\\d+_', '' } | ForEach-Object { ($_.Group | Measure-Object UtilizationPercentage -Sum).Sum } |
    Measure-Object -Maximum
  $memory = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Measure-Object DedicatedUsage -Maximum).Maximum
  [Console]::WriteLine("$([int]$busy.Maximum) $memory")
  Start-Sleep -Seconds 2
}`;

let watcher = null;
let gpu = null;
let lastAsked = 0;
let before = null;
let cpu = 0;

function watch() {
  lastAsked = Date.now();
  if (watcher || process.platform !== 'win32') return;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  watcher = child;
  child.stdout.on('data', data => {
    const match = /(\d+) (\d+)\s*$/.exec(String(data));
    if (match) gpu = { load: Math.min(100, Number(match[1])), memory: Number(match[2]) };
  });
  // Without it, the rest can still be shown. It is not tried again.
  child.on('error', () => { gpu = null; });
  child.on('exit', () => { gpu = null; });
  const timer = setInterval(() => {
    if (Date.now() - lastAsked < 10_000) return;
    clearInterval(timer);
    child.kill();
    watcher = null;
  }, 5000);
  timer.unref();
}
process.on('exit', () => watcher?.kill());

export function usage() {
  watch();
  const now = os.cpus().reduce((sum, { times }) => {
    const all = Object.values(times).reduce((a, b) => a + b, 0);
    return { all: sum.all + all, idle: sum.idle + times.idle };
  }, { all: 0, idle: 0 });
  if (before && now.all > before.all) cpu = Math.round(100 * (1 - (now.idle - before.idle) / (now.all - before.all)));
  before = now;
  return { cpu, cores: os.cpus().length, memory: os.totalmem() - os.freemem(), totalMemory: os.totalmem(), gpu };
}
