import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tabs, tabPanelProps, type TabItem } from '@/components/ui/Tabs';
import { WorkersTab } from '@/components/WorkersTab';
import { useStore } from '@/store/store';
import { useRailProjects } from '@/shell/ProjectRail';
import { ProjectsView } from './ProjectsView';
import { EmployeesTable } from './fleet/EmployeesTable';
import { TriggersPanel } from './fleet/TriggersPanel';
import { ArchivedSection } from './fleet/ArchivedSection';
import { OPEN_FLEET_TAB_EVENT, isFleetTab, keepFleetTab, readFleetTab, type FleetTab } from './fleet/fleetTab';

const ID_BASE = 'mc-fleet';

/**
 * THE TEAM («الفريق», blueprint 3.7; the Fleet before the office cleanup):
 * everyone who works here and what they work on, in one view. Five tabs:
 * Employees (the dense table, with each agent's split across projects and the
 * contention badge), Projects (the project cards, their editor and the meeting
 * door; a view of its own before the office cleanup, audit F8), Temp workers,
 * Timers (triggers) and Archive. The last tab picked is kept for the session.
 */
export function FleetView() {
  const { t } = useTranslation();
  const [tab, setTabState] = useState<FleetTab>(readFleetTab);
  const setTab = (next: FleetTab) => {
    setTabState(next);
    keepFleetTab(next);
  };
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const next = (e as CustomEvent<unknown>).detail;
      if (isFleetTab(next)) setTabState(next);
    };
    window.addEventListener(OPEN_FLEET_TAB_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_FLEET_TAB_EVENT, onOpen);
  }, []);
  const agentCount = useStore((s) => s.agents.length);
  const archivedCount = useStore((s) => s.archivedAgents.length);
  const projectCount = useRailProjects().length;

  const items: TabItem<FleetTab>[] = [
    { key: 'employees', label: t('fleet.tabs.employees'), badge: <bdi>{agentCount}</bdi> },
    { key: 'projects', label: t('fleet.tabs.projects'), badge: projectCount > 0 ? <bdi>{projectCount}</bdi> : undefined },
    { key: 'workers', label: t('fleet.tabs.workers') },
    { key: 'triggers', label: t('fleet.tabs.triggers') },
    { key: 'archive', label: t('fleet.tabs.archive'), badge: archivedCount > 0 ? <bdi>{archivedCount}</bdi> : undefined }
  ];

  return (
    <div className="mc-view-fill" data-fleet-view="">
      <div style={{ flexShrink: 0, paddingInline: 12, paddingBlockStart: 8, borderBottom: '1px solid var(--mc-divider)' }}>
        <Tabs items={items} value={tab} onChange={setTab} label={t('fleet.tabsLabel')} idBase={ID_BASE} />
      </div>
      <div {...tabPanelProps(ID_BASE, tab)} className="mc-view-scroll" style={{ outline: 'none' }}>
        {tab === 'employees' && <EmployeesTable />}
        {tab === 'projects' && <ProjectsView />}
        {tab === 'workers' && <WorkersTab />}
        {tab === 'triggers' && <TriggersPanel />}
        {tab === 'archive' && (
          <div style={{ padding: 12 }}>
            <ArchivedSection standalone />
          </div>
        )}
      </div>
    </div>
  );
}
