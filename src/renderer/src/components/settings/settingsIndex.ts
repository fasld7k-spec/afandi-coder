/**
 * EVERY FIELD OF SETTINGS, INDEXED (Mission Control redesign 2026-12,
 * blueprint 3.10 and 3.12).
 *
 * One row per field the Settings sheet draws: the section it lives in, a
 * stable field id (the row carries it as `data-setting-field`), the i18n key
 * of its label, a few search words in English and Arabic, and whether it
 * applies the moment it changes (`instant`) instead of on Save.
 *
 * Who reads it:
 *   - the Settings sheet's own search box (top of the section rail);
 *   - the command palette's `,` source, which jumps straight to a field with
 *     `openOverlay('settings', { section, field })`;
 *   - test/settings-index.test.cjs, which checks every label key is in en.json
 *     and every section is one the sheet draws.
 *
 * Import free on purpose, so test/load-ts.cjs can load and run it.
 */

/** The sections of Settings (office cleanup 2026-12-10, audit F10: eleven
 *  became seven). The ids are what deep links, the `cth:open-settings` event
 *  and the palette pass; the old ids keep working as aliases (OLD_SECTIONS). */
export type SettingsSectionId =
  | 'General'
  | 'Appearance'
  | 'Engines & Models'
  | 'Manager & Budgets'
  | 'Connections'
  | 'Office life'
  | 'Memory & Maintenance';

/** The sheet's rail, in order. */
export const SHEET_SECTIONS: readonly SettingsSectionId[] = [
  'General',
  'Appearance',
  'Engines & Models',
  'Manager & Budgets',
  'Connections',
  'Office life',
  'Memory & Maintenance'
];

/** The i18n key of each section's name. */
export const SECTION_LABEL_KEYS: Record<SettingsSectionId, string> = {
  'General': 'settings.nav.general',
  'Appearance': 'settings.nav.appearance',
  'Engines & Models': 'settings.nav.enginesModels',
  'Manager & Budgets': 'settings.nav.managerBudgets',
  'Connections': 'settings.nav.connections',
  'Office life': 'settings.nav.officeLife',
  'Memory & Maintenance': 'settings.nav.memoryMaintenance'
};

/** Connections has three parts, each a tab at the head of the section:
 *  Integrations is a screen with its own draft, its own Save and a fixed
 *  height, so it cannot share one scroll and one Save with the other two. */
export type ConnectionsPart = 'integrations' | 'mcp' | 'voice';
export const CONNECTIONS_PARTS: readonly ConnectionsPart[] = ['integrations', 'mcp', 'voice'];
export const CONNECTIONS_PART_LABEL_KEYS: Record<ConnectionsPart, string> = {
  integrations: 'integrations.screen.title',
  mcp: 'settings.nav.mcpServers',
  voice: 'settings.nav.voice'
};

/** Where a deep link lands: a section, the part of Connections, and the row
 *  to scroll to (a settingsIndex field id). */
export interface SettingsPlace {
  section: SettingsSectionId;
  part?: ConnectionsPart;
  field?: string;
}

/** The eleven section ids of before the cleanup, each to the place its
 *  fields went. A section folded into a longer one names its first row, so
 *  the link still shows what it used to open. */
const OLD_SECTIONS: Record<string, SettingsPlace> = {
  'agents & models': { section: 'Engines & Models' },
  'prerequisites': { section: 'Engines & Models', field: 'prerequisites' },
  'autonomy & budgets': { section: 'Manager & Budgets' },
  'integrations': { section: 'Connections', part: 'integrations' },
  'mcp servers': { section: 'Connections', part: 'mcp' },
  'voice': { section: 'Connections', part: 'voice' },
  'memory & knowledge': { section: 'Memory & Maintenance' },
  'maintenance': { section: 'Memory & Maintenance', field: 'autoCompact' },
  'prayer': { section: 'Office life' }
};

/** Short names a caller may use instead of the ids (the palette, a hand typed
 *  deep link), to a section id or an old id. Matched without case. */
const SECTION_ALIASES: Record<string, string> = {
  look: 'Appearance',
  engines: 'Engines & Models',
  models: 'Engines & Models',
  agents: 'Engines & Models',
  setup: 'Prerequisites',
  manager: 'Manager & Budgets',
  autonomy: 'Manager & Budgets',
  budget: 'Manager & Budgets',
  budgets: 'Manager & Budgets',
  mcp: 'MCP Servers',
  memory: 'Memory & Maintenance',
  knowledge: 'Memory & Maintenance',
  office: 'Office life',
  salah: 'Prayer',
  adhan: 'Prayer',
  'صلاة': 'Prayer',
  'الصلاة': 'Prayer',
  'أذان': 'Prayer'
};

export function isSettingsSection(v: unknown): v is SettingsSectionId {
  return typeof v === 'string' && (SHEET_SECTIONS as readonly string[]).includes(v);
}

/** A section id, an old id or a short alias, to its place. Anything else: undefined. */
function sectionPlace(raw: unknown): SettingsPlace | undefined {
  if (typeof raw !== 'string') return undefined;
  if (isSettingsSection(raw)) return { section: raw };
  // Own keys only, so a link named "constructor" or "toString" finds nothing.
  let key = raw.trim().toLowerCase();
  if (Object.hasOwn(SECTION_ALIASES, key)) key = SECTION_ALIASES[key].toLowerCase();
  for (const s of SHEET_SECTIONS) if (s.toLowerCase() === key) return { section: s };
  return Object.hasOwn(OLD_SECTIONS, key) ? { ...OLD_SECTIONS[key] } : undefined;
}

/** A section id, an old id or a short alias, to the section. Anything else: undefined. */
export function resolveSettingsSection(raw: unknown): SettingsSectionId | undefined {
  return sectionPlace(raw)?.section;
}

/** Where a deep link opens: the named field's own place, else the section
 *  asked for (an old id with its part or first row), else General. */
export function settingsPlace(rawSection: unknown, field?: unknown): SettingsPlace {
  const entry = settingsEntry(field);
  if (entry) return { section: entry.section, ...(entry.part ? { part: entry.part } : {}), field: entry.field };
  return sectionPlace(rawSection) ?? { section: 'General' };
}

export interface SettingsIndexEntry {
  section: SettingsSectionId;
  /** Connections only: the part the row is drawn in. */
  part?: ConnectionsPart;
  field: string;
  labelKey: string;
  keywords?: string[];
  instant?: boolean;
}

/** Every field, in the order the sheet draws them. */
export const settingsIndex: SettingsIndexEntry[] = [
  // General
  { section: 'General', field: 'homeFolder', labelKey: 'settings.general.homeFolder', keywords: ['home', 'folder', 'hive', 'مجلد', 'البيت'] },
  { section: 'General', field: 'openLastHive', labelKey: 'settings.general.openLastHive', keywords: ['launch', 'picker', 'startup', 'تشغيل', 'فتح'] },
  { section: 'General', field: 'simpleMode', labelKey: 'settings.general.simpleMode', keywords: ['simple', 'plain', 'audience', 'بسيط', 'ببساطة'] },
  { section: 'General', field: 'graphics', labelKey: 'settings.general.graphics', keywords: ['gpu', 'cpu', 'graphics', 'رسوميات', 'كرت الشاشة'] },
  { section: 'General', field: 'arabicTerminal', labelKey: 'settings.general.arabicTerminal', keywords: ['arabic', 'rtl', 'terminal', 'عربي', 'الطرفية'] },
  { section: 'General', field: 'language', labelKey: 'settings.general.language', keywords: ['language', 'locale', 'arabic', 'english', 'لغة', 'اللغة'], instant: true },
  { section: 'General', field: 'notifications', labelKey: 'settings.general.desktopNotifications', keywords: ['notifications', 'toast', 'إشعارات', 'تنبيهات'] },
  { section: 'General', field: 'notifyCategories', labelKey: 'notify.settings.categories', keywords: ['notifications', 'sound', 'quiet', 'hours', 'do not disturb', 'إشعارات', 'صوت', 'هدوء', 'إزعاج'] },

  // Appearance
  { section: 'Appearance', field: 'theme', labelKey: 'settings.appearance.theme', keywords: ['theme', 'dark', 'light', 'سمة', 'داكن', 'فاتح'] },
  { section: 'Appearance', field: 'density', labelKey: 'settings.appearance.density', keywords: ['density', 'compact', 'comfortable', 'كثافة', 'مدمج', 'مريح'] },
  { section: 'Appearance', field: 'arabicSize', labelKey: 'settings.appearance.arabicSize', keywords: ['font', 'size', 'arabic', 'خط', 'حجم', 'عربي'] },
  { section: 'Appearance', field: 'digits', labelKey: 'settings.appearance.digits', keywords: ['digits', 'numbers', 'numerals', 'أرقام', 'الأرقام'] },

  // Engines and models, then the tools this machine has for them
  { section: 'Engines & Models', field: 'defaultModel', labelKey: 'settings.agentsModels.defaultModel', keywords: ['model', 'opus', 'sonnet', 'موديل', 'نموذج'] },
  { section: 'Engines & Models', field: 'engines', labelKey: 'aiEngines.providers', keywords: ['engine', 'provider', 'codex', 'محرك', 'محركات'] },
  { section: 'Engines & Models', field: 'responseStyle', labelKey: 'responseStyle.title', keywords: ['style', 'answer', 'brief', 'أسلوب', 'رد'] },
  { section: 'Engines & Models', field: 'maxTurns', labelKey: 'settings.agentsModels.maxTurns', keywords: ['turns', 'limit', 'دورات', 'حد'] },
  { section: 'Engines & Models', field: 'autoAllowCodexFolders', labelKey: 'settings.codexFolders.autoTitle', keywords: ['codex', 'folders', 'auto', 'allow', 'trust', 'hooks', 'sandbox', 'مجلدات', 'سماح', 'تلقائي'] },
  { section: 'Engines & Models', field: 'codexFolders', labelKey: 'settings.codexFolders.title', keywords: ['codex', 'folders', 'مجلدات'] },
  { section: 'Engines & Models', field: 'prerequisites', labelKey: 'settings.nav.prerequisites', keywords: ['install', 'tools', 'cli', 'prerequisites', 'setup', 'تثبيت', 'أدوات', 'متطلبات'] },

  // The manager and the budget
  { section: 'Manager & Budgets', field: 'autoMode', labelKey: 'settings.autonomy.autonomy', keywords: ['autonomy', 'permissions', 'ask', 'استقلالية', 'صلاحيات'] },
  { section: 'Manager & Budgets', field: 'orchestratorMaySpawn', labelKey: 'settings.autonomy.whoCanAdd', keywords: ['hire', 'spawn', 'agents', 'توظيف', 'موظفين'] },
  { section: 'Manager & Budgets', field: 'orchestratorMayAddLasting', labelKey: 'settings.autonomy.lasting', keywords: ['lasting', 'roster', 'دائم'] },
  { section: 'Manager & Budgets', field: 'agentFullAccess', labelKey: 'settings.autonomy.fullAccess', keywords: ['access', 'full', 'permissions', 'sandbox', 'disk', 'files', 'network', 'internet', 'وصول', 'صلاحيات', 'ملفات', 'إنترنت'] },
  { section: 'Manager & Budgets', field: 'agentsGetBrowser', labelKey: 'settings.autonomy.browserAll', keywords: ['browser', 'playwright', 'web', 'mcp', 'متصفح', 'ويب'] },
  { section: 'Manager & Budgets', field: 'gatewayOn', labelKey: 'settings.autonomy.gateway', keywords: ['gateway', 'claude code', 'mcp', 'بوابة', 'كلود'] },
  { section: 'Manager & Budgets', field: 'agentDesktop', labelKey: 'settings.autonomy.desktop', keywords: ['computer use', 'desktop', 'mouse', 'screen', 'chrome', 'codex', 'سطح المكتب', 'الشاشة', 'كروم'] },
  { section: 'Manager & Budgets', field: 'managerMode', labelKey: 'managerMode.title', keywords: ['manager', 'mode', 'higher', 'super', 'speed', 'fast', 'team', 'وضع', 'المدير', 'سرعة'] },
  { section: 'Manager & Budgets', field: 'savingsMode', labelKey: 'savingsMode.title', keywords: ['savings', 'save', 'tokens', 'cheap', 'budget', 'توفير', 'التوفير', 'توكن'] },
  { section: 'Manager & Budgets', field: 'breaker', labelKey: 'settings.autonomy.breaker', keywords: ['breaker', 'runaway', 'قاطع'] },
  { section: 'Manager & Budgets', field: 'velocity', labelKey: 'settings.autonomy.velocity', keywords: ['tokens', 'velocity', 'budget', 'توكن', 'ميزانية'] },
  { section: 'Manager & Budgets', field: 'repeatedLimit', labelKey: 'settings.autonomy.repeatedLimit', keywords: ['repeated', 'tool', 'تكرار'] },
  { section: 'Manager & Budgets', field: 'errorStormLimit', labelKey: 'settings.autonomy.errorStormLimit', keywords: ['errors', 'storm', 'أخطاء'] },
  { section: 'Manager & Budgets', field: 'hardStop', labelKey: 'settings.autonomy.hardStop', keywords: ['kill', 'stop', 'إيقاف'] },
  { section: 'Manager & Budgets', field: 'ticketPrefix', labelKey: 'settings.autonomy.ticketPrefix', keywords: ['ticket', 'key', 'prefix', 'تذكرة', 'بادئة'] },
  { section: 'Manager & Budgets', field: 'hygiene', labelKey: 'settings.autonomy.hygiene', keywords: ['archive', 'stale', 'أرشيف', 'أرشفة'] },

  // Connections: Integrations, MCP, the voice
  { section: 'Connections', part: 'integrations', field: 'integrations', labelKey: 'integrations.screen.title', keywords: ['keys', 'api', 'connections', 'github', 'مفاتيح', 'تكاملات'] },
  { section: 'Connections', part: 'mcp', field: 'mcpDefaults', labelKey: 'mcpDefaults.title', keywords: ['mcp', 'servers', 'tools', 'خوادم'] },
  { section: 'Connections', part: 'mcp', field: 'mcpGrants', labelKey: 'mcpGrants.title', keywords: ['mcp', 'agent', 'grants', 'صلاحيات'] },
  { section: 'Connections', part: 'voice', field: 'openaiKey', labelKey: 'settings.voice.openaiKey', keywords: ['openai', 'key', 'voice', 'talk', 'صوت', 'مفتاح'] },
  { section: 'Connections', part: 'voice', field: 'devices', labelKey: 'devicePicker.microphone', keywords: ['microphone', 'speaker', 'mic', 'voice', 'ميكروفون', 'سماعة'] },
  { section: 'Connections', part: 'voice', field: 'idleDisconnect', labelKey: 'settings.voice.idleDisconnect', keywords: ['idle', 'disconnect', 'voice', 'قطع', 'خمول'] },

  // Office life: prayer, sleep and wake, the season
  { section: 'Office life', field: 'prayer', labelKey: 'prayer.settings.title', keywords: ['prayer', 'adhan', 'azan', 'salah', 'mosque', 'cairo', 'صلاة', 'أذان', 'مواقيت', 'مسجد', 'القاهرة'] },
  { section: 'Office life', field: 'keepAwake', labelKey: 'settings.general.keepAwake', keywords: ['sleep', 'awake', 'power', 'نوم', 'سكون'] },
  { section: 'Office life', field: 'idleMinutes', labelKey: 'settings.general.idleMinutes', keywords: ['idle', 'sleep', 'timeout', 'خمول', 'نوم'] },
  { section: 'Office life', field: 'season', labelKey: 'settings.appearance.season', keywords: ['season', 'halloween', 'موسم', 'هالوين'] },

  // Memory, then maintenance
  { section: 'Memory & Maintenance', field: 'semanticMemory', labelKey: 'settings.memory.crossSession', keywords: ['memory', 'search', 'recall', 'ذاكرة', 'بحث'] },
  { section: 'Memory & Maintenance', field: 'embeddingModel', labelKey: 'memoryPanel.searchLanguage', keywords: ['embedding', 'multilingual', 'لغة البحث'] },
  { section: 'Memory & Maintenance', field: 'memoryFolder', labelKey: 'settings.memory.folder', keywords: ['folder', 'palace', 'مجلد'] },
  { section: 'Memory & Maintenance', field: 'codexMemory', labelKey: 'settings.memory.codex.title', keywords: ['codex', 'memories', 'ذكريات'] },
  { section: 'Memory & Maintenance', field: 'knowledgeGraph', labelKey: 'settings.memory.kgTitle', keywords: ['knowledge', 'graph', 'documents', 'pdf', 'معرفة', 'مستندات'] },
  { section: 'Memory & Maintenance', field: 'autoCompact', labelKey: 'settings.general.autoCompact', keywords: ['compact', 'context', 'maintenance', 'ضغط', 'سياق', 'صيانة'] },
  { section: 'Memory & Maintenance', field: 'worktrees', labelKey: 'settings.worktrees.title', keywords: ['worktree', 'git', 'disk', 'نسخ'] },
  { section: 'Memory & Maintenance', field: 'reset', labelKey: 'settings.general.resetStartOver', keywords: ['reset', 'erase', 'danger', 'مسح', 'إعادة ضبط'] }
];

/** The row of a field id, or undefined. */
export function settingsEntry(field: unknown): SettingsIndexEntry | undefined {
  if (typeof field !== 'string') return undefined;
  return settingsIndex.find((e) => e.field === field);
}

/**
 * Text folded for search: lower case, Arabic diacritics and tatweel dropped,
 * alef forms to bare alef, ta marbuta to ha, alef maqsura to ya, and
 * Arabic-Indic digits to Latin, so «لغه» finds «اللغة» and ٣ finds 3.
 */
export function normalizeSearchText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ٰٟۖ-ۭـ]/g, '')
    .replace(/[آأإٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The entries a query finds. `labelOf` turns an entry into the words shown
 * for it (its translated label, usually with its section's name). Every word
 * of the query must appear in the label, the section or a keyword. An empty
 * query finds nothing.
 */
export function searchSettings(query: string, labelOf: (e: SettingsIndexEntry) => string): SettingsIndexEntry[] {
  const words = normalizeSearchText(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  // Also strip a leading Arabic definite article from each haystack word, so
  // «لغة» finds «اللغة».
  const hay = (e: SettingsIndexEntry): string => {
    const raw = normalizeSearchText([labelOf(e), e.section, e.field, ...(e.keywords ?? [])].join(' '));
    return `${raw} ${raw.replace(/(^|\s)ال/g, '$1')}`;
  };
  return settingsIndex.filter((e) => {
    const h = hay(e);
    return words.every((w) => h.includes(w));
  });
}
