/**
 * WHEN A PRAYER COMES (spec 2026-12-10-office-prayer-design.md, "When a prayer comes").
 *
 * Checks every 30 s instead of holding one long timer, so sleep, a clock change or drift can never make
 * it miss a prayer twice or fire one late. A prayer fires once, only inside the minute after its time;
 * after that it is missed (no adhan, no simulation). On firing: `prayer:start` to every window when the
 * office prayer is on, and `prayer:adhan` to the primary window only when the adhan is on for that prayer.
 *
 * Everything outside is injected (clock, config, senders, timers): test/prayer-scheduler.test.cjs drives it.
 * It never touches an agent.
 */
import { PRAYERS, nextPrayer, prayerDay, type PrayerName } from '../../shared/prayerTimes';
import { cleanPrayerConfig, placeOf, rakaatOf, type CleanPrayerConfig, type PrayerStart } from '../../shared/prayerConfig';

/** Which prayer settings a process follows: a floor process (its own config, floorArgs.ts) follows the main
 *  install's, so one Settings change reaches every open floor; the main install reads its own. */
export function pickPrayerConfig(isFloor: boolean, own: unknown, shared: unknown): CleanPrayerConfig {
  return cleanPrayerConfig(isFloor && shared !== undefined ? shared : own);
}

export const CHECK_EVERY_MS = 30_000;
export const FIRE_WINDOW_MS = 60_000;

export interface PrayerSchedulerDeps {
  now(): number;
  config(): CleanPrayerConfig;
  /** `prayer:start` with the start; `prayer:stop` (null) when the PC goes to sleep: stop the adhan, end the prayer. */
  toAll(channel: 'prayer:start' | 'prayer:stop', start: PrayerStart | null): void;
  toPrimary(channel: 'prayer:adhan', start: PrayerStart): void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
}

export class PrayerScheduler {
  private timer: unknown = null;
  /** `<date>:<prayer>` already fired (trimmed to recent days). */
  private fired = new Set<string>();

  constructor(private readonly deps: PrayerSchedulerDeps) {}

  start(): void {
    if (this.timer !== null) return;
    this.timer = this.deps.setInterval(() => this.check(), CHECK_EVERY_MS);
    this.check();
  }

  stop(): void {
    if (this.timer === null) return;
    this.deps.clearInterval(this.timer);
    this.timer = null;
  }

  /** After a config change or a wake from sleep: look again now. Fired prayers stay fired. */
  reset(): void { this.check(); }

  /** The PC is going to sleep: an adhan cut off now must not finish hours later on wake. */
  suspend(): void { this.deps.toAll('prayer:stop', null); }

  check(): void {
    const now = this.deps.now();
    const cfg = this.deps.config();
    if (!cfg.simulate && !cfg.adhan) return;
    // Today, and yesterday's last minute around midnight (isha can't cross it, but a prayer near 00:00 could).
    for (const probe of [now, now - FIRE_WINDOW_MS]) {
      const day = prayerDay(placeOf(cfg), cfg.method, cfg.asr, probe);
      for (const p of PRAYERS) {
        const t = day.times[p];
        const late = now - t;
        if (late < 0 || late > FIRE_WINDOW_MS) continue;
        const key = `${day.date}:${p}`;
        if (this.fired.has(key)) continue;
        this.fired.add(key);
        this.trim(day.date);
        this.fire(cfg, p, t, day.friday, false);
      }
    }
  }

  /** «جرّب الآن»: the next prayer's name, at once, flagged as a test. Does not mark the real one fired. */
  tryNow(): PrayerStart {
    const cfg = this.deps.config();
    const now = this.deps.now();
    const next = nextPrayer(placeOf(cfg), cfg.method, cfg.asr, now) ?? { prayer: 'dhuhr' as PrayerName, at: now, friday: false };
    return this.fire({ ...cfg, simulate: true }, next.prayer, now, next.friday, true);
  }

  private fire(cfg: CleanPrayerConfig, prayer: PrayerName, at: number, friday: boolean, isTest: boolean): PrayerStart {
    const start: PrayerStart = {
      prayer, at, friday,
      rakaat: rakaatOf(prayer, friday),
      khutbah: prayer === 'dhuhr' && friday,
      adhan: cfg.adhan && cfg.prayers[prayer],
      ...(isTest ? { test: true } : {})
    };
    if (cfg.simulate) this.deps.toAll('prayer:start', start);
    if (start.adhan) this.deps.toPrimary('prayer:adhan', start);
    return start;
  }

  private trim(today: string): void {
    if (this.fired.size < 20) return;
    for (const k of this.fired) if (!k.startsWith(today)) this.fired.delete(k);
  }
}
