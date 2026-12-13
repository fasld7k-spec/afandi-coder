/**
 * MODEL BLURB: what an agent's model is good at, in two short lines, for the
 * person deciding who gets which job. Written from models.dev's own
 * description and figures for the models on this floor (shared/modelProfile.ts
 * shows the figures); a model not listed here falls back to models.dev's
 * description as it is.
 *
 * `level` places the model among the others on this floor, not on any public
 * benchmark: 4 the strongest (and dearest), 1 light and quick. Stealth models,
 * whose maker is not named, have no level: their strength is not known yet.
 */

export type BlurbLevel = 1 | 2 | 3 | 4 | null;
export interface ModelBlurb {
  level: BlurbLevel;
  /** What it is and what it does well. */
  can: string;
  /** The kind of job to give it. */
  bestFor: string;
  /** models.dev's own description, not one written for this floor: no level to show. */
  fromModelsDev?: true;
}

type Words = { can: string; bestFor: string };
interface Entry { level: BlurbLevel; en: Words; ar: Words }

const STEALTH: Entry = {
  level: null,
  en: {
    can: "Stealth model: its maker isn't named and it's free for a limited time, so how strong it is isn't known yet.",
    bestFor: 'Low-risk tasks, to try it out and compare.'
  },
  ar: {
    can: 'موديل «سري»: الشركة اللي عاملاه مش معلنة ومجاني لفترة محدودة، فقوته لسه مش معروفة.',
    bestFor: 'مهام مش حساسة، عشان تجرّبه وتقارنه بغيره.'
  }
};

const ENTRIES: Record<string, Entry> = {
  'claude-fable-5-2': {
    level: 4,
    en: {
      can: "Anthropic's strongest model here: the hardest reasoning and long, many-step agent work.",
      bestFor: 'Big refactors, stubborn bugs, system design, long tasks on its own. Costly: keep it for hard work.'
    },
    ar: {
      can: 'أقوى موديل عندك من Anthropic: أصعب التفكير والشغل الطويل اللي فيه خطوات كتير.',
      bestFor: 'التعديلات الكبيرة، البجز الصعبة، تصميم النظام، والمهام الطويلة لوحده. غالي: خليه للشغل الصعب.'
    }
  },
  'claude-opus-5-5': {
    level: 4,
    en: {
      can: "Anthropic's model for long-running agent coding and knowledge work: very strong and steady.",
      bestFor: 'Leading the team, planning, reviewing, long coding sessions.'
    },
    ar: {
      can: 'موديل Anthropic للبرمجة والشغل الطويل كوكيل: قوي جداً وثابت.',
      bestFor: 'قيادة الفريق، التخطيط، المراجعة، وجلسات البرمجة الطويلة.'
    }
  },
  'claude-sonnet-5-5': {
    level: 3,
    en: {
      can: 'The fast Claude for everyday coding, agents and writing: strong, at half the price of Opus.',
      bestFor: 'Day-to-day coding, fixes, tests and docs.'
    },
    ar: {
      can: 'Claude السريع للبرمجة اليومية وشغل الوكلاء والكتابة: قوي وبنص سعر Opus.',
      bestFor: 'البرمجة اليومية، الإصلاحات، الاختبارات، والتوثيق.'
    }
  },
  'claude-haiku-5-5': {
    level: 2,
    en: {
      can: 'The fastest, cheapest Claude: quick answers, sorting and light agent work, with a 1M-token memory; reads images and PDF.',
      bestFor: 'Small, clear tasks in bulk: triage, summaries, renames, quick checks. Saves the dearer Claudes for hard work.'
    },
    ar: {
      can: 'أسرع وأرخص Claude: ردود سريعة وتصنيف وشغل وكلاء خفيف، بذاكرة مليون توكن، ويقرا صور وPDF.',
      bestFor: 'المهام الصغيرة الواضحة بالكوم: فرز، تلخيص، إعادة تسمية، فحص سريع. يوفّر Claude الأغلى للشغل الصعب.'
    }
  },
  'gpt-6.2-sol': {
    level: 3,
    en: {
      can: "OpenAI's efficient reasoning model for everyday work, many-step agent workflows and coding.",
      bestFor: 'Coding and many-step tasks; a second opinion next to Claude.'
    },
    ar: {
      can: 'موديل OpenAI للتفكير بكفاءة: الشغل اليومي، المهام اللي فيها خطوات كتير، والبرمجة.',
      bestFor: 'البرمجة والمهام متعددة الخطوات، ورأي تاني جنب Claude.'
    }
  },
  'gpt-6-luna': {
    level: 2,
    en: {
      can: "OpenAI's most efficient model, for focused tasks in large numbers. Very cheap.",
      bestFor: 'Small, clear jobs in bulk: renames, summaries, quick checks.'
    },
    ar: {
      can: 'أوفر موديل من OpenAI، للمهام المحددة لما تكون كتير. رخيص جداً.',
      bestFor: 'المهام الصغيرة الواضحة بالكوم: إعادة تسمية، تلخيص، فحص سريع.'
    }
  },
  'gemini-4-hydrogen': {
    level: 3,
    en: {
      can: "Google's Gemini 4 for everyday coding and agent work, with a 1M-token memory; reads images, video, audio and PDF.",
      bestFor: 'Large files and mixed media (screenshots, video, audio), and coding.'
    },
    ar: {
      can: 'Gemini 4 من Google للبرمجة اليومية وشغل الوكلاء، بذاكرة مليون توكن، ويقرا صور وفيديو وصوت وPDF.',
      bestFor: 'الملفات الكبيرة والوسائط (صور الشاشة، فيديو، صوت)، والبرمجة.'
    }
  },
  'deepseek-v4.1-flash': {
    level: 2,
    en: {
      can: "DeepSeek's fast open model, updated for better reasoning, coding and agent work; reads images. Free.",
      bestFor: 'Everyday coding and reasoning at no cost.'
    },
    ar: {
      can: 'موديل DeepSeek السريع المفتوح، اتحسّن في التفكير والبرمجة وشغل الوكلاء، ويقرا صور. مجاني.',
      bestFor: 'البرمجة والتفكير اليومي من غير تكلفة.'
    }
  },
  'mimo-v2.6-flash': {
    level: 2,
    en: {
      can: "Xiaomi's fast open model for coding agents and long automations; reads images, audio and video. Free.",
      bestFor: 'Long automations, and work with images or video.'
    },
    ar: {
      can: 'موديل Xiaomi السريع المفتوح لوكلاء البرمجة والأتمتة الطويلة، ويقرا صور وصوت وفيديو. مجاني.',
      bestFor: 'الأتمتة الطويلة، والشغل اللي فيه صور أو فيديو.'
    }
  },
  'big-pickle': {
    level: 2,
    en: {
      can: 'A reasoning model for careful analysis, step-by-step problem solving and tool use. Text only, free.',
      bestFor: 'Thinking a problem through, one step at a time.'
    },
    ar: {
      can: 'موديل تفكير للتحليل المتأني وحل المشاكل خطوة بخطوة واستخدام الأدوات. نص بس، ومجاني.',
      bestFor: 'إنه يفكّر في مشكلة خطوة بخطوة.'
    }
  },
  'flint-40b': {
    level: 1,
    en: {
      can: 'A small open model (about 2.5B parameters at work at a time) made for coding agents: quick but light. Free.',
      bestFor: 'Simple, well-defined coding chores.'
    },
    ar: {
      can: 'موديل مفتوح صغير (حوالي 2.5 مليار معامل شغالين في المرة) معمول لوكلاء البرمجة: سريع بس خفيف. مجاني.',
      bestFor: 'مهام برمجة بسيطة وواضحة.'
    }
  },
  'hy4-flash': {
    level: 2,
    en: {
      can: "Tencent's lower-cost Hy4 for everyday agent and office tasks; reads images, 1M-token memory. Free.",
      bestFor: 'Everyday tasks and reading large files.'
    },
    ar: {
      can: 'النسخة الأرخص من Hy4 بتاعة Tencent للمهام اليومية والمكتبية، يقرا صور وذاكرته مليون توكن. مجاني.',
      bestFor: 'المهام اليومية وقراءة الملفات الكبيرة.'
    }
  },
  'nemotron-3.5-lightning': {
    level: 1,
    en: {
      can: "NVIDIA's fast model for routine agent work done reliably. Text only, free.",
      bestFor: 'Quick, routine steps.'
    },
    ar: {
      can: 'موديل NVIDIA السريع للشغل الروتيني بثبات. نص بس، ومجاني.',
      bestFor: 'الخطوات السريعة الروتينية.'
    }
  },
  'nemotron-3.5-super-vl': {
    level: 2,
    en: {
      can: "NVIDIA's vision reasoning model: text, images and video, with tool use and a 1M-token memory. Free.",
      bestFor: 'Work that needs a look at screenshots or pictures.'
    },
    ar: {
      can: 'موديل NVIDIA للتفكير مع الصور: نص وصور وفيديو، ويستخدم الأدوات، وذاكرته مليون توكن. مجاني.',
      bestFor: 'الشغل اللي محتاج يبص على صور الشاشة أو الصور.'
    }
  },
  'subq-savant-1.4': {
    level: 2,
    en: {
      can: "Subquadratic's long-reading model: takes in up to 4M tokens at once, with tools. Beta, free.",
      bestFor: 'Reading a whole large project or huge documents in one go.'
    },
    ar: {
      can: 'موديل Subquadratic للقراءة الطويلة جداً: ياخد لحد 4 مليون توكن مرة واحدة، ويستخدم الأدوات. تجريبي ومجاني.',
      bestFor: 'قراءة مشروع كبير كله أو مستندات ضخمة مرة واحدة.'
    }
  },
  'tinsel-alpha': STEALTH,
  'iceman': STEALTH,
  'seaglass-alpha': STEALTH,
  'tidepool-alpha': STEALTH
};

/** "opencode/deepseek-v4.1-flash-free" → "deepseek-v4.1-flash"; "gemini-4-hydrogen-high" → "gemini-4-hydrogen". */
export function blurbKey(model: string | undefined): string {
  let m = (model ?? '').trim().toLowerCase();
  m = m.slice(m.lastIndexOf('/') + 1);
  m = m.replace(/-free$/, '');
  if (!ENTRIES[m]) m = m.replace(/-(?:none|minimal|low|medium|high|xhigh|max)$/, '');
  return m;
}

/** The blurb for a model in the person's language (Arabic, else English), or
 *  models.dev's own description when this floor has none written for it. */
export function modelBlurb(model: string | undefined, language: string | undefined, fallbackDescription?: string | null): ModelBlurb | null {
  const entry = ENTRIES[blurbKey(model)];
  if (entry) {
    const w = (language ?? '').toLowerCase().startsWith('ar') ? entry.ar : entry.en;
    return { level: entry.level, can: w.can, bestFor: w.bestFor };
  }
  const d = fallbackDescription?.trim();
  return d ? { level: null, can: d, bestFor: '', fromModelsDev: true } : null;
}
