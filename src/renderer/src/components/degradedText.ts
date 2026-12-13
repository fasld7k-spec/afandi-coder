/** The words of an agent's needs-a-fix notice (main's hive:degraded). The 0.5.8 usage data reasons have the window's
 *  own words in every language; any other reason shows main's text as it came. Plan 9 Dec, Phase 2: `limit-hit` (an
 *  agent out of plan, main/limitWatch.ts) carries its facts as JSON and is written here in the person's language. */
import { decodeLimitHit, LIMIT_HIT_REASON } from '@shared/limitHit';

type T = (key: string, opts?: Record<string, unknown>) => string;

export function degradedText(t: T, reason: string | undefined, message: string, lang?: string): string {
  if (reason === 'telemetry-off') return t('usageNotice.telemetryOff');
  if (reason === 'engine-not-counted') return t('usageNotice.engineNotCounted');
  if (reason === LIMIT_HIT_REASON) return limitHitText(t, message, lang);
  return message;
}

/** The title of a notice: "Hoda is out of plan" for a limit hit, else "<name> needs a fix". */
export function degradedTitle(t: T, reason: string | undefined, name: string): string {
  return reason === LIMIT_HIT_REASON
    ? t('inbox.alert.limitHit', { name, defaultValue: '{{name}} is out of plan' })
    : t('degradedToast.needsFix', { name });
}

/** When the plan comes back, in the person's language: the time today, else the day and time. */
function resetTime(at: number, lang?: string, now: number = Date.now()): string {
  const soon = at - now < 20 * 3_600_000;
  try {
    return new Date(at).toLocaleString(lang, soon ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date(at).toLocaleString();
  }
}

export function limitHitText(t: T, message: string, lang?: string): string {
  const n = decodeLimitHit(message);
  if (!n) return message;
  const parts: string[] = [];
  if (n.resetsAt !== null) parts.push(t('inbox.alert.limitHitUntil', { time: resetTime(n.resetsAt, lang), defaultValue: 'Back at {{time}}.' }));
  if (n.twin && n.twinLeft !== null) {
    parts.push(t('inbox.alert.limitHitTwin', { twin: n.twin, left: `${n.twinLeft}%`, defaultValue: 'The manager was told to move its work to {{twin}}, the same model on another account ({{left}} left).' }));
  } else if (n.twin) {
    parts.push(t('inbox.alert.limitHitTwinUnknown', { twin: n.twin, defaultValue: 'The manager was told to move its work to {{twin}}, the same model on another account.' }));
  } else {
    parts.push(t('inbox.alert.limitHitNoTwin', { defaultValue: 'No other account runs this model: the manager will use another engine or wait for the reset.' }));
  }
  return parts.join(' ');
}
