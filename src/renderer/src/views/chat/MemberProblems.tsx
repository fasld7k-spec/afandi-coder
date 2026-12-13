/**
 * The warning before a meeting starts (owner, 2026-12-12): each ticked member the health check found a problem for,
 * with its reason («اللوجين منتهي — سجّل دخول تاني», «الموديل بتاعه مش موجود — غيّره», «المحرك مش متسطّب»). The
 * meeting sheet and «اجتماع جديد هنا» draw it over their two buttons «ابدأ من غيرهم» / «ابدأ بيهم كلهم».
 */
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { MemberProblem } from '@shared/meeting';
import { problemReasonKey } from './meetingViewModel';

export function MemberProblemsWarn({ problems, nameOf, className, style }: {
  problems: Readonly<Record<string, MemberProblem>>;
  nameOf: (id: string) => string;
  className?: string;
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const ids = Object.keys(problems);
  if (!ids.length) return null;
  return (
    <div role="alert" className={className} style={style} data-problems="true">
      <div>{t('mission.meeting.problemsWarn')}</div>
      <ul style={{ margin: 0, paddingInlineStart: 18 }}>
        {ids.map((id) => (
          <li key={id}>
            <bdi>{nameOf(id)}</bdi>: {t(problemReasonKey(problems[id]))}
          </li>
        ))}
      </ul>
    </div>
  );
}
