import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { SpritePortrait } from './SpritePortrait';
import type { OfficeCharacterName } from '@/scene/office/castRoster';
import { MeetingSheet } from '@/shell/MeetingSheet';
import { isMissionLayout } from '@/inbox/useInbox';

interface Project { id: string; name: string; goal: string; cwd?: string; members: string[] }

/** The meeting room (owner, 2026-12-08): pick or make a project, choose its team (an agent may be on
 *  several), and start a meeting. The team walks to the boardroom and Eng. Sayed runs it: one short
 *  status from each member, minutes in the project's folder, a summary to you (shared/projects.ts). */
export function MeetingModal({ initialProjectId }: { initialProjectId?: string } = {}) {
  // The mission layout's overlay host draws this for 'meeting': there the room is the
  // 560px meeting sheet (blueprint 3.6), and projects are made on the projects view.
  const [mission] = useState(isMissionLayout);
  return mission ? <MeetingSheet initialProjectId={initialProjectId} /> : <ClassicMeetingModal initialProjectId={initialProjectId} />;
}

function ClassicMeetingModal({ initialProjectId }: { initialProjectId?: string }) {
  const { t } = useTranslation();
  const close = () => useStore.getState().setMeetingModalOpen(false);
  const agents = useStore((s) => s.agents);
  const team = useMemo(() => agents.filter((a) => !a.isGod && a.status !== 'ghost'), [agents]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sel, setSel] = useState<string>('new');
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [cwd, setCwd] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [agenda, setAgenda] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const load = async (pick?: string) => {
    const list = (await window.cth.projectsList().catch(() => [])) as Project[];
    setProjects(list);
    const wanted = initialProjectId && list.some((p) => p.id === initialProjectId) ? initialProjectId : undefined;
    const id = pick ?? wanted ?? (list[0]?.id ?? 'new');
    choose(id, list);
  };
  const choose = (id: string, list = projects) => {
    setSel(id);
    const p = list.find((x) => x.id === id);
    setName(p?.name ?? ''); setGoal(p?.goal ?? ''); setCwd(p?.cwd ?? ''); setMembers(p?.members ?? []);
    setNote('');
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));

  const save = async (): Promise<string | null> => {
    if (!name.trim()) { setNote(t('meeting.needName')); return null; }
    const r = await window.cth.projectsSave({ id: sel === 'new' ? undefined : sel, name, goal, cwd, members });
    if (!r.ok || !r.project) { setNote(r.error ?? 'error'); return null; }
    await load(r.project.id);
    return r.project.id;
  };

  const start = async () => {
    setBusy(true);
    try {
      const id = await save();
      if (!id) return;
      if (!members.length) { setNote(t('meeting.needTeam')); return; }
      const r = await window.cth.projectsMeeting(id, agenda);
      if (!r.ok || !r.meeting) { setNote(r.error ?? 'error'); return; }
      useStore.getState().setMeeting(r.meeting);
      close();
    } finally { setBusy(false); }
  };

  const remove = async () => {
    if (sel === 'new') return;
    await window.cth.projectsDelete(sel);
    await load();
  };

  const field: React.CSSProperties = {
    width: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: 14,
    background: 'var(--cth-cream-100)', border: 'none', boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-300)', color: 'var(--cth-ink-900)'
  };
  const label: React.CSSProperties = { fontSize: 12, color: 'var(--cth-ink-700)', marginBottom: 4, display: 'block' };

  return (
    <div onClick={close} style={{ position: 'fixed', inset: 0, background: 'rgba(26, 19, 32, 0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 500 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: 620, maxWidth: '94vw', maxHeight: '90vh', overflow: 'auto' }}>
        <PixelPanel variant="dialog" title={t('meeting.title')} noPadding>
          <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, color: 'var(--cth-ink-700)', lineHeight: '19px' }}>{t('meeting.introGod')}</div>

            <div>
              <span style={label}>{t('meeting.project')}</span>
              <select value={sel} onChange={(e) => choose(e.target.value)} style={field}>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.members.length})</option>)}
                <option value="new">{t('meeting.newProject')}</option>
              </select>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <div style={{ flex: 1 }}>
                <span style={label}>{t('meeting.name')}</span>
                <input value={name} onChange={(e) => setName(e.target.value)} style={field} />
              </div>
              <div style={{ flex: 1 }}>
                <span style={label}>{t('meeting.folder')}</span>
                <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="I:\\..." style={field} />
              </div>
            </div>
            <div>
              <span style={label}>{t('meeting.goal')}</span>
              <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={2} style={{ ...field, resize: 'vertical' }} />
            </div>

            <div>
              <span style={label}>{t('meeting.team', { count: members.length })}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {team.map((a) => {
                  const on = members.includes(a.id);
                  return (
                    <button key={a.id} onClick={() => toggle(a.id)} title={a.model ?? ''}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px 3px 3px', cursor: 'pointer',
                        border: 'none', fontSize: 13,
                        background: on ? 'var(--cth-mint-light, #cdeed8)' : 'var(--cth-cream-200)',
                        boxShadow: on ? 'inset 0 0 0 2px var(--cth-ink-700)' : 'inset 0 0 0 1px var(--cth-ink-200)',
                        color: 'var(--cth-ink-900)'
                      }}>
                      <SpritePortrait character={a.character as OfficeCharacterName} size={26} />
                      {a.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span style={label}>{t('meeting.agenda')}</span>
              <textarea value={agenda} onChange={(e) => setAgenda(e.target.value)} rows={3} placeholder={t('meeting.agendaHint')} style={{ ...field, resize: 'vertical' }} />
            </div>

            {note && <div style={{ fontSize: 13, color: 'var(--cth-coral-dark, #a3402e)' }}>{note}</div>}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <PixelButton variant="secondary" onClick={() => void save()} disabled={busy}>{t('meeting.saveTeam')}</PixelButton>
                {sel !== 'new' && <PixelButton variant="ghost" onClick={() => void remove()} disabled={busy}>{t('meeting.delete')}</PixelButton>}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <PixelButton variant="ghost" onClick={close}>{t('meeting.cancel')}</PixelButton>
                <PixelButton variant="primary" onClick={() => void start()} disabled={busy}>{t('meeting.start')}</PixelButton>
              </div>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
