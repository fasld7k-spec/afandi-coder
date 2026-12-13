/**
 * THE TEST MACHINES VIEW (أجهزة الاختبار, owner 2026-12-09; shared/machines.ts says what they are).
 *
 * One card per machine: This PC first, then each SSH machine. A card shows whether the machine
 * answers, its OS and hardware, and what is used and free right now: CPU load, memory, every disk,
 * the graphics cards, who is signed in and the biggest processes. Machines marked "read on its own"
 * are read again every 15 s (This PC) or 30 s (SSH) while the view is open.
 *
 * Maintenance opens a panel on the card's machine. Every action that changes something shows what it
 * will do first (a dry run for the cleans, the list of processes for stopping) and asks once more in
 * the panel before it runs. The folders come from the machine's own saved lists; main and the script
 * on the machine check them again.
 *
 * Which project runs its tests where is set in the project editor (views/ProjectsView.tsx); the cards
 * here show those projects.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LOCAL_MACHINE_ID,
  actionSupported,
  formatBytes,
  usedPct,
  type Machine,
  type MachineAction,
  type MachineOs,
  type MachineSnapshot
} from '@shared/machines';
import { PixelButton } from '@/components/PixelButton';
import { sheetStyles as S } from './ProjectsView';

type TFn = ReturnType<typeof useTranslation>['t'];
type PanelKind = 'cleanTemp' | 'cleanFolders' | 'freeRam' | 'diskUsage' | 'custom';

const LOCAL_EVERY_MS = 15_000;
const SSH_EVERY_MS = 30_000;

/* ---- data ----------------------------------------------------------------------------------- */

function useMachines() {
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [localOs, setLocalOs] = useState<MachineOs>('windows');
  const [snaps, setSnaps] = useState<Record<string, MachineSnapshot>>({});
  const [checking, setChecking] = useState<Record<string, boolean>>({});
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const reload = useCallback(async () => {
    const r = await Promise.resolve(window.cth.machinesList()).catch(() => null);
    if (!alive.current || !r) return;
    setMachines(r.machines);
    setLocalOs(r.localOs);
    setSnaps((s) => ({ ...r.snapshots, ...s }));
  }, []);

  const probe = useCallback(async (id: string, force = false) => {
    setChecking((c) => ({ ...c, [id]: true }));
    const snap = await Promise.resolve(window.cth.machinesProbe(id, force)).catch(() => null);
    if (!alive.current) return;
    setChecking((c) => ({ ...c, [id]: false }));
    if (snap) setSnaps((s) => ({ ...s, [id]: snap }));
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  // Read the machines that read on their own: now, then on their clock, while the window is visible.
  useEffect(() => {
    if (!machines) return;
    const timers: number[] = [];
    for (const m of machines) {
      if (!m.autoRefresh) continue;
      void probe(m.id);
      const every = m.kind === 'local' ? LOCAL_EVERY_MS : SSH_EVERY_MS;
      timers.push(window.setInterval(() => { if (document.visibilityState === 'visible') void probe(m.id); }, every));
    }
    return () => timers.forEach((t) => window.clearInterval(t));
  }, [machines, probe]);

  return { machines, localOs, snaps, checking, reload, probe };
}

/** Which projects run on which machine (project ids and names by machine id). */
function useProjectsByMachine(): Map<string, Array<{ id: string; name: string }>> {
  const [map, setMap] = useState(new Map<string, Array<{ id: string; name: string }>>());
  useEffect(() => {
    let alive = true;
    void Promise.resolve(window.cth.projectsList()).then((list) => {
      if (!alive || !Array.isArray(list)) return;
      const m = new Map<string, Array<{ id: string; name: string }>>();
      for (const p of list) {
        if (p.archived || !p.machine) continue;
        m.set(p.machine, [...(m.get(p.machine) ?? []), { id: p.id, name: p.name }]);
      }
      setMap(m);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return map;
}

/* ---- the view -------------------------------------------------------------------------------- */

export function MachinesView() {
  const { t } = useTranslation();
  const { machines, localOs, snaps, checking, reload, probe } = useMachines();
  const projectsOn = useProjectsByMachine();
  const [editing, setEditing] = useState<Machine | 'new' | null>(null);
  const [panel, setPanel] = useState<{ machine: Machine; kind: PanelKind } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const remove = async (m: Machine) => {
    await Promise.resolve(window.cth.machinesDelete(m.id)).catch(() => undefined);
    setRemoving(null);
    await reload();
  };

  return (
    <div className="mc-view-scroll" style={{ padding: 16, gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--mc-font-head)', fontSize: 'var(--mc-fs-view)', color: 'var(--mc-text-1)', textAlign: 'start' }}>
            {t('machines.title')}
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-2)', textAlign: 'start' }}>{t('machines.subtitle')}</p>
        </div>
        <PixelButton variant="primary" size="sm" onClick={() => setEditing('new')}>{t('machines.add')}</PixelButton>
      </div>

      <div style={GRID}>
        {(machines ?? []).map((m) => (
          <MachineCard
            key={m.id}
            machine={m}
            snap={snaps[m.id]}
            checking={checking[m.id] === true}
            projects={projectsOn.get(m.id) ?? []}
            removing={removing === m.id}
            onRefresh={() => void probe(m.id, true)}
            onEdit={() => setEditing(m)}
            onPanel={(kind) => setPanel({ machine: m, kind })}
            onRemove={() => setRemoving(m.id)}
            onRemoveConfirm={() => void remove(m)}
            onRemoveCancel={() => setRemoving(null)}
          />
        ))}
      </div>

      {editing && (
        <MachineEditor
          machine={editing === 'new' ? null : editing}
          localOs={localOs}
          onClose={() => setEditing(null)}
          onSaved={(id) => { setEditing(null); void reload().then(() => probe(id, true)); }}
        />
      )}
      {panel && (
        <ActionPanel
          machine={panel.machine}
          kind={panel.kind}
          snap={snaps[panel.machine.id]}
          onClose={() => setPanel(null)}
          onChanged={() => void probe(panel.machine.id, true)}
        />
      )}
    </div>
  );
}

/* ---- one card -------------------------------------------------------------------------------- */

function MachineCard({ machine: m, snap, checking, projects, removing, onRefresh, onEdit, onPanel, onRemove, onRemoveConfirm, onRemoveCancel }: {
  machine: Machine;
  snap?: MachineSnapshot;
  checking: boolean;
  projects: Array<{ id: string; name: string }>;
  removing: boolean;
  onRefresh: () => void;
  onEdit: () => void;
  onPanel: (kind: PanelKind) => void;
  onRemove: () => void;
  onRemoveConfirm: () => void;
  onRemoveCancel: () => void;
}) {
  const { t } = useTranslation();
  const state: 'online' | 'offline' | 'checking' | 'unknown' = snap ? (snap.online ? 'online' : 'offline') : checking ? 'checking' : 'unknown';
  const dot = state === 'online' ? 'var(--mc-status-working)' : state === 'offline' ? 'var(--mc-status-blocked)' : 'var(--mc-status-idle)';
  const realGpus = snap?.gpus.filter((g) => g.real) ?? [];
  const can = (a: MachineAction) => actionSupported(m.os, a);
  const memUsed = snap?.mem ? snap.mem.total - snap.mem.free : 0;

  return (
    <article aria-label={m.name} style={CARD}>
      <div aria-hidden style={{ height: 6, background: m.kind === 'local' ? 'var(--cth-sky)' : 'var(--cth-lilac)' }} />
      <div style={CARD_BODY}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span aria-hidden style={{ width: 10, height: 10, borderRadius: 5, background: dot, flexShrink: 0 }} />
          <h3 style={{ ...S.CARD_TITLE, flex: 1, minWidth: 0 }} title={m.name}>{m.name}</h3>
          <Chip>{m.kind === 'local' ? t('machines.thisPc') : `ssh ${m.host}`}</Chip>
          <Chip>{t(`machines.state.${state}`)}</Chip>
        </div>

        {snap?.online && (
          <div style={META}>
            {[snap.osName, snap.model, snap.hostName && snap.user ? `${snap.user}@${snap.hostName}` : snap.hostName].filter(Boolean).join(' · ')}
            {snap.uptimeSec ? ` · ${t('machines.uptime', { time: duration(t, snap.uptimeSec) })}` : ''}
          </div>
        )}
        {snap && !snap.online && (
          <div role="status" style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-danger-ink)', textAlign: 'start', overflowWrap: 'anywhere' }}>
            {t('machines.offlineBody', { error: snap.error ?? '' })}
          </div>
        )}

        {snap?.online && snap.cpu && (
          <Meter
            label={t('machines.cpu')}
            detail={`${snap.cpu.model} · ${t('machines.coresThreads', { cores: snap.cpu.cores, threads: snap.cpu.threads })}${snap.cpu.sockets > 1 ? ` · ${t('machines.sockets', { count: snap.cpu.sockets })}` : ''}`}
            pct={snap.cpu.load}
            value={`${snap.cpu.load}%`}
          />
        )}
        {snap?.online && snap.mem && (
          <Meter
            label={t('machines.memory')}
            detail={t('machines.usedFree', { used: formatBytes(memUsed), free: formatBytes(snap.mem.free), total: formatBytes(snap.mem.total) })}
            pct={usedPct(snap.mem.total, snap.mem.free)}
            value={`${usedPct(snap.mem.total, snap.mem.free)}%`}
          />
        )}
        {snap?.online && snap.disks.map((d) => (
          <Meter
            key={d.name}
            label={d.label ? `${d.name} ${d.label}` : d.name}
            detail={t('machines.usedFree', { used: formatBytes(d.total - d.free), free: formatBytes(d.free), total: formatBytes(d.total) })}
            pct={usedPct(d.total, d.free)}
            value={`${usedPct(d.total, d.free)}%`}
          />
        ))}
        {snap?.online && (
          <div style={META}>
            <strong style={{ color: 'var(--mc-text-2)' }}>{t('machines.gpu')}: </strong>
            {realGpus.length
              ? realGpus.map((g) => (g.vram ? `${g.name} (${formatBytes(g.vram)})` : g.name)).join(', ')
              : t('machines.noGpu')}
          </div>
        )}
        {snap?.online && snap.users.length > 0 && (
          <div style={META}><strong style={{ color: 'var(--mc-text-2)' }}>{t('machines.signedIn')}: </strong>{snap.users.join(', ')}</div>
        )}
        {snap?.online && snap.top.length > 0 && (
          <details>
            <summary style={{ cursor: 'pointer', fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-2)', textAlign: 'start' }}>{t('machines.topProcesses')}</summary>
            <table style={TABLE}>
              <tbody>
                {snap.top.map((p) => (
                  <tr key={`${p.pid}-${p.name}`}>
                    <td style={TD}>{p.name}</td>
                    <td style={{ ...TD, color: 'var(--mc-text-3)' }}>{p.pid}</td>
                    <td style={{ ...TD, textAlign: 'end' }}>{formatBytes(p.mem)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}

        {m.notes && <p style={{ ...META, whiteSpace: 'pre-line' }}>{m.notes}</p>}
        <div style={CHIPS}>
          {projects.length
            ? projects.map((p) => <Chip key={p.id}>{t('machines.projectChip', { name: p.name })}</Chip>)
            : <span style={{ fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)' }}>{t('machines.noProjects')}</span>}
        </div>

        {removing ? (
          <ConfirmRow
            message={t('machines.removeBody', { name: m.name })}
            confirmLabel={t('machines.remove')}
            onConfirm={onRemoveConfirm}
            onCancel={onRemoveCancel}
          />
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBlockStart: 'auto' }}>
            <PixelButton variant="secondary" size="sm" onClick={onRefresh} disabled={checking}>
              {checking ? t('machines.checking') : t('machines.refresh')}
            </PixelButton>
            {can('cleanTemp') && <PixelButton variant="secondary" size="sm" onClick={() => onPanel('cleanTemp')}>{t('machines.actions.cleanTemp')}</PixelButton>}
            {can('cleanFolders') && <PixelButton variant="secondary" size="sm" onClick={() => onPanel('cleanFolders')}>{t('machines.actions.cleanFolders')}</PixelButton>}
            {can('purgeStandby') && <PixelButton variant="secondary" size="sm" onClick={() => onPanel('freeRam')}>{t('machines.actions.freeRam')}</PixelButton>}
            {can('diskUsage') && <PixelButton variant="secondary" size="sm" onClick={() => onPanel('diskUsage')}>{t('machines.actions.diskUsage')}</PixelButton>}
            <PixelButton variant="secondary" size="sm" onClick={() => onPanel('custom')}>{t('machines.actions.custom')}</PixelButton>
            <PixelButton variant="ghost" size="sm" onClick={onEdit}>{t('machines.edit')}</PixelButton>
            {m.id !== LOCAL_MACHINE_ID && <PixelButton variant="ghost" size="sm" onClick={onRemove}>{t('machines.remove')}</PixelButton>}
          </div>
        )}
      </div>
    </article>
  );
}

function Meter({ label, detail, pct, value }: { label: string; detail: string; pct: number; value: string }) {
  const color = pct >= 90 ? 'var(--cth-coral)' : pct >= 75 ? 'var(--cth-lemon)' : 'var(--cth-mint)';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 'var(--mc-fs-caption)' }}>
        <bdi style={{ fontWeight: 600, color: 'var(--mc-text-1)', flexShrink: 0 }}>{label}</bdi>
        <bdi style={{ color: 'var(--mc-text-3)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={detail}>{detail}</bdi>
        <span style={{ color: 'var(--mc-text-2)', fontVariantNumeric: 'tabular-nums' }}>{value}</span>
      </div>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ height: 8, background: 'var(--cth-ink-100)', overflow: 'hidden' }}>
        <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return <span style={CHIP}>{children}</span>;
}

/** The second ask, inside the card or panel: what will happen, then Confirm or Cancel. */
function ConfirmRow({ message, confirmLabel, onConfirm, onCancel, busy }: { message: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void; busy?: boolean }) {
  const { t } = useTranslation();
  return (
    <div role="alertdialog" aria-label={message} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, background: 'var(--cth-coral-light)', color: 'var(--mc-danger-ink)' }}>
      <span style={{ fontSize: 'var(--mc-fs-small)', whiteSpace: 'pre-line', textAlign: 'start' }}>{message}</span>
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <PixelButton variant="secondary" size="sm" onClick={onCancel} disabled={busy}>{t('common.cancel')}</PixelButton>
        <PixelButton variant="destructive" size="sm" onClick={onConfirm} disabled={busy}>{confirmLabel}</PixelButton>
      </div>
    </div>
  );
}

function duration(t: TFn, sec: number): string {
  const d = Math.floor(sec / 86400);
  if (d >= 1) return t('machines.days', { count: d });
  const h = Math.floor(sec / 3600);
  if (h >= 1) return t('machines.hours', { count: h });
  return t('machines.minutes', { count: Math.max(1, Math.floor(sec / 60)) });
}

/* ---- maintenance panel ----------------------------------------------------------------------- */

type ActionReply = { ok: boolean; error?: string; result?: Record<string, unknown> };

async function act(machineId: string, action: MachineAction, opts?: Record<string, unknown>): Promise<ActionReply> {
  try { return await window.cth.machinesAction(machineId, action, opts); }
  catch (err) { return { ok: false, error: String((err as Error)?.message ?? err) }; }
}

function list(v: unknown): Array<Record<string, unknown>> {
  return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : v && typeof v === 'object' ? [v as Record<string, unknown>] : [];
}
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** How many items a script list holds (PowerShell sends one item as itself, none as null). */
const count = (v: unknown): number => (Array.isArray(v) ? v.length : v === null || v === undefined || v === '' ? 0 : 1);

function ActionPanel({ machine: m, kind, snap, onClose, onChanged }: { machine: Machine; kind: PanelKind; snap?: MachineSnapshot; onClose: () => void; onChanged: () => void }) {
  const { t } = useTranslation();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const title = `${t(`machines.actions.${kind}`)}: ${m.name}`;
  return (
    <div style={S.SCRIM} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} style={{ ...S.SHEET, width: 680 }} onClick={(e) => e.stopPropagation()}>
        <div style={S.SHEET_HEAD}>
          <h3 style={{ ...S.CARD_TITLE, flex: 1 }}>{title}</h3>
          <button type="button" onClick={onClose} aria-label={t('common.close')} style={S.LINK_BUTTON}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, overflow: 'auto' }}>
          {(kind === 'cleanTemp' || kind === 'cleanFolders') && <CleanPanel machine={m} action={kind} onChanged={onChanged} />}
          {kind === 'freeRam' && <FreeRamPanel machine={m} onChanged={onChanged} />}
          {kind === 'diskUsage' && <DiskPanel machine={m} snap={snap} />}
          {kind === 'custom' && <CustomPanel machine={m} onChanged={onChanged} />}
        </div>
      </div>
    </div>
  );
}

function ErrorLine({ text }: { text?: string }) {
  return text ? <div role="alert" style={{ fontSize: 'var(--mc-fs-small)', color: 'var(--mc-danger-ink)', overflowWrap: 'anywhere', textAlign: 'start' }}>{text}</div> : null;
}

function Hint({ children }: { children: ReactNode }) {
  return <p style={{ margin: 0, fontSize: 'var(--mc-fs-small)', color: 'var(--mc-text-2)', textAlign: 'start' }}>{children}</p>;
}

function CleanPanel({ machine: m, action, onChanged }: { machine: Machine; action: 'cleanTemp' | 'cleanFolders'; onChanged: () => void }) {
  const { t } = useTranslation();
  const [hours, setHours] = useState(24);
  const [preview, setPreview] = useState<ActionReply | null>(null);
  const [done, setDone] = useState<ActionReply | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const noFolders = action === 'cleanFolders' && m.cleanFolders.length === 0;

  const look = useCallback(async () => {
    if (noFolders) return;
    setBusy(true); setDone(null); setAsking(false);
    setPreview(await act(m.id, action, { dryRun: true, hours }));
    setBusy(false);
  }, [m.id, action, hours, noFolders]);
  useEffect(() => { void look(); }, [look]);

  const rows = list(preview?.result?.results);
  const files = rows.reduce((s, r) => s + n(r.files), 0);
  const bytes = rows.reduce((s, r) => s + n(r.bytes), 0);
  const run = async () => {
    setAsking(false); setBusy(true);
    const r = await act(m.id, action, { dryRun: false, hours });
    setDone(r); setBusy(false);
    onChanged();
  };
  const doneRows = list(done?.result?.results);

  return (
    <>
      <Hint>{action === 'cleanTemp' ? t('machines.clean.tempHint') : t('machines.clean.foldersHint')}</Hint>
      {noFolders && <Hint>{t('machines.clean.noFolders')}</Hint>}
      {!noFolders && (
        <>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--mc-fs-small)' }}>
            {t('machines.clean.olderThan')}
            <select value={hours} onChange={(e) => setHours(Number(e.target.value))} style={{ ...S.INPUT, width: 'auto' }}>
              {[1, 6, 24, 72, 168, 720].map((h) => <option key={h} value={h}>{h < 24 ? t('machines.hours', { count: h }) : t('machines.days', { count: h / 24 })}</option>)}
            </select>
          </label>
          {busy && <Hint>{t('machines.working')}</Hint>}
          {preview && !preview.ok && <ErrorLine text={preview.error} />}
          {preview?.ok && !done && (
            <>
              <FolderTable rows={rows} mode="preview" />
              {files > 0 ? (
                asking ? (
                  <ConfirmRow
                    message={t('machines.clean.confirm', { count: files, size: formatBytes(bytes), name: m.name })}
                    confirmLabel={t('machines.clean.delete')}
                    onConfirm={() => void run()}
                    onCancel={() => setAsking(false)}
                    busy={busy}
                  />
                ) : (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <PixelButton variant="destructive" size="sm" onClick={() => setAsking(true)} disabled={busy}>
                      {t('machines.clean.deleteN', { count: files, size: formatBytes(bytes) })}
                    </PixelButton>
                    <PixelButton variant="ghost" size="sm" onClick={() => void look()} disabled={busy}>{t('machines.refresh')}</PixelButton>
                  </div>
                )
              ) : <Hint>{t('machines.clean.nothing')}</Hint>}
            </>
          )}
          {done && (
            <>
              {!done.ok && <ErrorLine text={done.error} />}
              <FolderTable rows={doneRows} mode="done" />
              <PixelButton variant="ghost" size="sm" onClick={() => void look()} disabled={busy}>{t('machines.clean.again')}</PixelButton>
            </>
          )}
        </>
      )}
    </>
  );
}

function FolderTable({ rows, mode }: { rows: Array<Record<string, unknown>>; mode: 'preview' | 'done' }) {
  const { t } = useTranslation();
  return (
    <table style={TABLE}>
      <thead>
        <tr>
          <th style={TH}>{t('machines.clean.folder')}</th>
          <th style={{ ...TH, textAlign: 'end' }}>{mode === 'preview' ? t('machines.clean.oldFiles') : t('machines.clean.deleted')}</th>
          <th style={{ ...TH, textAlign: 'end' }}>{mode === 'preview' ? t('machines.clean.size') : t('machines.clean.freed')}</th>
          <th style={{ ...TH, textAlign: 'end' }}>{mode === 'preview' ? t('machines.clean.kept') : t('machines.clean.failed')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={String(r.folder)}>
            <td style={{ ...TD, direction: 'ltr', fontFamily: 'var(--mc-font-mono)', overflowWrap: 'anywhere' }}>
              {String(r.folder)}
              {r.exists === false ? ` (${t('machines.clean.missing')})` : ''}
              {r.partial === true ? ` (${t('machines.clean.partial')})` : ''}
            </td>
            <td style={{ ...TD, textAlign: 'end' }}>{mode === 'preview' ? n(r.files) : n(r.deleted)}</td>
            <td style={{ ...TD, textAlign: 'end' }}>{formatBytes(mode === 'preview' ? n(r.bytes) : n(r.freed))}</td>
            <td style={{ ...TD, textAlign: 'end' }}>{mode === 'preview' ? n(r.recent) : n(r.failed)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FreeRamPanel({ machine: m, onChanged }: { machine: Machine; onChanged: () => void }) {
  const { t } = useTranslation();
  const [procs, setProcs] = useState<ActionReply | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [asking, setAsking] = useState<'kill' | 'purge' | null>(null);
  const [busy, setBusy] = useState(false);
  const [killReply, setKillReply] = useState<ActionReply | null>(null);
  const [purgeReply, setPurgeReply] = useState<ActionReply | null>(null);
  const noFolders = m.folders.length === 0;

  const load = useCallback(async () => {
    if (noFolders) return;
    setBusy(true);
    const r = await act(m.id, 'procs');
    setProcs(r); setPicked([]); setBusy(false);
  }, [m.id, noFolders]);
  useEffect(() => { void load(); }, [load]);

  const rows = list(procs?.result?.procs);
  const kill = async () => {
    setAsking(null); setBusy(true);
    setKillReply(await act(m.id, 'kill', { pids: picked }));
    setBusy(false);
    onChanged();
    void load();
  };
  const purge = async () => {
    setAsking(null); setBusy(true);
    setPurgeReply(await act(m.id, 'purgeStandby'));
    setBusy(false);
    onChanged();
  };
  const toggle = (pid: number) => setPicked((p) => (p.includes(pid) ? p.filter((x) => x !== pid) : [...p, pid]));
  const pickedMem = rows.filter((r) => picked.includes(n(r.pid))).reduce((s, r) => s + n(r.mem), 0);

  return (
    <>
      <h4 style={H4}>{t('machines.ram.leftoversTitle')}</h4>
      <Hint>{t('machines.ram.leftoversHint', { user: procs?.result?.user ? String(procs.result.user) : t('machines.ram.theUser') })}</Hint>
      {noFolders ? <Hint>{t('machines.ram.noFolders')}</Hint> : (
        <>
          {busy && !procs && <Hint>{t('machines.working')}</Hint>}
          {procs && !procs.ok && <ErrorLine text={procs.error} />}
          {procs?.ok && rows.length === 0 && <Hint>{t('machines.ram.none')}</Hint>}
          {rows.length > 0 && (
            <table style={TABLE}>
              <thead>
                <tr>
                  <th style={TH} />
                  <th style={TH}>{t('machines.ram.process')}</th>
                  <th style={{ ...TH, textAlign: 'end' }}>{t('machines.ram.memory')}</th>
                  <th style={{ ...TH, textAlign: 'end' }}>{t('machines.ram.started')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const pid = n(r.pid);
                  return (
                    <tr key={pid}>
                      <td style={TD}><input type="checkbox" aria-label={`${String(r.name)} ${pid}`} checked={picked.includes(pid)} onChange={() => toggle(pid)} /></td>
                      <td style={{ ...TD, overflowWrap: 'anywhere' }} title={String(r.cmd ?? '')}>
                        <div>{String(r.name)} <span style={{ color: 'var(--mc-text-3)' }}>#{pid}</span></div>
                        <div dir="ltr" style={{ fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', color: 'var(--mc-text-3)', textAlign: 'start' }}>{String(r.cmd ?? '').slice(0, 160)}</div>
                      </td>
                      <td style={{ ...TD, textAlign: 'end' }}>{formatBytes(n(r.mem))}</td>
                      <td style={{ ...TD, textAlign: 'end', whiteSpace: 'nowrap' }}>{typeof r.started === 'string' && r.started ? new Date(r.started).toLocaleString() : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {asking === 'kill' ? (
            <ConfirmRow
              message={t('machines.ram.killConfirm', { count: picked.length, size: formatBytes(pickedMem), name: m.name })}
              confirmLabel={t('machines.ram.stop')}
              onConfirm={() => void kill()}
              onCancel={() => setAsking(null)}
              busy={busy}
            />
          ) : (
            <div style={{ display: 'flex', gap: 6 }}>
              <PixelButton variant="destructive" size="sm" disabled={busy || picked.length === 0} onClick={() => setAsking('kill')}>
                {t('machines.ram.stopN', { count: picked.length })}
              </PixelButton>
              <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => void load()}>{t('machines.refresh')}</PixelButton>
            </div>
          )}
          {killReply && (killReply.ok
            ? <Hint>{t('machines.ram.killed', { killed: count(killReply.result?.killed), refused: count(killReply.result?.refused) + count(killReply.result?.failed) })}</Hint>
            : <ErrorLine text={killReply.error} />)}
        </>
      )}

      <h4 style={H4}>{t('machines.ram.standbyTitle')}</h4>
      <Hint>{t('machines.ram.standbyHint')}</Hint>
      {asking === 'purge' ? (
        <ConfirmRow
          message={t('machines.ram.standbyConfirm', { name: m.name })}
          confirmLabel={t('machines.ram.standbyRun')}
          onConfirm={() => void purge()}
          onCancel={() => setAsking(null)}
          busy={busy}
        />
      ) : (
        <div><PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => setAsking('purge')}>{t('machines.ram.standbyRun')}</PixelButton></div>
      )}
      {purgeReply && (purgeReply.ok
        ? <Hint>{t('machines.ram.standbyDone', { before: formatBytes(n(purgeReply.result?.before)), after: formatBytes(n(purgeReply.result?.after)) })}</Hint>
        : <ErrorLine text={purgeReply.error} />)}
    </>
  );
}

function DiskPanel({ machine: m, snap }: { machine: Machine; snap?: MachineSnapshot }) {
  const { t } = useTranslation();
  const [reply, setReply] = useState<ActionReply | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!m.folders.length) return;
    setBusy(true);
    setReply(await act(m.id, 'diskUsage'));
    setBusy(false);
  }, [m.id, m.folders.length]);
  useEffect(() => { void load(); }, [load]);
  const results = list(reply?.result?.results);
  return (
    <>
      {snap?.online && snap.disks.map((d) => (
        <Meter key={d.name} label={d.label ? `${d.name} ${d.label}` : d.name} detail={t('machines.usedFree', { used: formatBytes(d.total - d.free), free: formatBytes(d.free), total: formatBytes(d.total) })} pct={usedPct(d.total, d.free)} value={`${usedPct(d.total, d.free)}%`} />
      ))}
      <h4 style={H4}>{t('machines.disk.foldersTitle')}</h4>
      {!m.folders.length && <Hint>{t('machines.disk.noFolders')}</Hint>}
      {busy && <Hint>{t('machines.disk.reading')}</Hint>}
      {reply && !reply.ok && <ErrorLine text={reply.error} />}
      {results.map((r) => {
        const kids = list(r.children);
        const total = kids.reduce((s, k) => s + n(k.bytes), 0);
        return (
          <section key={String(r.folder)} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div dir="ltr" style={{ fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-small)', textAlign: 'start' }}>
              {String(r.folder)} · {formatBytes(total)}{r.exists === false ? ` (${t('machines.clean.missing')})` : ''}{r.partial === true ? ` (${t('machines.clean.partial')})` : ''}
            </div>
            <table style={TABLE}>
              <tbody>
                {kids.map((k) => (
                  <tr key={String(k.name)}>
                    <td style={{ ...TD, direction: 'ltr', overflowWrap: 'anywhere' }}>{String(k.name)}{k.dir === true ? '\\' : ''}{k.link === true ? ` (${t('machines.disk.link')})` : ''}</td>
                    <td style={{ ...TD, width: '40%' }}>
                      <div style={{ height: 6, background: 'var(--cth-ink-100)' }}>
                        <span style={{ display: 'block', height: '100%', width: `${total ? Math.round((n(k.bytes) / total) * 100) : 0}%`, background: 'var(--cth-sky)' }} />
                      </div>
                    </td>
                    <td style={{ ...TD, textAlign: 'end', whiteSpace: 'nowrap' }}>{formatBytes(n(k.bytes))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      {m.folders.length > 0 && <div><PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => void load()}>{t('machines.refresh')}</PixelButton></div>}
    </>
  );
}

function CustomPanel({ machine: m, onChanged }: { machine: Machine; onChanged: () => void }) {
  const { t } = useTranslation();
  const [command, setCommand] = useState('');
  const [timeoutSec, setTimeoutSec] = useState(300);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ActionReply | null>(null);
  const run = async () => {
    setAsking(false); setBusy(true); setReply(null);
    setReply(await act(m.id, 'custom', { command, timeoutSec }));
    setBusy(false);
    onChanged();
  };
  return (
    <>
      <Hint>{m.os === 'windows' ? t('machines.custom.hintWindows') : t('machines.custom.hintLinux')}</Hint>
      <textarea
        value={command}
        onChange={(e) => setCommand(e.target.value)}
        rows={5}
        dir="ltr"
        aria-label={t('machines.custom.command')}
        placeholder={m.os === 'windows' ? 'Get-PSDrive -PSProvider FileSystem' : 'df -h'}
        style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)', resize: 'vertical', textAlign: 'start' }}
      />
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--mc-fs-small)' }}>
        {t('machines.custom.timeout')}
        <select value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} style={{ ...S.INPUT, width: 'auto' }}>
          {[30, 120, 300, 900, 1800, 3600].map((s) => <option key={s} value={s}>{s < 3600 ? t('machines.minutes', { count: Math.max(1, Math.round(s / 60)) }) : t('machines.hours', { count: 1 })}</option>)}
        </select>
      </label>
      {asking ? (
        <ConfirmRow
          message={t('machines.custom.confirm', { name: m.name, command: command.trim().slice(0, 400) })}
          confirmLabel={t('machines.custom.run')}
          onConfirm={() => void run()}
          onCancel={() => setAsking(false)}
          busy={busy}
        />
      ) : (
        <div><PixelButton variant="primary" size="sm" disabled={busy || !command.trim()} onClick={() => setAsking(true)}>{busy ? t('machines.working') : t('machines.custom.run')}</PixelButton></div>
      )}
      {reply && !reply.ok && <ErrorLine text={reply.error} />}
      {reply?.result && typeof reply.result.output === 'string' && (
        <pre dir="ltr" style={{ margin: 0, padding: 10, maxHeight: 360, overflow: 'auto', background: 'var(--mc-bg-stage)', fontFamily: 'var(--mc-font-mono)', fontSize: 'var(--mc-fs-meta)', whiteSpace: 'pre-wrap', textAlign: 'start' }}>
          {reply.result.output || t('machines.custom.noOutput')}
          {reply.result.code !== null && reply.result.code !== undefined ? `\n[exit ${String(reply.result.code)}]` : ''}
        </pre>
      )}
    </>
  );
}

/* ---- adding and editing a machine ------------------------------------------------------------ */

function MachineEditor({ machine, localOs, onClose, onSaved }: { machine: Machine | null; localOs: MachineOs; onClose: () => void; onSaved: (id: string) => void }) {
  const { t } = useTranslation();
  const local = machine?.kind === 'local';
  const [name, setName] = useState(machine?.name ?? '');
  const [host, setHost] = useState(machine?.host ?? '');
  const [port, setPort] = useState(machine?.port ? String(machine.port) : '');
  const [os, setOs] = useState<MachineOs>(machine?.os ?? (local ? localOs : 'windows'));
  const [notes, setNotes] = useState(machine?.notes ?? '');
  const [folders, setFolders] = useState((machine?.folders ?? []).join('\n'));
  const [cleanFolders, setCleanFolders] = useState((machine?.cleanFolders ?? []).join('\n'));
  const [autoRefresh, setAutoRefresh] = useState(machine?.autoRefresh ?? true);
  const [hosts, setHosts] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (local) return;
    void Promise.resolve(window.cth.machinesSshHosts()).then((h) => setHosts(Array.isArray(h) ? h : [])).catch(() => undefined);
  }, [local]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const dropped = useMemo(() => {
    const typed = (s: string) => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).length;
    return { folders: typed(folders), clean: typed(cleanFolders) };
  }, [folders, cleanFolders]);

  const save = async () => {
    if (!local && !host.trim()) { setNote(t('machines.editor.needHost')); return; }
    setBusy(true);
    try {
      const r = await window.cth.machinesSave({ id: machine?.id, name, host, port, os, notes, folders, cleanFolders, autoRefresh });
      if (!r.ok || !r.machine) { setNote(r.error ?? t('machines.editor.saveFailed')); return; }
      const kept = r.machine.folders.length + r.machine.cleanFolders.length;
      if (kept < dropped.folders + dropped.clean) {
        setNote(t('machines.editor.foldersDropped'));
        setFolders(r.machine.folders.join('\n'));
        setCleanFolders(r.machine.cleanFolders.join('\n'));
        return;
      }
      onSaved(r.machine.id);
    } catch {
      setNote(t('machines.editor.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const title = machine ? t('machines.editor.editTitle', { name: machine.name }) : t('machines.editor.newTitle');
  const pathPh = os === 'windows' ? 'E:\\work\\wt' : '/srv/work';
  return (
    <div style={S.SCRIM} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} style={S.SHEET} onClick={(e) => e.stopPropagation()}>
        <div style={S.SHEET_HEAD}>
          <h3 style={{ ...S.CARD_TITLE, flex: 1 }}>{title}</h3>
          <button type="button" onClick={onClose} aria-label={t('common.close')} style={S.LINK_BUTTON}>✕</button>
        </div>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, overflow: 'auto' }}>
          <label style={S.FIELD}>
            <span style={S.LABEL}>{t('machines.editor.name')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={local ? t('machines.thisPc') : 'srv'} style={S.INPUT} />
          </label>
          {!local && (
            <>
              <div style={{ display: 'flex', gap: 8 }}>
                <label style={{ ...S.FIELD, flex: 1 }}>
                  <span style={S.LABEL}>{t('machines.editor.host')}</span>
                  <input value={host} onChange={(e) => setHost(e.target.value)} list="mc-ssh-hosts" dir="ltr" placeholder="srv" style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)', textAlign: 'start' }} />
                  <datalist id="mc-ssh-hosts">{hosts.map((h) => <option key={h} value={h} />)}</datalist>
                </label>
                <label style={{ ...S.FIELD, width: 90 }}>
                  <span style={S.LABEL}>{t('machines.editor.port')}</span>
                  <input value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" dir="ltr" style={S.INPUT} />
                </label>
                <label style={{ ...S.FIELD, width: 130 }}>
                  <span style={S.LABEL}>{t('machines.editor.os')}</span>
                  <select value={os} onChange={(e) => setOs(e.target.value === 'linux' ? 'linux' : 'windows')} style={S.INPUT}>
                    <option value="windows">Windows</option>
                    <option value="linux">Linux</option>
                  </select>
                </label>
              </div>
              <Hint>{t('machines.editor.hostHint')}</Hint>
              {hosts.length > 0 && (
                <div style={CHIPS}>
                  {hosts.map((h) => (
                    <button key={h} type="button" onClick={() => { setHost(h); if (!name.trim()) setName(h); }} style={{ ...CHIP, cursor: 'pointer', border: 'none', fontFamily: 'var(--mc-font-mono)' }}>{h}</button>
                  ))}
                </div>
              )}
            </>
          )}
          <label style={S.FIELD}>
            <span style={S.LABEL}>{t('machines.editor.notes')}</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder={t('machines.editor.notesPh')} style={{ ...S.INPUT, resize: 'vertical' }} />
          </label>
          <label style={S.FIELD}>
            <span style={S.LABEL}>{t('machines.editor.folders')}</span>
            <textarea value={folders} onChange={(e) => setFolders(e.target.value)} rows={3} dir="ltr" placeholder={pathPh} style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)', resize: 'vertical', textAlign: 'start' }} />
            <Hint>{t('machines.editor.foldersHint')}</Hint>
          </label>
          <label style={S.FIELD}>
            <span style={S.LABEL}>{t('machines.editor.cleanFolders')}</span>
            <textarea value={cleanFolders} onChange={(e) => setCleanFolders(e.target.value)} rows={3} dir="ltr" placeholder={os === 'windows' ? 'C:\\work\\tmp' : '/srv/work/tmp'} style={{ ...S.INPUT, fontFamily: 'var(--mc-font-mono)', resize: 'vertical', textAlign: 'start' }} />
            <Hint>{t('machines.editor.cleanFoldersHint')}</Hint>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--mc-fs-small)' }}>
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
            {t('machines.editor.autoRefresh')}
          </label>
          <ErrorLine text={note} />
        </div>
        <div style={S.SHEET_FOOT}>
          <PixelButton variant="ghost" size="md" onClick={onClose}>{t('common.cancel')}</PixelButton>
          <PixelButton variant="primary" size="md" onClick={() => void save()} disabled={busy}>{t('common.save')}</PixelButton>
        </div>
      </div>
    </div>
  );
}

/* ---- styles (tokens only) -------------------------------------------------------------------- */

const GRID: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))', gap: 12, alignItems: 'stretch' };
const CARD: CSSProperties = { display: 'flex', flexDirection: 'column', minWidth: 0, background: 'var(--mc-bg-sheet)', boxShadow: 'var(--mc-elev-1)', color: 'var(--mc-text-1)' };
const CARD_BODY: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: 12, flex: 1, minWidth: 0 };
const META: CSSProperties = { margin: 0, fontSize: 'var(--mc-fs-caption)', color: 'var(--mc-text-3)', textAlign: 'start', overflowWrap: 'anywhere' };
const CHIPS: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6 };
const CHIP: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, paddingInline: 8, paddingBlock: 2, whiteSpace: 'nowrap',
  fontSize: 'var(--mc-fs-caption)', background: 'var(--mc-bg-stage)', boxShadow: 'var(--mc-elev-0)', color: 'var(--mc-text-2)'
};
const TABLE: CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 'var(--mc-fs-caption)' };
const TH: CSSProperties = { textAlign: 'start', fontWeight: 600, color: 'var(--mc-text-2)', padding: '4px 6px', borderBlockEnd: '1px solid var(--mc-divider)' };
const TD: CSSProperties = { padding: '4px 6px', borderBlockEnd: '1px solid var(--mc-divider)', color: 'var(--mc-text-1)', verticalAlign: 'top', textAlign: 'start' };
const H4: CSSProperties = { margin: 0, fontSize: 'var(--mc-fs-small)', fontWeight: 600, color: 'var(--mc-text-1)', textAlign: 'start' };
