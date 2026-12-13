import { ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CleanPrayerConfig, PrayerConfig, PrayerStart } from '../../shared/prayerConfig';
import type { PrayerDay, PrayerName } from '../../shared/prayerTimes';

type Slot = 'fajr' | 'main';
type PrayerView = { config: CleanPrayerConfig; floor: boolean; today: PrayerDay; next: { prayer: PrayerName; at: number; friday: boolean } | null };

/** Prayer times in the office (main/ipc/prayerIpc.ts). Part of `window.cth` (see ../index.ts). */
export const prayerApi = {
  prayerGet: (): Promise<PrayerView> => ipcRenderer.invoke('prayer:get'),
  /** Recordings are not saved here: chooseFile / clearFile. */
  prayerSave: (patch: Omit<PrayerConfig, 'fajrFile' | 'mainFile'>): Promise<PrayerView> => ipcRenderer.invoke('prayer:save', patch),
  prayerTryNow: (): Promise<PrayerStart | null> => ipcRenderer.invoke('prayer:tryNow'),
  prayerChooseFile: (slot: Slot): Promise<{ ok: boolean; name?: string; error?: string }> => ipcRenderer.invoke('prayer:chooseFile', slot),
  prayerClearFile: (slot: Slot): Promise<PrayerView> => ipcRenderer.invoke('prayer:clearFile', slot),
  prayerAudio: (slot: Slot): Promise<{ kind: 'bundled' } | { kind: 'file'; mime: string; base64: string }> => ipcRenderer.invoke('prayer:audio', slot),
  onPrayerStart: (cb: (start: PrayerStart) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, start: PrayerStart): void => cb(start);
    ipcRenderer.on('prayer:start', listener);
    return () => ipcRenderer.removeListener('prayer:start', listener);
  },
  /** The PC is going to sleep: stop the adhan and end the prayer. */
  onPrayerStop: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('prayer:stop', listener);
    return () => ipcRenderer.removeListener('prayer:stop', listener);
  },
  onPrayerAdhan: (cb: (start: PrayerStart) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, start: PrayerStart): void => cb(start);
    ipcRenderer.on('prayer:adhan', listener);
    return () => ipcRenderer.removeListener('prayer:adhan', listener);
  }
};
