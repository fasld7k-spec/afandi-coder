import { useState, useEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { agentModels, currentModels, modelWord, type HarnessConfig } from '@/store/config';
import { useStore } from '@/store/store';
import { WorktreesPanel } from './WorktreesPanel';
import { SetupPanel } from './SetupPanel';
import { PixelButton } from './PixelButton';
import { PixelPanel } from './PixelPanel';
import { Icon } from './Icon';
import { useIntegrityIssues } from './integrityIssues';
import { GraphicsSetting } from './GraphicsSetting';
import { CodexFoldersSection } from './CodexFoldersSection';
import { CodexMemorySwitches } from './settings/CodexMemorySwitches';
import { ResponseStyleSection } from './ResponseStyleSection';
import { AiEnginesSettings } from './AiEnginesSettings';
import { REALTIME_MODEL } from '@shared/realtimePricing';
import {
  isArabicTerminalEnabled,
  isArabicTerminalFollowingLanguage,
  setArabicTerminalEnabled
} from '@/terminal/arabicSetting';
import { notifyArabicTerminalChangeAll, notifyThemeChangeAll } from '@/components/terminalPool';
import { setAppTheme, useAppTheme, type AppTheme } from '@/design/theme';
import { normalizeSeason, type Season } from '@/design/season';
import { fmtNum, normalizeArabicSize, normalizeDensity, normalizeDigits, useDigits, type ArabicSize, type Density, type DigitsPref } from '@/design/digits';
import { OFFERED_LANGUAGES, setLanguage } from '@/i18n';
import { TASK_HYGIENE_DEFAULTS, TASK_HYGIENE_KEYS, resolveTaskHygiene, type TaskHygieneConfig, type TaskHygieneKey } from '@shared/taskHygiene';
import { settingsKit } from './settings/classicChrome';
import { createSettingsDraft } from './settings/draftStore';
import { InfoTip, SettingsFrameProvider } from './settings/SettingsFrame';
import { IntegrationsScreen } from './integrations/IntegrationsScreen';
import { guardedLeave } from './settings/leaveGuard';
import { editFor, keyTask, keyTaskId, type KeyBroker } from './settings/providerKeys';
import { RealtimeDevicePicker } from '@/realtime/DevicePicker';
import { McpDefaultsSettings } from './McpDefaultsSettings';
import { AgentMcpGrants } from './AgentMcpGrants';
import {
  CONNECTIONS_PARTS, CONNECTIONS_PART_LABEL_KEYS, SECTION_LABEL_KEYS, SHEET_SECTIONS,
  searchSettings, settingsPlace,
  type ConnectionsPart, type SettingsIndexEntry, type SettingsPlace, type SettingsSectionId
} from './settings/settingsIndex';
import { SettingSwitch } from './settings/SettingSwitch';
import { PhoneAlertsSection } from './settings/PhoneAlertsSection';
import { PrayerSection } from './settings/PrayerSection';
import { flashSettingsField, sheetKit } from './settings/sheetChrome';
import { ManagerModePicker } from '../shell/ManagerModeSwitch';
import { SavingsPicker } from '../shell/SavingsSwitch';
import { normalizeSavingsMode, type SavingsMode } from '@shared/savingsMode';
import { normalizeManagerMode, type ManagerMode } from '@shared/managerMode';
import { NotifySettings } from './settings/NotifySettings';
import { author } from '../../../../package.json';

export interface SettingsModalProps {
  config: HarnessConfig;
  onClose: () => void;
  /** Open straight to a section instead of General. Used by deep links from
   *  elsewhere in the UI — "set it now" beside a disabled Talk button lands on
   *  the tab that actually holds the field, rather than making the user hunt.
   *  A section id or a short alias of one (settingsIndex.ts). */
  initialSection?: Section | string;
  /** Deep link to one field (a settingsIndex field id): its section opens, and
   *  the row is scrolled to, focused and briefly outlined. */
  initialField?: string;
  /** Mission layout (blueprint 3.12): the fixed 1040x720 sheet with the
   *  section rail, its search box and the sticky "Unsaved changes: N" footer.
   *  The classic window (no longer reachable, deleted in a later release)
   *  leaves it off and gets the same seven sections. */
  sheet?: boolean;
  /** Changes on every new deep link into an already open sheet (the overlay's
   *  id), so the same field asked for twice is shown twice. */
  linkId?: string;
}

/** The write only broker, for the OpenAI key in Connections, Voice. */
const openAiBroker: KeyBroker = {
  set: (backend, key) => window.cth.providerKeySet({ backend, key }),
  clear: (backend) => window.cth.providerKeyClear(backend)
};

/** Clear every renderer-side persisted key so a relaunch starts truly empty. */
function clearLocalState(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('cth.')) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch { /* noop */ }
}

// One topic per section. Engines & Models ends with the tools this machine
// has for them; Connections holds Integrations, MCP and the voice as three
// parts; Office life holds prayer, sleep and wake, the season; Danger Zone is
// a red row at the bottom of Memory & Maintenance.
/* The section heading, the rule between sections, the inputs, the nav and the
   footer are all DEFINED ONCE, in settings/classicChrome.ts, so no tab looks
   subtly unlike its neighbours. */

/* The section ids, their order and their labels live in settings/settingsIndex.ts
   with the index of every field: seven sections since the office cleanup
   (2026-12-10, audit F10), the old ids kept as aliases (settingsPlace).
   Connections draws three parts as tabs: Integrations is a screen with its own
   draft and its own Save, so it never shares a pane with the other two. */
export type Section = SettingsSectionId;

type SettingsFormProps = SettingsModalProps & {
  /** The place to come back on after Undo. */
  startPlace?: SettingsPlace;
  onUndo: (place: SettingsPlace) => void;
};

/**
 * Settings. Undo throws the whole form away and draws it again from what is
 * on disk: every field re-seeds from `config` and the draft starts empty, so
 * no field can be missed by a hand-written "put it back".
 */
export function SettingsModal(props: SettingsModalProps) {
  const [generation, setGeneration] = useState(0);
  const [resume, setResume] = useState<SettingsPlace | undefined>(undefined);
  return (
    <SettingsForm
      key={generation}
      {...props}
      startPlace={resume}
      onUndo={(place) => { setResume(place); setGeneration((g) => g + 1); }}
    />
  );
}

function SettingsForm({ config, onClose, initialSection, initialField, sheet = false, linkId, startPlace, onUndo }: SettingsFormProps) {
  /* Every style below is read off the one Settings kit, destructured under
     the names the markup already used. */
  const {
    sectionHead, sectionHeadFlush, rule: sectionRule,
    input: fieldInputStyle, label: fieldLabelStyle,
    navColumn, navRow, pane, footer, panel, optionCard, chip,
    statusDot, warnTile, dangerHead, errorText
  } = settingsKit;
  const { t, i18n } = useTranslation();
  const godName = useStore((s) => s.agents.find((a) => a.isGod)?.name) ?? 'the orchestrator';
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const navSections = SHEET_SECTIONS;
  /** Where the sheet opened: an Undo comes back to the same section and part. */
  const [firstPlace] = useState<SettingsPlace>(() => startPlace ?? settingsPlace(initialSection, initialField));
  const [activeSection, setActiveSection] = useState<Section>(firstPlace.section);
  /** The part of Connections on show. */
  const [connPart, setConnPart] = useState<ConnectionsPart>(firstPlace.part ?? 'integrations');
  /** Integrations is on show: it has its own Save, so the footer's steps aside. */
  const integrationsShown = activeSection === 'Connections' && connPart === 'integrations';
  /** The one draft every section file stages into (settings/draftStore.ts). */
  const [draft] = useState(createSettingsDraft);
  useSyncExternalStore(draft.subscribe, draft.version);
  const digits = useDigits();

  // ─── Deep link to a field: scroll to it, focus it, outline it briefly ────
  /** The field still to be shown once its section has drawn. */
  const pendingField = useRef<string | undefined>(startPlace ? undefined : firstPlace.field);
  const [flashTick, setFlashTick] = useState(0);
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = pendingField.current;
    if (!field) return;
    // A row may draw a frame or two late (a section that reads its state
    // first), so try for a few frames before giving up.
    let tries = 0;
    let raf = 0;
    const attempt = (): void => {
      if (flashSettingsField(paneRef.current, field)) { pendingField.current = undefined; return; }
      if (++tries < 20) raf = window.requestAnimationFrame(attempt);
    };
    raf = window.requestAnimationFrame(attempt);
    return () => window.cancelAnimationFrame(raf);
  }, [activeSection, connPart, flashTick]);
  /** Show one place: its section and part (through the leave guard when that
   *  changes), then the row. A link to Connections without a part opens its
   *  first part, Integrations, as opening the section does. */
  const goToPlace = (place: SettingsPlace): void => {
    const part = place.part ?? 'integrations';
    const go = (): void => {
      setActiveSection(place.section);
      setConnPart(part);
      pendingField.current = place.field;
      setFlashTick((n) => n + 1);
    };
    if (place.section !== activeSection || part !== connPart) guardedLeave(go);
    else go();
  };
  // ─── Connections' part tabs: a click or the arrow keys (mirrored in RTL) ──
  const partTabs = useRef<Partial<Record<ConnectionsPart, HTMLButtonElement | null>>>({});
  const pickPart = (p: ConnectionsPart, focus = false): void => {
    const go = (): void => {
      setConnPart(p);
      if (focus) window.requestAnimationFrame(() => partTabs.current[p]?.focus());
    };
    if (p !== connPart) guardedLeave(go);
    else go();
  };
  const onPartKey = (e: ReactKeyboardEvent<HTMLElement>): void => {
    const i = CONNECTIONS_PARTS.indexOf(connPart);
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const n = CONNECTIONS_PARTS.length;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = rtl ? i - 1 : i + 1;
    else if (e.key === 'ArrowLeft') next = rtl ? i + 1 : i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next === null) return;
    e.preventDefault();
    pickPart(CONNECTIONS_PARTS[(next + n) % n], true);
  };
  // A new deep link into a sheet that is already open (the overlay's id moves).
  const firstLink = useRef(true);
  useEffect(() => {
    if (firstLink.current) { firstLink.current = false; return; }
    goToPlace(settingsPlace(initialSection, initialField));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkId]);

  // ─── The rail's search (sheet only) ──────────────────────────────────────
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const labelOf = (e: SettingsIndexEntry): string =>
    t(e.labelKey, { godName, god: godName });
  const sectionLabel = (s: Section): string => t(SECTION_LABEL_KEYS[s]);
  const results = useMemo(
    () => (query.trim() ? searchSettings(query, (e) => `${labelOf(e)} ${sectionLabel(e.section)}`) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, i18n.language, godName]
  );

  // Change-home flow: null until the user picks a new folder, then the sub-modal
  // confirms move-vs-fresh. Pre-selects 'move' (recommended - keeps the data).
  const [changeHome, setChangeHome] = useState<string | null>(null);
  const [changeMode, setChangeMode] = useState<'move' | 'fresh'>('move');
  /** config.json does not read: main has paused writes to it, so Save says why it waits (P7). */
  const settingsPaused = useIntegrityIssues().some((i) => (i.file.split(/[\\/]/).pop() ?? i.file) === 'config.json');
  const [changeBusy, setChangeBusy] = useState(false);
  const [changeErr, setChangeErr] = useState('');

  // Desktop notifications (founder batch 3 #2): staged on the page's one draft
  // like every other row, so a click lights Save instead of writing at once.
  const notificationsSaved = (config as HarnessConfig & { notifications?: boolean }).notifications === true;
  const notifications = draft.value<boolean>('notifications', notificationsSaved);
  const toggleNotifications = (): void => {
    const next = !notifications;
    if (next === notificationsSaved) draft.unstage(['notifications']);
    else draft.stage({ notifications: next });
  };

  // ─── v0.3.4 redesign: settings that were onboarding-trapped or UI-less ────
  const cfgX = config as HarnessConfig & {
    strongKeepalive?: boolean; audience?: string; autoMode?: boolean;
    defaultModel?: string; maxTurns?: number; semanticMemory?: boolean;
  };
  /**
   * ONE SAVE BUTTON.
   *
   * Settings used to persist three different ways: toggles wrote to disk the
   * instant you clicked them, some sections had their own Save, and a couple of
   * fields saved on blur. Nothing told you which kind you were looking at, so
   * "did that stick?" had no answer you could learn once and reuse.
   *
   * Now every setting that goes through `updateConfig` is STAGED here and
   * written by the footer Save, in a single call.
   *
   * API keys stay immediate, on purpose: they go to the write-only secret
   * broker, and nothing can read one back to diff it, so there is no staged
   * value to hold.
   */
  const [pending, setPending] = useState<Partial<HarnessConfig>>({});
  /** Auto-compact lives inside the missions array, so it is resolved at save
   *  time against the config on disk rather than staged as a whole array. */
  const [autoCompactPending, setAutoCompactPending] = useState<boolean | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveNote, setSaveNote] = useState('');
  /** The note is a failure (a partial save or a thrown write): the error colour, not the success one. */
  const [saveBad, setSaveBad] = useState(false);
  /** True once a control that USED to persist on click has been changed. Only
   *  those need the close guard: the text fields always needed a Save. */
  const stagedDirty = Object.keys(pending).length > 0 || autoCompactPending !== null;
  const stage = (patch: Partial<HarnessConfig>): void =>
    setPending((prev) => ({ ...prev, ...patch }));

  const [idleMinutes, setIdleMinutes] = useState(config.agentIdleMinutes ?? 60);
  // How long an idle voice session stays open before it closes; the spend cap stays the runaway guard.
  const [idleDisconnectMs, setIdleDisconnectMs] = useState<number>(config.realtimeIdleDisconnectMs ?? 180_000);
  const [keepAwake, setKeepAwake] = useState<boolean>(cfgX.strongKeepalive === true);
  const toggleKeepAwake = async () => {
    const next = !keepAwake;
    setKeepAwake(next);
    stage({ strongKeepalive: next } as Partial<HarnessConfig>);
  };
  // Skip the launch picker (#605, issue #595): default OFF, on the same draft,
  // so it takes effect on Save.
  const openLastHiveSaved = cfgX.openLastHiveOnLaunch === true;
  const openLastHive = draft.value<boolean>('openLastHiveOnLaunch', openLastHiveSaved);
  const toggleOpenLastHive = () => {
    const next = !openLastHive;
    if (next === openLastHiveSaved) draft.unstage(['openLastHiveOnLaunch']);
    else draft.stage({ openLastHiveOnLaunch: next });
  };
  // ─── Appearance (sheet, blueprint 3.12): staged on the same draft ─────────
  /** One config field on the draft: staged when it differs from disk, else unstaged. */
  const stageField = <V,>(key: string, saved: V, next: V): void => {
    if (Object.is(next, saved)) draft.unstage([key]);
    else draft.stage({ [key]: next });
  };
  const seasonSaved = normalizeSeason(config.seasonalTheme);
  const season = draft.value<Season>('seasonalTheme', seasonSaved);
  const densitySaved = normalizeDensity(config.density);
  const density = draft.value<Density>('density', densitySaved);
  const arabicSizeSaved = normalizeArabicSize(config.arabicSize);
  const arabicSize = draft.value<ArabicSize>('arabicSize', arabicSizeSaved);
  const digitsSaved = normalizeDigits(config.digits);
  const digitsPick = draft.value<DigitsPref>('digits', digitsSaved);
  // The theme is this window's (localStorage, design/theme.ts), not a config
  // field, so it is a draft TASK: Save flips it, tells the running terminals
  // and mirrors it into config.terminalTheme, exactly as the title bar does.
  const themeNow = useAppTheme();
  const [themePick, setThemePick] = useState<AppTheme>(themeNow);
  const chooseTheme = (next: AppTheme): void => {
    setThemePick(next);
    if (next === themeNow) {
      draft.setTask('appearance:theme', null);
      draft.unstage(['terminalTheme']);
      return;
    }
    // The config mirror rides in the one Save patch (one writer); the task
    // only flips this window's theme and tells the running terminals.
    draft.stage({ terminalTheme: next });
    draft.setTask('appearance:theme', async () => {
      setAppTheme(next);
      notifyThemeChangeAll(next);
    });
  };
  const themeShown: AppTheme = draft.hasTask('appearance:theme') ? themePick : themeNow;
  const [simpleMode, setSimpleMode] = useState<boolean>(cfgX.audience === 'non-technical');
  // Renderer-local, not part of HarnessConfig — it only changes how this window
  // paints pty output. Read once; the setter keeps localStorage in step.
  const [arabicTerminal, setArabicTerminal] = useState(isArabicTerminalEnabled);
  // Whether that value is the language's default or a choice the user made.
  // Shown as a note rather than a second control: the toggle already IS the
  // override, so the only thing missing is telling them which one they are
  // looking at. Re-read on every language change, because the default moves.
  const [arabicFollowsLanguage, setArabicFollowsLanguage] = useState(isArabicTerminalFollowingLanguage);
  useEffect(() => {
    // A staged switch is the person's pick: a language change does not move it.
    if (draft.hasTask('arabicTerminal')) return;
    setArabicTerminal(isArabicTerminalEnabled());
    setArabicFollowsLanguage(isArabicTerminalFollowingLanguage());
  }, [i18n.language]);
  // Staged on the draft like every other row (blueprint 3.12): Save switches
  // it and reaches the terminals that are already open.
  const toggleArabicTerminal = (): void => {
    const next = !arabicTerminal;
    setArabicTerminal(next);
    if (next === isArabicTerminalEnabled()) { draft.setTask('arabicTerminal', null); return; }
    draft.setTask('arabicTerminal', async () => {
      setArabicTerminalEnabled(next);
      setArabicFollowsLanguage(false);
      // Reach the terminals that are already open, the same way a language
      // switch does.
      notifyArabicTerminalChangeAll();
    });
  };
  const toggleSimpleMode = async () => {
    const next = !simpleMode;
    setSimpleMode(next);
    stage({ audience: next ? 'non-technical' : 'technical' } as Partial<HarnessConfig>);
  };
  const [autoModeOn, setAutoModeOn] = useState<boolean>(cfgX.autoMode !== false);
  /** Ask first or autonomous: set from the chip picked, never flipped. */
  const chooseAutoMode = (next: boolean): void => {
    setAutoModeOn(next);
    stage({ autoMode: next } as Partial<HarnessConfig>);
  };
  // Default OFF, so an absent value must read as off. Note this is `=== true`,
  // the mirror image of autoMode's `!== false` above, because the two defaults
  // are opposite.
  const [orchSpawnOn, setOrchSpawnOn] = useState<boolean>(cfgX.orchestratorMaySpawn !== false);
  const toggleOrchSpawn = async () => {
    const next = !orchSpawnOn;
    setOrchSpawnOn(next);
    stage({ orchestratorMaySpawn: next } as Partial<HarnessConfig>);
  };
  // Lasting agents have their own switch (god's call 1): default OFF, so `=== true`.
  const [orchLastingOn, setOrchLastingOn] = useState<boolean>(cfgX.orchestratorMayAddLasting === true);
  const toggleOrchLasting = async () => {
    const next = !orchLastingOn;
    setOrchLastingOn(next);
    stage({ orchestratorMayAddLasting: next } as Partial<HarnessConfig>);
  };
  // Auto-allow project .codex folders inside the office's own folders: default OFF, so `=== true`.
  const [codexAutoOn, setCodexAutoOn] = useState<boolean>(config.autoAllowCodexFolders === true);
  const toggleCodexAuto = (): void => {
    const next = !codexAutoOn;
    setCodexAutoOn(next);
    stage({ autoAllowCodexFolders: next } as Partial<HarnessConfig>);
  };
  // Wider access and browser for everyone: default OFF, so `=== true`. Staged
  // like the rows above; each agent picks them up at its next start.
  const [fullAccessOn, setFullAccessOn] = useState<boolean>(cfgX.agentFullAccess === true);
  const toggleFullAccess = (): void => {
    const next = !fullAccessOn;
    setFullAccessOn(next);
    stage({ agentFullAccess: next } as Partial<HarnessConfig>);
  };
  const [browserAllOn, setBrowserAllOn] = useState<boolean>(cfgX.agentsGetBrowser === true);
  const toggleBrowserAll = (): void => {
    const next = !browserAllOn;
    setBrowserAllOn(next);
    stage({ agentsGetBrowser: next } as Partial<HarnessConfig>);
  };
  // The office gateway (2026-12-11): Claude Code sessions on this computer may send the team requests. On unless false.
  const [gatewayOn, setGatewayOn] = useState<boolean>(cfgX.gatewayOn !== false);
  const toggleGateway = (): void => {
    const next = !gatewayOn;
    setGatewayOn(next);
    stage({ gatewayOn: next } as Partial<HarnessConfig>);
  };
  // The manager's mode (plan 2026-12-09 phase 4), staged like the rows above.
  // The caps a higher mode suggests are staged only by the Apply the owner
  // clicks (ManagerModePicker), never by the mode itself.
  const [managerModeSel, setManagerModeSel] = useState<ManagerMode>(normalizeManagerMode(cfgX.managerMode));
  const chooseManagerMode = (next: ManagerMode): void => {
    setManagerModeSel(next);
    stage({ managerMode: next } as Partial<HarnessConfig>);
  };
  // Savings mode (shared/savingsMode.ts): staged like the manager mode.
  const [savingsSel, setSavingsSel] = useState<SavingsMode>(normalizeSavingsMode(cfgX.savingsMode));
  const chooseSavings = (next: SavingsMode): void => {
    setSavingsSel(next);
    stage({ savingsMode: next } as Partial<HarnessConfig>);
  };
  const [defaultModelSel, setDefaultModelSel] = useState<string>(cfgX.defaultModel ?? 'claude-opus-5-5');
  const saveDefaultModel = (id: string): void => {
    setDefaultModelSel(id);
    stage({ defaultModel: id } as Partial<HarnessConfig>);
  };
  const [maxTurnsVal, setMaxTurnsVal] = useState<string>(cfgX.maxTurns != null ? String(cfgX.maxTurns) : '');
  const maxTurnsPatch = (): Partial<HarnessConfig> => {
    const n = maxTurnsVal.trim() === '' ? undefined : Number(maxTurnsVal);
    return { maxTurns: Number.isFinite(n as number) && (n as number) > 0 ? Math.round(n as number) : undefined } as Partial<HarnessConfig>;
  };
  const [semMemOn, setSemMemOn] = useState<boolean>(cfgX.semanticMemory !== false);
  const toggleSemMem = async () => {
    const next = !semMemOn;
    setSemMemOn(next);
    stage({ semanticMemory: next } as Partial<HarnessConfig>);
  };
  // The engine's model, its state and the index folder live HERE and nowhere else.
  const [embedModel, setEmbedModel] = useState<'minilm' | 'embeddinggemma'>(config.embeddingModel === 'embeddinggemma' ? 'embeddinggemma' : 'minilm');
  const saveEmbedModel = (m: 'minilm' | 'embeddinggemma'): void => {
    setEmbedModel(m);
    stage({ embeddingModel: m } as Partial<HarnessConfig>);
  };
  const [memStatus, setMemStatus] = useState<{ available: boolean; initialized: boolean; palacePath: string | null } | null>(null);
  useEffect(() => {
    let alive = true;
    window.cth.memoryStatus().then((s) => { if (alive) setMemStatus(s); }).catch(() => undefined);
    return () => { alive = false; };
  }, [semMemOn]);
  const memFolder = memStatus?.palacePath ?? null;
  const memState = !memStatus ? '' : !memStatus.available ? t('memoryPanel.notSetUp') : !semMemOn ? '' : memStatus.initialized ? t('memoryPanel.onReady') : t('memoryPanel.onGettingReady');

  // --- circuit-breaker config (Lane A #6 canonical fields, widened view) ---
  // Drives Jim's real breaker: the output token velocity ceiling
  // (circuitBreaker.tokenVelocityPerMin) and the breaker's own switches. The
  // floor token budget (costCapTokens) was removed on 16 Oct 2026: the token
  // limits per period are the budget, set on the orchestrator's Budget and
  // breaker tab and in each agent's side panel.
  type BreakerCfgView = HarnessConfig & {
    circuitBreaker?: { tokenVelocityPerMin?: number; enabled?: boolean; hardStop?: boolean; repeatedToolLimit?: number; errorStormLimit?: number };
  };
  const breakerCfg = config as BreakerCfgView;
  const [velocityCeiling, setVelocityCeiling] = useState(breakerCfg.circuitBreaker?.tokenVelocityPerMin != null ? String(breakerCfg.circuitBreaker.tokenVelocityPerMin) : '');
  // v0.3.4: the four previously UI-less breaker fields get controls.
  const [brkEnabled, setBrkEnabled] = useState<boolean>(breakerCfg.circuitBreaker?.enabled !== false);
  const [brkHardStop, setBrkHardStop] = useState<boolean>(breakerCfg.circuitBreaker?.hardStop === true);
  const [brkRepeated, setBrkRepeated] = useState(breakerCfg.circuitBreaker?.repeatedToolLimit != null ? String(breakerCfg.circuitBreaker.repeatedToolLimit) : '');
  const [brkErrStorm, setBrkErrStorm] = useState(breakerCfg.circuitBreaker?.errorStormLimit != null ? String(breakerCfg.circuitBreaker.errorStormLimit) : '');
  const budgetPatch = (): Partial<HarnessConfig> => {
    const vel = velocityCeiling.trim() === '' ? undefined : Number(velocityCeiling);
    const rep = brkRepeated.trim() === '' ? undefined : Number(brkRepeated);
    const storm = brkErrStorm.trim() === '' ? undefined : Number(brkErrStorm);
    return {
      circuitBreaker: {
        ...(breakerCfg.circuitBreaker ?? {}),
        enabled: brkEnabled,
        hardStop: brkHardStop,
        tokenVelocityPerMin: Number.isFinite(vel as number) ? (vel as number) : undefined,
        repeatedToolLimit: Number.isFinite(rep as number) ? Math.round(rep as number) : undefined,
        errorStormLimit: Number.isFinite(storm as number) ? Math.round(storm as number) : undefined
      }
    } as Partial<HarnessConfig>;
  };
  // --- hygiene thresholds (0.4.9 W-A): five numbers under Manager & Budgets ---
  // Each row stages its value on blur; the footer Save commits the staged
  // patch through updateConfig like every other setting here (one writer).
  // Only finite positive numbers are written: a blank or a 0 is not a request
  // to archive everything, and it reads as the default again.
  const hygieneCfg = resolveTaskHygiene(config.taskHygiene);
  const [hygiene, setHygiene] = useState<Record<TaskHygieneKey, string>>(() => {
    const out = {} as Record<TaskHygieneKey, string>;
    for (const k of TASK_HYGIENE_KEYS) out[k] = String(hygieneCfg[k]);
    return out;
  });
  // Ticket keys (0.5.3): the prefix new cards get. Blank = keep the current one.
  const [ticketPrefix, setTicketPrefix] = useState<string>(config.ticketPrefix ?? '');
  const [ticketPrefixNow, setTicketPrefixNow] = useState<string>('');
  useEffect(() => { void window.cth.hiveTicketPrefix?.().then((p) => setTicketPrefixNow(typeof p === 'string' ? p : '')).catch(() => undefined); }, []);
  const ticketPrefixValid = ticketPrefix === '' || /^[A-Z][A-Z0-9]{2}$/.test(ticketPrefix);
  const hygienePatch = (): Partial<TaskHygieneConfig> => {
    const out: Partial<TaskHygieneConfig> = {};
    for (const k of TASK_HYGIENE_KEYS) {
      const n = Number(hygiene[k]);
      if (hygiene[k].trim() !== '' && Number.isFinite(n) && n > 0) out[k] = Math.round(n);
    }
    return out;
  };
  /** The one writer. Commits what the form currently shows, in a single
   *  updateConfig, so a half-applied save is not a state the app can reach. */
  /* The typed fields (max turns, the budget and breaker numbers) are read into
     every save rather than staged, so they count as changed when what they
     would write differs from what they wrote last. Save is enabled only when
     something, here or in a section's draft, is actually different. */
  const formPatchKey = JSON.stringify({ ...maxTurnsPatch(), ...budgetPatch() });
  const formBase = useRef(formPatchKey);
  const dirty = stagedDirty || draft.dirty() || formPatchKey !== formBase.current;
  const saveAll = async (): Promise<void> => {
    setSaveBusy(true); setSaveNote(''); setSaveBad(false);
    try {
      const base: Partial<HarnessConfig> = {
        ...maxTurnsPatch(),
        ...budgetPatch(),
        ...pending
      };
      if (autoCompactPending !== null) {
        // The context trigger's compact half, saved the way Automations saves it (triggers:setContext re-arms
        // its timer). Read first, so the rest of the rule is what is stored now, not this window's copy.
        const trigger = await window.cth.getContextTrigger();
        await window.cth.setContextTrigger({ ...trigger, compact: { ...trigger.compact, enabled: autoCompactPending } });
      }
      // One write: this form's patch with every section's staged fields on
      // top, then the sections' tasks (keys, connections) in order.
      const result = await draft.commit(base, (patch) => window.cth.updateConfig(patch));
      if (result.errors.some((e) => e.id === 'config')) throw new Error(result.errors[0].message);
      setPending({});
      setAutoCompactPending(null);
      formBase.current = formPatchKey;
      if (!result.ok) { setSaveBad(true); setSaveNote(t('settings.frame.partlySaved', { error: result.errors[0].message })); return; }
      setSaveNote(t('settings.saved'));
      setTimeout(() => setSaveNote(''), 1800);
    } catch (e) {
      setSaveBad(true);
      setSaveNote(e instanceof Error ? e.message : String(e));
    } finally { setSaveBusy(false); }
  };

  /** Closing with staged changes used to be impossible, because everything wrote
   *  on click. Now it is, so say so rather than dropping the edit silently. */
  const requestClose = (): void => {
    // Integrations holds its own draft and asks about it first (leaveGuard).
    guardedLeave(() => {
      if (dirty && !window.confirm(t('settings.unsavedWarning'))) return;
      draft.reset();
      onClose();
    });
  };

  /** How many changes Save would write ("Unsaved changes: N"): each staged
   *  field and task, plus each typed number that differs from the last save. */
  const typedChanges = ((): number => {
    if (formPatchKey === formBase.current) return 0;
    try {
      const was = JSON.parse(formBase.current) as Record<string, unknown>;
      const now = JSON.parse(formPatchKey) as Record<string, unknown>;
      const differ = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);
      let n = 0;
      for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
        const a = was[k];
        const b = now[k];
        if (a && b && typeof a === 'object' && typeof b === 'object') {
          const ao = a as Record<string, unknown>;
          const bo = b as Record<string, unknown>;
          for (const kk of new Set([...Object.keys(ao), ...Object.keys(bo)])) if (differ(ao[kk], bo[kk])) n += 1;
        } else if (differ(a, b)) n += 1;
      }
      return Math.max(n, 1);
    } catch { return 1; }
  })();
  const changeCount = Object.keys(pending).length + (autoCompactPending !== null ? 1 : 0)
    + Object.keys(draft.patch()).length + draft.taskIds().length + typedChanges;

  /** Put every field back to what is on disk (sheet footer). */
  const undoAll = (): void => {
    draft.reset();
    onUndo({ section: activeSection, ...(activeSection === 'Connections' ? { part: connPart } : {}) });
  };

  /* Ctrl+S saves; Esc leaves through the same door as Close (guardedLeave,
     then the unsaved-changes question). Capture phase, so the mission
     shell's own Esc (OverlayHost, which closes the top overlay) sees the key
     already taken. A newer listener each render, read through a ref. */
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  onKeyRef.current = (e: KeyboardEvent): void => {
    if (e.defaultPrevented) return;
    if (sheet) {
      // Something opened above the sheet (the palette, a confirm) owns the keys.
      const top = useStore.getState().nav.overlays.at(-1);
      if (top && top.kind !== 'settings') return;
    }
    if (e.target instanceof Element && e.target.closest('.xterm')) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      if (!changeHome && !confirming && !integrationsShown && dirty && !saveBusy && !settingsPaused) void saveAll();
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (searchRef.current && e.target === searchRef.current && query) { setQuery(''); return; }
    if (changeHome) { if (!changeBusy) { setChangeHome(null); setChangeErr(''); } return; }
    if (confirming) { if (!busy) setConfirming(false); return; }
    requestClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => onKeyRef.current(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  /* The sheet is modal (sheet only): focus moves in on open (the rail search,
     unless a deep link is about to focus its field), Tab stays inside, and on
     close focus goes back to whatever opened it, as the palette does. */
  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sheet) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!pendingField.current) {
      if (searchRef.current) searchRef.current.focus();
      else sheetRef.current?.focus();
    }
    const onTab = (e: KeyboardEvent): void => {
      const box = sheetRef.current;
      if (e.key !== 'Tab' || !box) return;
      const top = useStore.getState().nav.overlays.at(-1);
      if (top && top.kind !== 'settings') return;
      const focusables = Array.from(box.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) { e.preventDefault(); box.focus(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const at = document.activeElement;
      const inside = at instanceof Node && box.contains(at);
      if (!inside) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
      if (e.shiftKey && (at === first || at === box)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onTab);
    return () => {
      window.removeEventListener('keydown', onTab);
      // Back to the opener, unless the person has already moved on elsewhere.
      const now = document.activeElement;
      const lost = !now || now === document.body || (sheetRef.current?.contains(now) ?? false);
      if (lost && opener && opener.isConnected && opener !== document.body) {
        try { opener.focus(); } catch { /* gone */ }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet]);

  const ticketPrefixField = (
    <label data-setting-field="ticketPrefix" style={{ display: 'flex', flexDirection: 'column', gap: 4, ...fieldLabelStyle }}>
      {t('settings.autonomy.ticketPrefix')}
      <input
        type="text" maxLength={3} value={ticketPrefix} data-ticket-prefix
        onChange={(e) => setTicketPrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
        onBlur={() => { if (ticketPrefixValid) stage({ ticketPrefix: ticketPrefix || undefined }); }}
        placeholder={ticketPrefixNow || 'V53'}
        aria-invalid={!ticketPrefixValid}
        style={{ ...fieldInputStyle, width: 140, fontFamily: 'var(--cth-font-mono)', ...(ticketPrefixValid ? {} : { borderColor: 'var(--cth-coral)' }) }}
      />
      <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('settings.autonomy.ticketPrefixHint', { example: `${ticketPrefix.length === 3 && ticketPrefixValid ? ticketPrefix : ticketPrefixNow || 'V53'}-299` })}</span>
    </label>
  );

  // ─── Knowledge Graph (enterprise multimodal context for agents) ───────────
  const [kgEnabled, setKgEnabled] = useState<boolean>(
    (config as HarnessConfig & { knowledgeGraph?: { enabled?: boolean } }).knowledgeGraph?.enabled === true
  );
  const [kgDocCount, setKgDocCount] = useState(0);
  const [kgBusy, setKgBusy] = useState(false);
  const [kgNote, setKgNote] = useState('');

  const refreshKgStatus = async () => {
    try { const s = await window.cth.kgStatus(); setKgDocCount(s.docCount); }
    catch { /* status unavailable */ }
  };

  const toggleKg = async () => {
    const next = !kgEnabled;
    setKgEnabled(next);
    try {
      stage({ knowledgeGraph: { enabled: next } });
      if (next) await refreshKgStatus();
    } catch { setKgEnabled(!next); }
  };

  const addKgFiles = async () => {
    setKgBusy(true); setKgNote('');
    try {
      const res = await window.cth.kgAddFiles();
      if (!res.ok) { setKgNote(res.error === 'cancelled' ? '' : (res.error ?? 'failed')); return; }
      const added = res.results.filter((r) => r.ok).length;
      const failed = res.results.length - added;
      setKgNote(`added ${added} document${added === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''}`);
      await refreshKgStatus();
    } catch (e) { setKgNote(e instanceof Error ? e.message : String(e)); }
    finally { setKgBusy(false); }
  };

  // ─── Scheduled auto-compact — the context trigger's compact half (contextTrigger.compact.enabled).
  // The compact-maintenance mission is retired into it at every start (main/index.ts, maint-1), so the
  // trigger is the single source of truth: Automations edits the same field, and this is a General-section
  // shortcut to it. On by default (DEFAULT_CONTEXT_TRIGGER, shared/triggers.ts).
  const [autoCompactOn, setAutoCompactOn] = useState<boolean>(config.contextTrigger?.compact?.enabled === true);
  const toggleAutoCompact = async () => {
    const next = !autoCompactOn;
    setAutoCompactOn(next);
    setAutoCompactPending(next);
  };

  // ORCHESTRATOR'S VOICE (founder batch 3): the section is only the OpenAI key
  // Talk needs. The key is the same broker slot the OpenAI key of Integrations
  // writes (apikey:openai) through the same task (key:openai); the footer Save
  // stores it.
  const hasOpenAiKey = useStore((s) => s.hasOpenAiKey);
  const setHasOpenAiKey = useStore((s) => s.setHasOpenAiKey);
  const [openAiVoiceKey, setOpenAiVoiceKey] = useState('');
  const typeOpenAiVoiceKey = (text: string): void => {
    setOpenAiVoiceKey(text);
    const edit = editFor(text);
    draft.setTask(keyTaskId('openai'), edit ? keyTask('openai', edit, openAiBroker, (has) => { setHasOpenAiKey(has); setOpenAiVoiceKey(''); }) : null);
  };


  // Re-seed every editable field from the on-disk config when the modal opens.
  // App's `config` prop is loaded once and never refreshed after a save, so
  // without this the saved budget / velocity values show blank on reopen.
  useEffect(() => {
    let alive = true;
    window.cth.getConfig().then((c) => {
      if (!alive) return;
      const cc = c as BreakerCfgView;
      setVelocityCeiling(cc.circuitBreaker?.tokenVelocityPerMin != null ? String(cc.circuitBreaker.tokenVelocityPerMin) : '');
      const kgOn = (cc as { knowledgeGraph?: { enabled?: boolean } }).knowledgeGraph?.enabled === true;
      setKgEnabled(kgOn);
    }).catch(() => { /* keep prop-seeded values */ });
    window.cth.kgStatus().then((s) => { if (alive) setKgDocCount(s.docCount); })
      .catch(() => { /* status unavailable */ });
    return () => { alive = false; };
  }, []);


  const reset = async () => {
    setBusy(true);
    clearLocalState();
    // Wipes hive + palace, resets config, and relaunches into onboarding.
    // The app exits, so this never resolves - no need to clear `busy`.
    await window.cth.resetAll();
  };

  // --- Change home folder ---
  /** Pick a new folder, then open the move-vs-fresh sub-modal. */
  const pickNewHome = async () => {
    setChangeErr('');
    const res = await window.cth.chooseFolder();
    if (!res.ok) return; // cancelled - no-op
    setChangeMode('move'); // recommended default
    setChangeHome(res.path);
  };

  /** Apply the home-folder change. On success the app relaunches (never resolves);
   *  on failure we surface the error and the existing home keeps running. */
  const applyChangeHome = async () => {
    if (!changeHome) return;
    setChangeBusy(true); setChangeErr('');
    // Moving copies the hive (incl. its .git) + palace, so the new home owns the
    // same renderer-side roster - keep localStorage. A 'fresh' home starts empty,
    // so clear the renderer cache to match.
    try {
      if (changeMode === 'fresh') clearLocalState();
      const res = await window.cth.changeHome(changeHome, changeMode);
      if (!res.ok) { setChangeErr(res.error ?? 'Could not change the home folder.'); setChangeBusy(false); }
      // ok === true never returns (the process relaunches).
    } catch (e) {
      setChangeErr(e instanceof Error ? e.message : String(e));
      setChangeBusy(false);
    }
  };

  const modalTitle = changeHome
    ? t('settings.changeHomeTitle')
    : confirming
      ? t('settings.resetTitle')
      : t('settings.title');

  /** One on/off row: its title, a line under it, the switch that shows the
   *  state (office cleanup 2026-12-10: no more «تشغيل / إيقاف» buttons). */
  const switchRow = (field: string, title: string, desc: ReactNode, on: boolean, onChange: (next: boolean) => void, extra?: ReactNode, disabled?: boolean): ReactNode => (
    <div data-setting-field={field} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>{title}</span>
        {desc && <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>{desc}</span>}
        {extra}
      </div>
      <SettingSwitch on={on} onChange={onChange} label={title} disabled={disabled} />
    </div>
  );

  const body = (
    <SettingsFrameProvider draft={draft}>
          {/* === Change home sub-modal === */}
          {changeHome ? (
            <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('settings.changeHome.newHome')}</span>
                <code style={{
                  fontFamily: 'var(--cth-font-mono, monospace)', fontSize: 12,
                  color: 'var(--cth-ink-900)', wordBreak: 'break-all'
                }}>{changeHome}</code>
              </div>

              {/* Move vs. fresh - two selectable option rows; move is preselected. */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {([
                  ['move', t('settings.changeHome.moveTitle'), t('settings.changeHome.moveDesc')],
                  ['fresh', t('settings.changeHome.freshTitle'), t('settings.changeHome.freshDesc')]
                ] as const).map(([value, title, desc]) => {
                  const selected = changeMode === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setChangeMode(value)}
                      disabled={changeBusy}
                      style={{ ...optionCard(selected), cursor: changeBusy ? 'default' : 'pointer' }}
                    >
                      <span style={{
                        fontSize: 13, lineHeight: '20px',
                        color: 'var(--cth-ink-900)', fontWeight: selected ? 700 : 400
                      }}>
                        {selected ? '◉ ' : '○ '}{title}
                      </span>
                      <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>{desc}</span>
                    </button>
                  );
                })}
              </div>

              {changeErr && (
                <div style={errorText}>{changeErr}</div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <PixelButton variant="secondary" onClick={() => { setChangeHome(null); setChangeErr(''); }} disabled={changeBusy}>
                  {t('common.cancel')}
                </PixelButton>
                <PixelButton variant="primary" onClick={applyChangeHome} disabled={changeBusy}>
                  {changeBusy ? t('settings.apply') : (changeMode === 'move' ? t('settings.moveAndRestart') : t('settings.switchAndRestart'))}
                </PixelButton>
              </div>
            </div>

          /* === Reset confirmation screen === */
          ) : confirming ? (
            <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <div style={warnTile}>
                  <Icon name="bell" />
                </div>
                <div style={{ flex: 1, fontSize: 15, lineHeight: '22px', color: 'var(--cth-ink-700)' }}>
                  {t('settings.resetConfirm.body', { godName })}
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <PixelButton variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
                  {t('common.cancel')}
                </PixelButton>
                <PixelButton variant="destructive" onClick={reset} disabled={busy}>
                  {busy ? t('settings.resetting') : t('settings.eraseEverything')}
                </PixelButton>
              </div>
            </div>

          /* === Main two-pane settings layout === */
          ) : (
            <>
              <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>

                {/* The section nav, on the start side. `aria-current` says which
                    section is showing. The sheet's rail carries a search box
                    over it that finds any field (settings/settingsIndex.ts). */}
                {sheet ? (
                  <nav aria-label={t('settings.title')} style={sheetKit.rail} data-settings-rail>
                    <input
                      ref={searchRef}
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && results[0]) {
                          e.preventDefault();
                          goToPlace(settingsPlace(results[0].section, results[0].field));
                        }
                      }}
                      placeholder={t('settings.sheet.searchPlaceholder')}
                      aria-label={t('settings.sheet.search')}
                      style={sheetKit.search}
                      data-settings-search
                    />
                    <div style={sheetKit.railList}>
                      {query.trim() === '' ? navSections.map((section) => {
                        const active = activeSection === section;
                        return (
                          <button
                            key={section}
                            type="button"
                            aria-current={active ? 'page' : undefined}
                            onClick={() => { if (section !== activeSection) guardedLeave(() => setActiveSection(section)); }}
                            style={sheetKit.railRow(active)}
                            data-settings-section={section}
                          >
                            {sectionLabel(section)}
                          </button>
                        );
                      }) : results.length === 0 ? (
                        <div style={sheetKit.noResults}>{t('settings.sheet.noResults')}</div>
                      ) : navSections.filter((s) => results.some((r) => r.section === s)).map((section) => (
                        <div key={section} role="group" aria-label={sectionLabel(section)}>
                          <div style={sheetKit.resultGroup}>{sectionLabel(section)}</div>
                          {results.filter((r) => r.section === section).map((r) => (
                            <button
                              key={r.field}
                              type="button"
                              onClick={() => goToPlace(settingsPlace(section, r.field))}
                              style={sheetKit.resultRow}
                              data-settings-result={r.field}
                            >
                              {labelOf(r)}
                              {r.instant && <span style={sheetKit.instantTag}>{t('settings.sheet.instant')}</span>}
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  </nav>
                ) : (
                  <nav aria-label={t('settings.title')} style={navColumn}>
                    {navSections.map((section) => {
                      const active = activeSection === section;
                      return (
                        <button
                          key={section}
                          type="button"
                          aria-current={active ? 'page' : undefined}
                          onClick={() => { if (section !== activeSection) guardedLeave(() => setActiveSection(section)); }}
                          style={navRow(active)}
                        >
                          {sectionLabel(section)}
                        </button>
                      );
                    })}
                  </nav>
                )}

                {/* The scrollable content pane. minWidth:0 lets this flex child
                    shrink to the row's width instead of growing to its content's
                    min-content (which would push a horizontal scrollbar). */}
                <div style={pane} ref={paneRef}>

                  {/* GENERAL: the home folder, how the app talks to you, the language, notifications. */}
                  {activeSection === 'General' && (
                    <>
                      {/* Home folder */}
                      <div data-setting-field="homeFolder">
                        <div style={sectionHead}>
                          {t('settings.general.homeFolder')}
                        </div>
                        <div style={{ display: 'flex', gap: 12, fontSize: 13, lineHeight: '20px', alignItems: 'center' }}>
                          <span style={{
                            flex: 1, color: 'var(--cth-ink-900)', wordBreak: 'break-all',
                            fontFamily: 'var(--cth-font-mono, monospace)'
                          }}>{config.harnessHome ?? '—'}</span>
                          <PixelButton variant="secondary" size="sm" onClick={pickNewHome}>{t('settings.change')}</PixelButton>
                        </div>
                        <div data-open-last-hive style={{ marginTop: 12 }}>
                          {switchRow('openLastHive', t('settings.general.openLastHive'), t('settings.general.openLastHiveDesc'), openLastHive, toggleOpenLastHive)}
                        </div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Environment: settings that used to be trapped in onboarding. Sleep and wake are in Office life. */}
                      <div>
                        <div style={sectionHead}>
                          {t('settings.general.environment')}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                          {switchRow('simpleMode', t('settings.general.simpleMode'), t('settings.general.simpleModeDesc'), simpleMode, toggleSimpleMode)}
                          {/* Graphics: Auto, GPU or CPU only, from the next start. */}
                          <div data-setting-field="graphics">
                            <GraphicsSetting />
                          </div>
                          {switchRow('arabicTerminal', t('settings.general.arabicTerminal'), t('settings.general.arabicTerminalDesc'), arabicTerminal, toggleArabicTerminal,
                            arabicFollowsLanguage && !draft.hasTask('arabicTerminal') ? (
                              <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                                {t('settings.general.arabicTerminalFollowsLanguage')}
                              </span>
                            ) : undefined)}
                        </div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Language — app UI language (i18n). Applies at once: the
                          one field that does, so the sheet tags it. */}
                      <div>
                        <div style={sectionHead}>
                          {t('settings.general.language')}
                        </div>
                        <div data-setting-field="language" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>
                              {t('settings.general.language')}
                              {sheet && <span style={sheetKit.instantTag} title={t('settings.sheet.instantHint')}>{t('settings.sheet.instant')}</span>}
                            </span>
                            <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                              {t('settings.general.languageDesc')}
                            </span>
                          </div>
                          <select
                            value={i18n.language}
                            onChange={(e) => setLanguage(e.target.value)}
                            style={fieldInputStyle}
                            aria-label={t('settings.general.language')}
                          >
                            {OFFERED_LANGUAGES.map((l) => (
                              <option key={l.code} value={l.code}>{l.label}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Desktop notifications toggle */}
                      <div>
                        <div style={sectionHead}>
                          {t('settings.general.notifications')}
                        </div>
                        {switchRow('notifications', t('settings.general.desktopNotifications'), t('settings.general.desktopNotificationsDesc'), notifications, toggleNotifications)}
                        {/* What the notifier tells (main/notifier.ts): categories, sound, quiet hours. */}
                        <div data-setting-field="notifyCategories" style={{ marginTop: 12 }}>
                          <NotifySettings draft={draft} saved={(config as HarnessConfig & { notify?: Parameters<typeof NotifySettings>[0]['saved'] }).notify} masterOn={notifications} />
                        </div>
                      </div>

                      {/* Phone alerts (ntfy / Telegram), opt in; saved by its own route. */}
                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />
                      <PhoneAlertsSection />
                    </>
                  )}

                  {/* APPEARANCE: theme, density, the Arabic font step, digits. All staged; Save applies them. */}
                  {activeSection === 'Appearance' && (
                    <div>
                      <div style={sectionHead}>
                        {t('settings.nav.appearance')}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                        <ChoiceRow<AppTheme>
                          field="theme"
                          title={t('settings.appearance.theme')}
                          desc={t('settings.appearance.themeDesc')}
                          value={themeShown}
                          options={[
                            { value: 'light', label: t('settings.appearance.themeLight') },
                            { value: 'dark', label: t('settings.appearance.themeDark') }
                          ]}
                          onPick={chooseTheme}
                        />
                        <ChoiceRow<Density>
                          field="density"
                          title={t('settings.appearance.density')}
                          desc={t('settings.appearance.densityDesc')}
                          value={density}
                          options={[
                            { value: 'comfortable', label: t('settings.appearance.densityComfortable') },
                            { value: 'compact', label: t('settings.appearance.densityCompact') }
                          ]}
                          onPick={(v) => stageField('density', densitySaved, v)}
                        />
                        <ChoiceRow<ArabicSize>
                          field="arabicSize"
                          title={t('settings.appearance.arabicSize')}
                          desc={t('settings.appearance.arabicSizeDesc')}
                          value={arabicSize}
                          options={[
                            { value: 1, label: `+${fmtNum(1, digits)}` },
                            { value: 2, label: `+${fmtNum(2, digits)}` }
                          ]}
                          onPick={(v) => stageField('arabicSize', arabicSizeSaved, v)}
                        />
                        <ChoiceRow<DigitsPref>
                          field="digits"
                          title={t('settings.appearance.digits')}
                          desc={t('settings.appearance.digitsDesc')}
                          value={digitsPick}
                          options={[
                            { value: 'arabic', label: t('settings.appearance.digitsArabic', { sample: fmtNum(34, 'arabic') }) },
                            { value: 'latin', label: t('settings.appearance.digitsLatin', { sample: fmtNum(34, 'latin') }) }
                          ]}
                          onPick={(v) => stageField('digits', digitsSaved, v)}
                        />
                      </div>
                    </div>
                  )}

                  {/* ENGINES & MODELS: what powers the office, then the tools this machine has for it. */}
                  {activeSection === 'Engines & Models' && (
                    <>
                      <div data-setting-field="defaultModel">
                        <div style={sectionHead}>
                          {t('settings.agentsModels.defaultModel')}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                          <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                            {t('settings.agentsModels.defaultModelDesc', { godName })}
                          </span>
                          {/* The current models only (audit F10): the newest of each family, and the one set now. */}
                          <select
                            value={defaultModelSel}
                            onChange={(e) => saveDefaultModel(e.target.value)}
                            style={{ ...fieldInputStyle, width: 200, flexShrink: 0 }}
                            aria-label={t('settings.agentsModels.defaultModel')}
                            data-default-model
                          >
                            {currentModels(agentModels(), defaultModelSel).filter((m) => m.id).map((m) => (
                              <option key={m.id} value={m.id}>{m.label}</option>
                            ))}
                            {!agentModels().some((m) => m.id === defaultModelSel) && (
                              <option value={defaultModelSel}>{modelWord('claude', defaultModelSel) ?? defaultModelSel}</option>
                            )}
                          </select>
                        </div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      <div data-setting-field="engines"><AiEnginesSettings config={config} /></div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Engines & Models is a flat stack: a section, a hairline,
                          the next section. A new section component mounts on the
                          line after this comment and needs nothing else; it draws
                          its own heading with the kit's sectionHead. */}

                      {/* How every agent is asked to write. It saves itself
                          through updateConfig, so it is deliberately outside the
                          modal's pending and stage machinery. */}
                      <div data-setting-field="responseStyle"><ResponseStyleSection config={config} /></div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Advanced */}
                      <div>
                        <div style={sectionHead}>
                          {t('settings.agentsModels.advanced')}
                        </div>
                        <div data-setting-field="maxTurns" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ fontSize: 13, color: 'var(--cth-ink-900)' }}>{t('settings.agentsModels.maxTurns')}</span>
                          <input
                            type="number" min="1" step="10" value={maxTurnsVal}
                            onChange={(e) => setMaxTurnsVal(e.target.value)}
                            placeholder={t('settings.agentsModels.unlimited')}
                            style={{ ...fieldInputStyle, width: 120 }}
                          />
                          <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('settings.agentsModels.blankUnlimited')}</span>
                        </div>
                      </div>
                      {/* The project Codex folders allowed so far, with withdraw. */}
                      <div style={{ height: 18 }} />
                      <div style={{ marginBottom: 12 }}>
                        {switchRow('autoAllowCodexFolders', t('settings.codexFolders.autoTitle'), t('settings.codexFolders.autoDesc'), codexAutoOn, toggleCodexAuto,
                          <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-700)' }}>{t('settings.codexFolders.autoWarning')}</span>)}
                      </div>
                      <div data-setting-field="codexFolders"><CodexFoldersSection /></div>

                      <div style={sectionRule} />

                      {/* PREREQUISITES: the external tools the engines lean on, and whether this machine has them. */}
                      <div data-setting-field="prerequisites"><SetupPanel onDone={onClose} /></div>
                    </>
                  )}

                  {/* MANAGER & BUDGETS — the safety tab: autonomy, hiring, access, the manager's mode, savings, the breaker, caps */}
                  {activeSection === 'Manager & Budgets' && (
                    <>
                      <div data-setting-field="autoMode">
                        <div style={sectionHead}>
                          {t('settings.autonomy.autonomy')}
                        </div>
                        <ChoiceRow<'ask' | 'auto'>
                          title={autoModeOn ? t('settings.autonomy.autoOn') : t('settings.autonomy.autoOff')}
                          desc={t('settings.autonomy.autoDesc')}
                          value={autoModeOn ? 'auto' : 'ask'}
                          options={[
                            { value: 'ask', label: t('settings.autonomy.askFirst') },
                            { value: 'auto', label: t('settings.autonomy.autonomous') }
                          ]}
                          onPick={(v) => chooseAutoMode(v === 'auto')}
                        />
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)', margin: '12px 0' }} />

                      {switchRow('orchestratorMaySpawn', t('settings.autonomy.whoCanAdd'),
                        orchSpawnOn ? t('settings.autonomy.whoCanAddOn', { god: godName }) : t('settings.autonomy.whoCanAddOff', { god: godName }),
                        orchSpawnOn, toggleOrchSpawn)}

                      <div style={{ height: 1, background: 'var(--cth-ink-300)', margin: '12px 0' }} />

                      {/* Lasting agents: their own switch, off until the person turns it on. */}
                      {switchRow('orchestratorMayAddLasting', t('settings.autonomy.lasting', { god: godName }),
                        orchLastingOn ? t('settings.autonomy.lastingOn', { god: godName }) : t('settings.autonomy.lastingOff', { god: godName }),
                        orchLastingOn, toggleOrchLasting)}

                      <div style={{ height: 1, background: 'var(--cth-ink-300)', margin: '12px 0' }} />

                      {/* Wider access: off until the owner turns it on; warned in red. */}
                      {switchRow('agentFullAccess', t('settings.autonomy.fullAccess'), t('settings.autonomy.fullAccessDesc'), fullAccessOn, toggleFullAccess,
                        <span data-full-access-warning style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-coral)' }}>
                          {t('settings.autonomy.fullAccessWarn')}
                        </span>)}

                      <div style={{ height: 1, background: 'var(--cth-ink-300)', margin: '12px 0' }} />

                      {/* Browser for everyone: the catalog's Playwright server for every agent that did not turn it off. */}
                      {switchRow('agentsGetBrowser', t('settings.autonomy.browserAll'), t('settings.autonomy.browserAllDesc'), browserAllOn, toggleBrowserAll)}
                      {switchRow('gatewayOn', t('settings.autonomy.gateway'), t('settings.autonomy.gatewayDesc'), gatewayOn, toggleGateway)}

                      <div style={{ height: 1, background: 'var(--cth-ink-300)', margin: '12px 0' }} />

                      {/* Per agent desktop switches (Codex computer use, Claude in Chrome): set on each
                          agent's Tools tab, listed here so the owner sees who has them. */}
                      <div data-setting-field="agentDesktop">
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>
                            {t('settings.autonomy.desktop')}
                          </span>
                          <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                            {t('settings.autonomy.desktopDesc')}
                          </span>
                          <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-900)' }} data-desktop-list="computerUse">
                            {t('settings.autonomy.computerUseAgents', { list: (cfgX.agentComputerUse ?? []).join(', ') || t('settings.autonomy.desktopNone') })}
                          </span>
                          {(cfgX.agentComputerUse ?? []).length > 0 && (
                            <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-coral)' }}>
                              {t('settings.autonomy.computerUseWarn')}
                            </span>
                          )}
                          <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-900)' }} data-desktop-list="chrome">
                            {t('settings.autonomy.chromeAgents', { list: (cfgX.agentChrome ?? []).join(', ') || t('settings.autonomy.desktopNone') })}
                          </span>
                        </div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)', margin: '12px 0' }} />

                      {/* The manager's mode (plan 2026-12-09 phase 4). */}
                      <div data-setting-field="managerMode">
                        <div style={sectionHead}>
                          {t('managerMode.title')}
                        </div>
                        <ManagerModePicker
                          value={managerModeSel}
                          onChange={chooseManagerMode}
                          godName={godName}
                          caps={{
                            maxConcurrentWorkers: 'maxConcurrentWorkers' in pending ? pending.maxConcurrentWorkers : cfgX.maxConcurrentWorkers,
                            maxTempsPerAgent: 'maxTempsPerAgent' in pending ? pending.maxTempsPerAgent : cfgX.maxTempsPerAgent
                          }}
                          onApplyCaps={(patch) => stage(patch as Partial<HarnessConfig>)}
                        />
                      </div>

                      {/* Savings mode (docs/superpowers/specs/2026-12-09-savings-mode-design.md). */}
                      <div data-setting-field="savingsMode" style={{ marginBlockStart: 12 }}>
                        <div style={sectionHead}>
                          {t('savingsMode.title')}
                        </div>
                        <SavingsPicker value={savingsSel} onChange={chooseSavings} />
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Circuit breaker — the FULL unit (v0.3.4: all fields have UI) */}
                      <div data-setting-field="breaker">
                        <div style={sectionHead}>
                          {t('settings.autonomy.breaker')}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                                {t('settings.autonomy.breakerDesc')}
                              </span>
                            </span>
                            <SettingSwitch on={brkEnabled} onChange={setBrkEnabled} label={t('settings.autonomy.breaker')} />
                          </div>
                          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
                            <label data-setting-field="velocity" style={{ display: 'flex', flexDirection: 'column', gap: 4, ...fieldLabelStyle }}>
                              {t('settings.autonomy.velocity')}
                              <input
                                type="number" min="0" step="1000" value={velocityCeiling}
                                onChange={(e) => setVelocityCeiling(e.target.value)}
                                placeholder={t('settings.autonomy.velocityPlaceholder')}
                                style={{ ...fieldInputStyle, width: 180 }}
                              />
                            </label>
                            <label data-setting-field="repeatedLimit" style={{ display: 'flex', flexDirection: 'column', gap: 4, ...fieldLabelStyle }}>
                              {t('settings.autonomy.repeatedLimit')}
                              <input
                                type="number" min="0" step="5" value={brkRepeated}
                                onChange={(e) => setBrkRepeated(e.target.value)}
                                placeholder={t('settings.autonomy.defaultPlaceholder')}
                                style={{ ...fieldInputStyle, width: 140 }}
                              />
                            </label>
                            <label data-setting-field="errorStormLimit" style={{ display: 'flex', flexDirection: 'column', gap: 4, ...fieldLabelStyle }}>
                              {t('settings.autonomy.errorStormLimit')}
                              <input
                                type="number" min="0" step="5" value={brkErrStorm}
                                onChange={(e) => setBrkErrStorm(e.target.value)}
                                placeholder={t('settings.autonomy.defaultPlaceholder')}
                                style={{ ...fieldInputStyle, width: 140 }}
                              />
                            </label>
                          </div>
                          <ChoiceRow<'steer' | 'kill'>
                            field="hardStop"
                            title={t('settings.autonomy.hardStop')}
                            desc={t('settings.autonomy.hardStopDesc')}
                            value={brkHardStop ? 'kill' : 'steer'}
                            options={[
                              { value: 'steer', label: t('settings.autonomy.steerFirst') },
                              { value: 'kill', label: t('settings.autonomy.killOnTrip') }
                            ]}
                            onPick={(v) => setBrkHardStop(v === 'kill')}
                          />
                        </div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Archiving (0.4.9 W-A): the shared files every agent reads on wake stop growing. */}
                      <div data-setting-field="hygiene">
                        <div style={sectionHead}>
                          {t('settings.autonomy.hygiene')}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                            {t('settings.autonomy.hygieneDesc', { godName })}
                          </span>
                          {ticketPrefixField}
                          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
                            {TASK_HYGIENE_KEYS.map((k) => (
                              <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4, ...fieldLabelStyle }}>
                                {t(`settings.autonomy.hygieneField.${k}`)}
                                <input
                                  type="number" min="1" step="1" value={hygiene[k]}
                                  onChange={(e) => setHygiene({ ...hygiene, [k]: e.target.value })}
                                  onBlur={() => stage({ taskHygiene: hygienePatch() })}
                                  placeholder={String(TASK_HYGIENE_DEFAULTS[k])}
                                  style={{ ...fieldInputStyle, width: 140 }}
                                />
                              </label>
                            ))}
                          </div>
                        </div>
                      </div>
                    </>
                  )}

                  {/* CONNECTIONS: Integrations, MCP servers, the manager's voice. Three parts as tabs, because
                      Integrations is a screen with its own draft and its own Save. */}
                  {activeSection === 'Connections' && (
                    <>
                      <div role="tablist" aria-label={sectionLabel('Connections')} onKeyDown={onPartKey} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} data-connections-parts>
                        {CONNECTIONS_PARTS.map((p) => (
                          <button
                            key={p}
                            ref={(el) => { partTabs.current[p] = el; }}
                            type="button"
                            role="tab"
                            id={`settings-part-tab-${p}`}
                            aria-controls="settings-part-panel"
                            aria-selected={connPart === p}
                            tabIndex={connPart === p ? 0 : -1}
                            onClick={() => pickPart(p)}
                            style={chip(connPart === p)}
                            data-connections-part={p}
                          >
                            {t(CONNECTIONS_PART_LABEL_KEYS[p])}
                          </button>
                        ))}
                      </div>
                      <div role="tabpanel" id="settings-part-panel" aria-labelledby={`settings-part-tab-${connPart}`} style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
                        {/* Integrations keeps its own draft and its own Save. */}
                        {connPart === 'integrations' && <div data-setting-field="integrations" style={{ display: 'contents' }}><IntegrationsScreen config={config} /></div>}
                        {/* MCP servers: the floor's defaults, then each agent's own grants. */}
                        {connPart === 'mcp' && (
                          <>
                            <div data-setting-field="mcpDefaults"><McpDefaultsSettings config={config} /></div>
                            <div style={sectionRule} />
                            <div data-setting-field="mcpGrants"><AgentMcpGrants config={config} /></div>
                          </>
                        )}
                        {/* THE MANAGER'S VOICE: the OpenAI key Talk needs, the devices, when an idle call closes. */}
                        {connPart === 'voice' && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-orchestrator-voice>
                            <div style={panel} data-setting-field="openaiKey">
                              <span style={sectionHeadFlush}>
                                {t('settings.voice.openaiKey')}
                              </span>
                              <span style={{ fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-700)' }}>
                                {t('settings.voice.openaiKeyDesc1', { godName, model: REALTIME_MODEL })}
                              </span>
                              <input
                                type="password"
                                autoComplete="off"
                                aria-label={t('settings.voice.openaiKey')}
                                data-voice-key
                                value={openAiVoiceKey}
                                onChange={(e) => typeOpenAiVoiceKey(e.target.value)}
                                placeholder={hasOpenAiKey ? t('settings.voice.keyPlaceholderSaved') : 'sk-…'}
                                style={{ ...fieldInputStyle, fontFamily: 'var(--cth-font-mono)' }}
                              />
                              <span style={{
                                display: 'inline-flex', alignItems: 'center', gap: 6,
                                fontSize: 12, lineHeight: '16px',
                                color: hasOpenAiKey ? 'var(--cth-ink-900)' : 'var(--cth-ink-500)'
                              }}>
                                <span aria-hidden style={statusDot(hasOpenAiKey)} />
                                {draft.hasTask(keyTaskId('openai'))
                                  ? t('settings.keys.willSave')
                                  : hasOpenAiKey ? t('settings.voice.keySaved', { godName }) : t('settings.voice.noKey', { godName })}
                              </span>
                            </div>
                            <div data-setting-field="devices"><RealtimeDevicePicker /></div>
                            <label data-setting-field="idleDisconnect" style={{ display: 'flex', flexDirection: 'column', gap: 4, width: 280 }}>
                              <span style={fieldLabelStyle}>{t('settings.voice.idleDisconnect')}</span>
                              <select
                                value={String(idleDisconnectMs)}
                                onChange={(e) => {
                                  const v = Number(e.target.value);
                                  setIdleDisconnectMs(v);
                                  stage({ realtimeIdleDisconnectMs: v });
                                }}
                                style={{ ...fieldInputStyle, fontFamily: 'var(--cth-font-mono)' }}
                              >
                                <option value="30000">{t('settings.voice.30s')}</option>
                                <option value="60000">{t('settings.voice.1m')}</option>
                                <option value="120000">{t('settings.voice.2m')}</option>
                                <option value="180000">{t('settings.voice.3m')}</option>
                                <option value="300000">{t('settings.voice.5m')}</option>
                                <option value="600000">{t('settings.voice.10m')}</option>
                                <option value="0">{t('settings.voice.never')}</option>
                              </select>
                              <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                                {t('settings.voice.idleDisconnectDesc')}
                              </span>
                            </label>
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {/* OFFICE LIFE: prayer, sleep and wake, the season the office is dressed for. */}
                  {activeSection === 'Office life' && (
                    <>
                      {/* PRAYER (2026-12-10): saved by its own route, like the phone alerts. Field id 'prayer'. */}
                      <PrayerSection />

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      <div>
                        <div style={sectionHead}>
                          {t('settings.officeLife.rest')}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                          {switchRow('keepAwake', t('settings.general.keepAwake'), t('settings.general.keepAwakeDesc'), keepAwake, toggleKeepAwake)}
                          <label data-setting-field="idleMinutes" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>
                            {t('settings.general.idleMinutes')}
                            <input aria-label={t('settings.general.idleMinutes')} type="number" min={1} step={1} value={idleMinutes}
                              style={{ ...fieldInputStyle, width: 120 }}
                              onChange={(e) => { const value = Number(e.target.value); if (Number.isFinite(value) && value >= 1) { setIdleMinutes(value); stage({ agentIdleMinutes: value }); } }} />
                          </label>
                        </div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      <ChoiceRow<Season>
                        field="season"
                        title={t('settings.appearance.season')}
                        desc={t('settings.appearance.seasonDesc')}
                        value={season}
                        options={[
                          { value: 'none', label: t('settings.appearance.seasonNone') },
                          { value: 'halloween', label: t('settings.appearance.seasonHalloween') }
                        ]}
                        onPick={(v) => stageField('seasonalTheme', seasonSaved, v)}
                      />
                    </>
                  )}

                  {activeSection === 'Memory & Maintenance' && (
                    <>
                      <div>
                        <div style={sectionHead}>
                          {t('settings.memory.semanticMemory')}
                        </div>
                        <div data-setting-field="semanticMemory" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>{t('settings.memory.crossSession')}</span>
                            <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                              {t('settings.memory.crossSessionDesc')}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                            {memState && <span data-testid="memory-state" style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{memState}</span>}
                            <SettingSwitch on={semMemOn} onChange={toggleSemMem} disabled={memStatus ? !memStatus.available : false} label={t('settings.memory.crossSession')} />
                          </div>
                        </div>
                        {memStatus && !memStatus.available && (
                          <div style={{ marginTop: 8, fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                            {t('memoryPanel.notInstalled')} {t('memoryPanel.plainNotesStill')}
                          </div>
                        )}
                        {memStatus?.available && semMemOn && (
                          <div data-setting-field="embeddingModel" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 12 }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>{t('memoryPanel.searchLanguage')}</span>
                              <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>{t('settings.memory.modelDesc')}</span>
                            </div>
                            <select
                              value={embedModel}
                              onChange={(e) => saveEmbedModel(e.target.value === 'embeddinggemma' ? 'embeddinggemma' : 'minilm')}
                              style={{ ...fieldInputStyle, width: 220 }}
                              aria-label={t('memoryPanel.searchLanguage')}
                            >
                              <option value="minilm">{t('memoryPanel.modelFast')} · {t('memoryPanel.modelFastDetail')}</option>
                              <option value="embeddinggemma">{t('memoryPanel.modelMultilingual')} · {t('memoryPanel.modelMultilingualDetail')}</option>
                            </select>
                          </div>
                        )}
                        <div data-setting-field="memoryFolder" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 12 }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                            <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>{t('settings.memory.folder')}</span>
                            <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)', fontFamily: memFolder ? 'var(--cth-font-mono)' : undefined, overflowWrap: 'anywhere' }}>
                              {memFolder ? memFolder.replace(/^\/Users\/[^/]+/, '~') : t('settings.memory.noFolder')}
                            </span>
                          </div>
                          <PixelButton variant="secondary" size="sm" disabled={!memFolder || !memStatus?.initialized} onClick={() => { if (memFolder) void window.cth.revealPath(memFolder); }}>
                            {t('settings.memory.reveal')}
                          </PixelButton>
                        </div>
                        <div data-setting-field="codexMemory"><CodexMemorySwitches config={config} /></div>
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Knowledge Graph — enterprise multimodal context for agents */}
                      <div>
                        <div style={sectionHead}>
                          {t('settings.memory.kg')}
                        </div>
                        {switchRow('knowledgeGraph', t('settings.memory.kgTitle'), t('settings.memory.kgDesc'), kgEnabled, toggleKg)}
                        {kgEnabled && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
                            <PixelButton variant="secondary" size="sm" onClick={addKgFiles} disabled={kgBusy}>
                              {kgBusy ? t('settings.memory.adding') : t('settings.memory.addFiles')}
                            </PixelButton>
                            <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>
                              {kgDocCount === 1
                                ? t('settings.memory.docCount', { count: kgDocCount })
                                : t('settings.memory.docCountPlural', { count: kgDocCount })}
                            </span>
                            {kgNote && <span style={{ fontSize: 12, color: 'var(--cth-mint)' }}>{kgNote}</span>}
                          </div>
                        )}
                      </div>

                      <div style={{ height: 1, background: 'var(--cth-ink-300)' }} />

                      {/* Maintenance: the scheduled compact, the worktrees on disk, the reset at the very bottom. */}
                      <div>
                        <div style={sectionHead}>
                          {t('settings.general.maintenance')}
                        </div>
                        <div data-auto-compact>
                          {switchRow('autoCompact', t('settings.general.autoCompact'), t('settings.general.autoCompactDesc'), autoCompactOn, toggleAutoCompact)}
                        </div>
                      </div>
                      <div style={sectionRule} />
                      {/* 0.5.3, feature 24: the worktrees on disk, and a guarded delete. */}
                      <div data-setting-field="worktrees"><WorktreesPanel /></div>
                      <div style={sectionRule} />
                      {/* Danger: a red row at the very bottom. */}
                      <div data-setting-field="reset" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                        <div style={dangerHead}>{t('settings.general.dangerZone')}</div>
                        <p style={{ margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-700)' }}>
                          {t('settings.general.dangerDesc', { godName })}
                        </p>
                        <div>
                          <PixelButton variant="destructive" onClick={() => setConfirming(true)}>
                            {t('settings.general.resetStartOver')}
                          </PixelButton>
                        </div>
                      </div>
                    </>
                  )}

                </div>
              </div>
              {/* Footer. In the sheet it is the ONE save rule (blueprint 3.12):
                  stuck to the bottom, "Unsaved changes: N" with Undo and Save. */}
              <div style={sheet ? sheetKit.footer : footer} data-settings-footer>
                <span style={{ marginInlineEnd: 'auto', fontSize: 12, color: 'var(--cth-ink-700)' }}>
                  <bdi>{author.name}</bdi> · <a href={author.url} target="_blank" rel="noreferrer" dir="ltr">sayedafandy.com</a>
                </span>
                {saveNote && (
                  <span style={{ fontSize: 12, color: saveBad ? 'var(--cth-coral)' : 'var(--cth-mint)' }} data-save-note={saveBad ? 'bad' : 'ok'}>{saveNote}</span>
                )}
                {settingsPaused ? (
                  <span style={{ fontSize: 12, color: 'var(--cth-ink-700)' }} data-save-blocked>{t('integrity.saveBlocked')}</span>
                ) : dirty && !saveNote && (sheet && changeCount > 0 ? (
                  <span style={sheetKit.unsaved} data-unsaved-count={changeCount}>{t('settings.sheet.unsavedCount', { n: fmtNum(changeCount, digits) })}</span>
                ) : (
                  <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('settings.unsavedChanges')}</span>
                ))}
                {sheet && dirty && (
                  <PixelButton variant="secondary" onClick={undoAll} disabled={saveBusy}>{t('settings.keys.undo')}</PixelButton>
                )}
                <PixelButton variant="secondary" onClick={requestClose}>{t('settings.close')}</PixelButton>
                {/* Integrations has its own Save in its pane: one Save in view. */}
                {!integrationsShown && (
                  <PixelButton variant="primary" onClick={() => void saveAll()} disabled={saveBusy || !dirty || settingsPaused}>
                    {saveBusy ? t('settings.saving') : t('settings.save')}
                  </PixelButton>
                )}
              </div>
            </>
          )}
    </SettingsFrameProvider>
  );

  if (sheet) {
    // The mission layout's sheet: one fixed size whatever section is open, on
    // the dialog step of the --mc-z ladder. The scrim leaves through Close's door.
    return (
      <div onClick={busy ? undefined : requestClose} style={sheetKit.scrim} data-settings-sheet>
        <div
          ref={sheetRef}
          role="dialog"
          aria-modal="true"
          aria-label={modalTitle}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          style={{ ...sheetKit.sheet, outline: 'none', filter: 'drop-shadow(4px 4px 0 var(--mc-shadow-2-color))' }}
        >
          <PixelPanel variant="dialog" title={modalTitle} noPadding style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', height: '100%', minHeight: 0 }}>
            {body}
          </PixelPanel>
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={busy ? undefined : () => guardedLeave(onClose)}
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(26, 19, 32, 0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 300
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: integrationsShown ? 1120 : 840, maxWidth: '92vw', maxHeight: '88vh',
          display: 'flex', flexDirection: 'column',
          filter: 'drop-shadow(4px 4px 0 rgba(26, 19, 32, 0.25))'
        }}
      >
        <PixelPanel variant="dialog" title={modalTitle} noPadding style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', maxHeight: '88vh' }}>
          {body}
        </PixelPanel>
      </div>
    </div>
  );
}

interface ChoiceOption<V> { value: V; label: string }

/** One Appearance row: a title, a line under it, and a small set of chips of
 *  which one is picked. The row carries its settingsIndex field id. */
function ChoiceRow<V extends string | number>({ field, title, desc, value, options, onPick }: {
  /** The settingsIndex field id, when the row is a field of its own. */
  field?: string;
  title: string;
  desc?: ReactNode;
  value: V;
  options: ChoiceOption<V>[];
  onPick: (v: V) => void;
}) {
  const { chip } = settingsKit;
  return (
    <div data-setting-field={field} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>{title}</span>
        {desc && <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>{desc}</span>}
      </div>
      <div role="radiogroup" aria-label={title} style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => { if (value !== o.value) onPick(o.value); }}
            style={chip(value === o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}