/**
 * Does this text hold Arabic-script letters? Covers Arabic, its supplements,
 * Extended-A and both presentation-form blocks (so Persian and Urdu count too).
 * Used to give a block of agent text its own direction whatever the UI language.
 * Pure, no DOM, so the tests can load it.
 */
const ARABIC_SCRIPT = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;

export const hasArabic = (s: string): boolean => ARABIC_SCRIPT.test(s);
