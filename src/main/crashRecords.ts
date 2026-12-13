/**
 * CRASH RECORDS (plan 2026-12-09 part 1.1-1.2).
 *
 * The live app's window crashed five times on 7-8 Dec 2026 (`render-process-gone: crashed`) and left
 * nothing to read back: no crash handler was attached, and nothing said how much memory the processes
 * held before it. This module leaves that evidence, on this computer only:
 *
 *  - Chromium's crash handler writes a minidump per crash to `<userData>/Crashpad/reports/*.dmp`.
 *    Nothing is uploaded (`uploadToServer: false`: the local edition sends nothing). The newest
 *    `KEEP_DUMPS` dumps are kept; older ones are deleted at start. Only `.dmp` files are touched,
 *    never Crashpad's own `settings.dat` or metadata.
 *  - Every `SAMPLE_EVERY_MS` the working set of each process type goes to renderer-health.log
 *    (`memory`), and the last sample is repeated in each crash line, so a slow climb before a crash
 *    shows.
 *
 * The pure parts (which dumps go, the memory summary) are exported for test/crash-records.test.cjs.
 */
import { app, crashReporter } from 'electron';
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export const KEEP_DUMPS = 10;
export const SAMPLE_EVERY_MS = 5 * 60_000;

export interface DumpFile { name: string; mtimeMs: number }

/** The dump files to delete so that the newest `keep` remain. Only `.dmp` names count. */
export function dumpsToDelete(files: readonly DumpFile[], keep: number = KEEP_DUMPS): string[] {
  return files
    .filter((f) => f.name.toLowerCase().endsWith('.dmp'))
    .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
    .slice(Math.max(0, keep))
    .map((f) => f.name);
}

/** The shape of `app.getAppMetrics()` this module reads (workingSetSize is in KB). */
export interface MetricLike { type: string; memory?: { workingSetSize?: number } }

/** Working set per process type, in MB (rounded), plus the total and the process count. */
export function memorySummary(metrics: readonly MetricLike[]): Record<string, number> {
  const kbByType = new Map<string, number>();
  let totalKb = 0;
  for (const m of metrics) {
    const kb = m.memory?.workingSetSize ?? 0;
    const type = (m.type || 'unknown').toLowerCase();
    kbByType.set(type, (kbByType.get(type) ?? 0) + kb);
    totalKb += kb;
  }
  const out: Record<string, number> = {};
  for (const [type, kb] of [...kbByType.entries()].sort((a, b) => a[0].localeCompare(b[0]))) out[type] = Math.round(kb / 1024);
  out.total = Math.round(totalKb / 1024);
  out.processes = metrics.length;
  return out;
}

let dumpsDir: string | null = null;
let lastSample: Record<string, number> | null = null;

/** The folder the dumps are written to (`<dir>/reports`), or null before startCrashRecords. */
export function crashDumpsFolder(): string | null { return dumpsDir ? join(dumpsDir, 'reports') : null; }

/** The last memory sample, for the crash line. */
export function lastMemorySample(): Record<string, number> | null { return lastSample; }

/** Start the crash handler. Call once, after the userData folder is final and before app ready. */
export function startCrashRecords(): void {
  try {
    dumpsDir = join(app.getPath('userData'), 'Crashpad');
    app.setPath('crashDumps', dumpsDir);
    crashReporter.start({ uploadToServer: false, compress: true });
  } catch (e) {
    console.error('[crash-records] the crash handler did not start:', e);
    return;
  }
  try {
    const reports = join(dumpsDir, 'reports');
    const files = readdirSync(reports).map((name) => ({ name, mtimeMs: statSync(join(reports, name)).mtimeMs }));
    for (const name of dumpsToDelete(files)) {
      try { unlinkSync(join(reports, name)); } catch { /* in use or gone: the next start tries again */ }
    }
  } catch { /* no reports folder yet: nothing has crashed */ }
}

/** Sample memory now and every SAMPLE_EVERY_MS after, through `log`. Returns a stop function. */
export function startMemorySamples(log: (event: string, detail: Record<string, unknown>) => void): () => void {
  const sample = (): void => {
    try {
      lastSample = memorySummary(app.getAppMetrics());
      log('memory', lastSample);
    } catch { /* metrics are diagnostics only */ }
  };
  sample();
  const timer = setInterval(sample, SAMPLE_EVERY_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
