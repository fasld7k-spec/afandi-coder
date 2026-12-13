// Records a few short Egyptian Arabic lines for every agent on the floor with ElevenLabs, into
// <harness home>/voices/<agent id>/<n>.mp3. The floor plays one at random when an agent is clicked.
//
//   node tools/voices/record-voices.cjs            (only agents with no clips yet)
//   node tools/voices/record-voices.cjs --force    (record everyone again)
//   node tools/voices/record-voices.cjs --dry      (print what it would record and the characters it costs)
//   node tools/voices/record-voices.cjs --moods    (the lines by state: <mood>-<n>.mp3, two per mood;
//                                                   with --dry to price them, --force to record again)
//
// Voice by state (plan 2026-12-09, phase 6): the app asks for a clip of the agent's mood
// (shared/voiceMood.ts: idle, start, working, almost, blocked, waiting, done) and plays a
// `<mood>-*.mp3` when there is one, else one of the older numbered clips. Recording the mood
// lines costs ElevenLabs characters (about 400 an agent, some 8,500 for a floor of 21; --dry prints the exact sum): only with the owner's yes.
//
// The key is read from the owner's key file and never printed. Library voices not yet on the account
// are added first (they do not use the clone slots).
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOME = process.env.HARNESS_HOME || path.join(os.homedir(), 'HarnessAgents');
const ROSTER = path.join(HOME, 'roster.json');
const OUT = path.join(HOME, 'voices');
const MODEL = 'eleven_multilingual_v2';
const force = process.argv.includes('--force');
const dry = process.argv.includes('--dry');
const moods = process.argv.includes('--moods');

// Voice per agent name: Egyptian voices on the account (one library voice, added if missing).
const VOICES = {
  'Eng. Sayed': 'fCbDHJoEtU6DEDqiP41q', Omar: 'oOge1k8044i7H9hCreX6', Ali: 'x6fvBLXv9YxzoVJQ0wp6',
  Mahmoud: '9SPZl4Mlgwj7QT4gVprb', Yasser: 'VMy40598IGgDeaOE8phq', Hany: 'OFHP1Qg30FPoNfkUFFlA',
  Adel: 'Ojb0nFbyzZn95u0i5a5p', Sherif: '5REPlS2Ja1VZ7zNA0ykn', Khaled: 'BEK0cM5ocuhluB2yKvMa',
  Youssef: 'PmRaqkJ2uk3Y9jrp9UjJ', Hassan: 'Jez3JdhBInQTvlAvDOWR', Ahmed: 'QvNF0qyyt1Tuy1YAmnzH',
  Karim: 'IES4nrmZdUBHByLBde0P', Tarek: 'K5VVBL1TJZurn15qJlLD', Mostafa: 'BAcyfIOQmiuLCZbzasVg',
  Mariam: 'L10lEremDiJfPicq5CPh', Hoda: 'meAbY2VpJkt1q46qk56T', 'Hoda 2': '6aXW46RTUz6Y2lkBGQ1a',
  Fatma: 'mS4cERRqrNy5Kmlx8Udf', Nour: 'YwQu4f7UeJh7h0uWMnEn', Salma: 'Vu9gRjkR23ZG8EWrSmnj',
};
const LIBRARY = { L10lEremDiJfPicq5CPh: '7398804d9eaf2f463899a907587c33a390591775784f87857b6d0e1e4e3e66f6' };
const WOMEN = new Set(['Mariam', 'Hoda', 'Hoda 2', 'Fatma', 'Nour', 'Salma']);
const ARABIC = { 'Eng. Sayed': 'م. سيد', Omar: 'عمر', Ali: 'علي', Mahmoud: 'محمود', Yasser: 'ياسر', Hany: 'هاني', Adel: 'عادل',
  Sherif: 'شريف', Khaled: 'خالد', Youssef: 'يوسف', Hassan: 'حسن', Ahmed: 'أحمد', Karim: 'كريم', Tarek: 'طارق', Mostafa: 'مصطفى',
  Mariam: 'مريم', Hoda: 'هدى', 'Hoda 2': 'هدى', Fatma: 'فاطمة', Nour: 'نور', Salma: 'سلمى' };

const BOSS = [
  'أيوه، م. سيد معاك. قولّي المطلوب وأنا أوزّع الشغل على الفريق.',
  'الدنيا تمام، الفريق كله شغال على المهام.',
  'ثواني، أشوف مين فاضي وأديله المهمة.',
  'خلّينا نخلّص الشغل ده النهارده إن شاء الله.',
];
const MEN = [
  'أيوه يا فندم، {n} معاك. تحت أمرك.', 'شغال أهو، ثواني وأخلّص.', 'تمام يا فندم، اعتبره اتعمل.',
  'إيه الأخبار؟ في مهمة جديدة؟', 'الكود نضيف والتيستات خضرا، الحمد لله.', 'خلّيني أركّز شوية، قرّبت أخلّص.',
  'قهوة الأول، وبعدين نكمّل.', 'صباح الفل! جاهز للشغل.',
];
const WOMEN_LINES = [
  'أيوه يا فندم، {n} معاك. تحت أمرك.', 'شغالة أهو، ثواني وأخلّص.', 'تمام يا فندم، اعتبره اتعمل.',
  'إيه الأخبار؟ في مهمة جديدة؟', 'الكود نضيف والتيستات خضرا، الحمد لله.', 'خلّيني أركّز شوية، قرّبت أخلّص.',
  'قهوة الأول، وبعدين نكمّل.', 'صباح الفل! جاهزة للشغل.',
];

// The lines by state, two per mood (the same seven as shared/voiceMood.ts VOICE_MOODS).
const MOOD_LINES = {
  boss: {
    idle: ['الفريق مرتاح دلوقتي، قولّي عايز نشتغل على إيه.', 'مفيش حاجة مستعجلة، أنا جاهز للمهمة الجاية.'],
    start: ['لسه موزّع الشغل، الفريق بيبتدي.', 'ابتدينا، لسه الطريق طويل.'],
    working: ['الفريق شغال، وأنا متابع معاهم.', 'الشغل ماشي، كل واحد في مهمته.'],
    almost: ['قرّبنا نخلّص، فاضل لمسات أخيرة.', 'الشغل على وشك يخلص يا فندم.'],
    blocked: ['في حاجة واقفة، محتاج قرارك.', 'الشغل متعطّل، لازم نحلّها الأول.'],
    waiting: ['في سؤال مستنّي ردّك يا فندم.', 'محتاج رأيك قبل ما نكمّل.'],
    done: ['الفريق خلّص المطلوب يا فندم.', 'كله اتسلّم، مستنيين المهمة الجاية.'],
  },
  men: {
    idle: ['فاضي دلوقتي، لو في مهمة ابعتهالي.', 'مستنّي الشغل الجاي يا فندم.'],
    start: ['لسه بادئ، قدّامي شغل كتير.', 'يا دوب ابتديت، ادّيني شوية وقت.'],
    working: ['شغال أهو، ماشي كويس.', 'في نص الشغل، كله تمام.'],
    almost: ['قرّبت أخلّص، فاضل حاجة بسيطة.', 'خلاص على الآخر، دقايق وأسلّم.'],
    blocked: ['أنا واقف، في حاجة معطّلاني.', 'محتاج مساعدة، مش عارف أكمّل.'],
    waiting: ['مستنّي ردّك يا فندم.', 'في سؤال مستنّيك، بُصّ عليه لما تفضى.'],
    done: ['خلّصت يا فندم، الشغل جاهز.', 'تمام، اتعمل واتراجع.'],
  },
  women: {
    idle: ['فاضية دلوقتي، لو في مهمة ابعتهالي.', 'مستنّية الشغل الجاي يا فندم.'],
    start: ['لسه بادئة، قدّامي شغل كتير.', 'يا دوب ابتديت، ادّيني شوية وقت.'],
    working: ['شغالة أهو، ماشية كويس.', 'في نص الشغل، كله تمام.'],
    almost: ['قرّبت أخلّص، فاضل حاجة بسيطة.', 'خلاص على الآخر، دقايق وأسلّم.'],
    blocked: ['أنا واقفة، في حاجة معطّلاني.', 'محتاجة مساعدة، مش عارفة أكمّل.'],
    waiting: ['مستنّية ردّك يا فندم.', 'في سؤال مستنّيك، بُصّ عليه لما تفضى.'],
    done: ['خلّصت يا فندم، الشغل جاهز.', 'تمام، اتعمل واتراجع.'],
  },
};

/** The mood lines for one agent: [{ mood, n, text }], files `<mood>-<n>.mp3`. */
function moodLinesFor(name) {
  const table = name === 'Eng. Sayed' ? MOOD_LINES.boss : WOMEN.has(name) ? MOOD_LINES.women : MOOD_LINES.men;
  const out = [];
  for (const [mood, lines] of Object.entries(table)) lines.forEach((text, i) => out.push({ mood, n: i + 1, text }));
  return out;
}

function linesFor(name, i) {
  if (name === 'Eng. Sayed') return BOSS;
  const pool = WOMEN.has(name) ? WOMEN_LINES : MEN;
  // the greeting, then three others, a different three for each agent
  const rest = pool.slice(1);
  const pick = [0, 1, 2].map((k) => rest[(i * 3 + k * 2) % rest.length]);
  return [pool[0].replace('{n}', ARABIC[name] || name), ...new Set(pick)];
}

function key() {
  const k = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (k) return k;
  throw new Error('set ELEVENLABS_API_KEY');
}

async function api(method, url, body, k, raw = false) {
  const res = await fetch('https://api.elevenlabs.io' + url, {
    method, headers: { 'xi-api-key': k, 'content-type': 'application/json', accept: raw ? 'audio/mpeg' : 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url.split('?')[0]} → ${res.status} ${(await res.text()).slice(0, 200)}`);
  return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

async function main() {
  const roster = JSON.parse(fs.readFileSync(ROSTER, 'utf8'));
  const agents = roster.agents.filter((a) => !a.archived && VOICES[a.name]);
  const jobs = [];
  agents.forEach((a, i) => {
    const dir = path.join(OUT, a.id);
    if (moods) {
      for (const m of moodLinesFor(a.name)) {
        const file = path.join(dir, `${m.mood}-${m.n}.mp3`);
        if (force || !fs.existsSync(file)) jobs.push({ a, dir, text: m.text, file });
      }
      return;
    }
    if (!force && fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.mp3'))) return;
    linesFor(a.name, i).forEach((text, n) => jobs.push({ a, dir, text, file: path.join(dir, `${n + 1}.mp3`) }));
  });
  const chars = jobs.reduce((s, j) => s + j.text.length, 0);
  console.log(`${jobs.length} clips for ${new Set(jobs.map((j) => j.a.id)).size} agents, ${chars} characters`);
  if (dry) { for (const j of jobs) console.log(j.a.name, '|', j.text); return; }
  if (!jobs.length) return;
  const k = key();
  const sub = await api('GET', '/v1/user/subscription', null, k);
  const left = sub.character_limit - sub.character_count;
  console.log(`balance: ${left} characters left`);
  if (left < chars + 500) throw new Error('not enough characters left this month');
  const mine = new Set((await api('GET', '/v2/voices?page_size=100', null, k)).voices.map((v) => v.voice_id));
  for (const [vid, owner] of Object.entries(LIBRARY)) {
    if (!mine.has(vid) && jobs.some((j) => VOICES[j.a.name] === vid)) {
      await api('POST', `/v1/voices/add/${owner}/${vid}`, { new_name: `munder_${vid.slice(0, 6)}` }, k);
      console.log('added library voice', vid);
    }
  }
  for (const j of jobs) {
    fs.mkdirSync(j.dir, { recursive: true });
    const audio = await api('POST', `/v1/text-to-speech/${VOICES[j.a.name]}?output_format=mp3_44100_64`, {
      text: j.text, model_id: MODEL, voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true },
    }, k, true);
    fs.writeFileSync(j.file, audio);
    fs.writeFileSync(j.file.replace(/\.mp3$/, '.txt'), j.text);
    console.log('ok', j.a.name, path.basename(j.file));
  }
}

// Loaded by test/voice-mood.test.cjs for its tables: nothing runs then.
if (require.main === module) main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
module.exports = { MOOD_LINES, moodLinesFor, linesFor };
