// The secretary on the office floor (secretary spec, «The floor»): which seat an agent claims, and whether a
// meeting is in its research step (the secretary then thinks «بيدوّر…» at its desk). Pure, for the tests.

/** Seat 0 is desk-ceo, the god's. */
export const GOD_SEAT = 0;

/**
 * The seat an agent claims, or null when every seat is taken. The god takes seat 0; the secretary takes its own
 * seat (`secretarySeat`, the desk-secretary spawn point's index) while it is free; no one else ever takes either.
 * Without that seat (an older map: `secretarySeat` < 0) or with it held, the secretary takes the first free worker
 * seat like anyone. Claims the seat in `claims` (the caller's set).
 */
export function claimSeatIndex(
  agent: { isGod?: boolean; isSecretary?: boolean },
  seatCount: number,
  claims: Set<number>,
  secretarySeat: number
): number | null {
  if (agent.isGod) { claims.add(GOD_SEAT); return GOD_SEAT; }
  if (agent.isSecretary && secretarySeat > GOD_SEAT && secretarySeat < seatCount && !claims.has(secretarySeat)) {
    claims.add(secretarySeat);
    return secretarySeat;
  }
  for (let i = GOD_SEAT + 1; i < seatCount; i++) {
    if (i === secretarySeat) continue;
    if (!claims.has(i)) { claims.add(i); return i; }
  }
  return null;
}

/** Is an open meeting in its research step? (MeetingSummary.step, from useMeetings.) */
export function researchRunning(meetings: ReadonlyArray<{ step: string }>): boolean {
  return meetings.some((m) => m.step === 'research');
}

/**
 * May this agent leave its desk for a coffee break, a coffee run or an errand? Not the secretary while a meeting
 * researches: it stays at its desk thinking «بيدوّر…». Everyone else (the god included: its own rules are elsewhere)
 * may.
 */
export function mayLeaveDesk(agent: { isSecretary?: boolean }, researching: boolean): boolean {
  return !(agent.isSecretary === true && researching);
}
