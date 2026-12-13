import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { useTaskLedgerView, type HiveTask } from '@/store/taskLedger';
import { TaskDetail } from './TasksKanban';
import { InboxItem } from '@/inbox/InboxItem';
import { StopButton } from './StopControl';
import { ChangesButton } from './ChangesPanel';
import { isMissionLayout, useInbox } from '@/inbox/useInbox';

/**
 * App-wide host for the task detail: whoever calls store.openTaskDetail(id) —
 * a kanban card, the sticky note on an agent's strip card, a floor prop —
 * gets the SAME big overlay rendered over the office floor. While a detail is
 * open it listens to the shared ledger (store/taskLedger, read every 5s and
 * parsed there) so it stays fresh while the god edits cards; closed, it does
 * not hold the poll.
 */

const POLL_MS = 5000;

/** When the card started (its startedAt, else when it was made), for the Changes pane's base. */
function cardStart(task: HiveTask): number | undefined {
  const at = Date.parse(task.startedAt ?? task.createdAt);
  return Number.isFinite(at) ? at : undefined;
}

export function TaskDetailOverlay() {
  const taskDetailId = useStore((s) => s.taskDetailId);
  if (!taskDetailId) return null;
  return <OpenTaskDetail taskDetailId={taskDetailId} />;
}

function OpenTaskDetail({ taskDetailId }: { taskDetailId: string }) {
  const closeTaskDetail = useStore((s) => s.closeTaskDetail);
  const agents = useStore((s) => s.agents);
  const restorable = useStore((s) => s.restorableAgents);
  // parseTasks (in the ledger) NORMALIZES: the ledger is a hand-written file and
  // cards may lack dependsOn/priority/etc.; a raw card without dependsOn crashed
  // the detail once. TaskDetail only ever sees parsed cards.
  const { tasks, setTasks, resync } = useTaskLedgerView(POLL_MS);

  const task = tasks.find((t) => t.id === taskDetailId);
  if (!task) return null;

  const nameFor = (id?: string): string | undefined =>
    id ? (agents.find((a) => a.id === id)?.name ?? restorable.find((a) => a.id === id)?.name ?? id) : undefined;

  // Moving a card writes ONE field. Operate on the RAW ledger (the same pattern
  // as TasksKanban.dismissTask), never on the display-parsed state: parseTasks
  // NORMALIZES, so re-serializing it turns a hand-written `priority: "high"`
  // into the number 3 and grafts `dependsOn: []` onto a card that spells the key
  // `deps`. Those are real values, so they survive the merge in hive.writeTasks
  // and land on disk — a status change quietly rewriting the god's cards.
  const move = async (status: HiveTask['status']) => {
    const next = tasks.map((t) => (t.id === task.id ? { ...t, status } : t));
    setTasks(next); // optimistic
    try {
      const result = await window.cth.hivePatchTask(task.id, { status });
      // A failed patch leaves the file (and the shared ledger) as it was, so
      // the optimistic move would stay: drop it and re-read.
      if (!result.ok) void resync();
    } catch { void resync(); }
  };

  const assign = () => {
    // Route through the Command Center's dispatch box (which mails the god —
    // the human never writes into a worker's inbox directly).
    const st = useStore.getState();
    const god = st.agents.find((a) => a.isGod);
    if (god) st.select(god.id);
    const desc = task.description?.trim() ? task.description.trim() : '(no description)';
    st.requestDispatchSeed(`Task: ${task.title}\nContext: ${desc}\n`);
    st.requestCommandCenterTab('floor');
    closeTaskDetail();
  };

  return (
    <TaskDetail
      task={task}
      all={tasks}
      assigneeName={nameFor(task.assignee)}
      coderNames={task.coders?.map((id) => nameFor(id) ?? id)}
      onMove={(s) => void move(s)}
      onAssign={assign}
      onClose={closeTaskDetail}
      aside={(
        <>
          {/* Stop task (plan 2026-12-09 Phase 4): only while there is work to stop, or a stop to lift. */}
          {task.status !== 'done' && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBlockEnd: 8 }}>
              <StopButton target={{ kind: 'task', id: task.id, title: task.title }} />
            </div>
          )}
          {/* The Changes pane (ChangesPanel.tsx): the assignee's folder since the card started. */}
          {task.assignee && agents.some((a) => a.id === task.assignee) && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBlockEnd: 8 }}>
              <ChangesButton agentId={task.assignee} sinceMs={cardStart(task)} />
            </div>
          )}
          {isMissionLayout() ? <TaskInboxDock taskId={task.id} /> : null}
        </>
      )}
    />
  );
}

/**
 * Mission layout only (blueprint 3.5): the task's open question, answerable
 * where it is read, with the inbox's own row (InboxItem), inside the sheet
 * above its Q&A trail. Read from everything the inbox knows, so a snoozed or
 * archived question still shows here; nothing shows when the task asks nothing.
 */
function TaskInboxDock({ taskId }: { taskId: string }) {
  const { t } = useTranslation();
  const inbox = useInbox();
  const entry = inbox.all.find((e) => e.taskId === taskId && e.source.type === 'task');
  if (!entry) return null;
  return (
    <div className="mc-inbox-dock" role="region" aria-label={t('inbox.taskDock')}>
      <h3 className="mc-inbox-dock-head">{t('inbox.taskDock')}</h3>
      <InboxItem entry={entry} inbox={inbox} expanded standalone />
    </div>
  );
}
