import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { agentStatusWord, statusWordKey, statusWordTone, type StatusFacts } from '@/shell/agentStatusWord';
import { PixelBadge } from './PixelBadge';

/**
 * An agent's status as a badge: the one status word the rail, the chat and the
 * lights also use (shell/agentStatusWord.ts), in the badge colour of that word.
 * The workspace header and the Fleet table draw it.
 */
export function AgentStatusBadge({ agent, style }: { agent: Partial<StatusFacts>; style?: CSSProperties }) {
  const { t } = useTranslation();
  const word = agentStatusWord(agent);
  return <PixelBadge status={statusWordTone(word)} label={t(statusWordKey(word))} style={style} />;
}
