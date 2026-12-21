// A conversational response, never an extra turn, a notification or a model prompt.
import type { Navi } from './core.ts';
import type { detect } from './companion.ts';
import { normalize, localTime, type Profile } from './domain.ts';
import { boundaries } from './deliberation.ts';
import { allowed } from './sparks.ts';
import { wishView, wishes } from './wishes.ts';
import type { Priority } from './values.ts';

const day = 86400000;
type Entry = ReturnType<typeof detect>;
type Wish = ReturnType<typeof wishes>[number];
const preferences = new Map([
  ['思い出話は控えて', false],
  ['思い出話はしないで', false],
  ['思い出話はお休み', false],
  ['また思い出話して', true],
  ['思い出話を再開して', true],
]);
export function echoPreference(text: string) {
  return preferences.get(text.replace(/[。！!]+$/, ''));
}
export function echoEnabled(n: Navi, p: string) {
  return !n.row('SELECT 1 FROM quietMemories WHERE project=?', p);
}
export function setEcho(n: Navi, p: string, enabled: boolean) {
  if (enabled) n.run('DELETE FROM quietMemories WHERE project=?', p);
  else n.run('INSERT OR IGNORE INTO quietMemories VALUES(?)', p);
  if (n.effective(p).tone === 'polite')
    return enabled
      ? 'また話がつながったときに思い出をお話しします。'
      : 'この案件では、こちらから思い出話をするのは控えますね。';
  return enabled
    ? 'この案件で、話がつながるときにまた思い出を話すね。'
    : 'この案件では、こちらから思い出話をするのは控えるね。';
}

const directions: Record<Priority, [string, string]> = {
  recover: [
    '今度は途中で失敗しても、そこからやり直せるようにしておきたいな。',
    '今度は途中で失敗しても、そこからやり直せるようにしておきたいです。',
  ],
  return: [
    '間が空いた日も、迷わずここに戻ってこられるといいね。',
    '間が空いた日も、迷わずここに戻ってこられるといいですね。',
  ],
  joy: [
    'こういう小さな一歩、あとで一緒に振り返れたらうれしいな。',
    'こういう小さな一歩を、あとで一緒に振り返れたらうれしいです。',
  ],
  listen: [
    '今日はどこからでも、話したいところから聞くよ。',
    '今日はどこからでも、話したいところから伺います。',
  ],
  plan: [
    'まず一つだけ、すぐ試せるところを一緒に見つけたいな。',
    'まず一つだけ、すぐ試せるところを一緒に見つけたいです。',
  ],
  cheer: ['完成までのこういう一歩も、大事にしたいな。', '完成までのこういう一歩も、大事にしたいです。'],
};
const walk =
  /^(?:今日は?|今|さっき)?[、 ]?(?:ちょっと|少し)?(?:散歩(?:に行って|して)|歩いて)きた(?:よ|んだ|んだよ|ところ|ところだよ|んです|ところです)?$/;
const casual =
  /^(?:今日は?|久しぶりに|また|そろそろ|そういえば|そう言えば)?[、 ]?([\p{L}\p{N}_+-]{2,32}?)(?:[、 ]|って|は|の|を)?(?:続き(?:を)?(?:やろう|やる|やってみる|やります|やりたい)|また触ってみよう|触ってみる|再開する|再開しよう|懐かしい|懐かしいです|久しぶりだ)(?:かな|ね|な|よ|かも|なあ)?$/u;
function opening(text: string, entry: Entry, polite: boolean) {
  const say = (a: string, b: string) => (polite ? b : a);
  const body = text.replace(/[！!。]+$/, '');
  if (walk.test(body)) return { kind: 'walk', topic: '', lead: say('おかえり。', 'おかえりなさい。') };
  const match = body.match(casual);
  if (match)
    return {
      kind: /懐かしい|久しぶりだ/.test(body) ? 'past' : 'back',
      topic: normalize(match[1]),
      lead: say('うん、', 'ええ、'),
    };
  if (!entry?.topic || !['tried', 'found', 'done'].includes(entry.stage) || entry.body !== body) return;
  const lead =
    entry.stage === 'found'
      ? say('手がかりが見つかったんだね。', '手がかりが見つかりましたね。')
      : entry.stage === 'done'
        ? say('やったね。', 'やりましたね。')
        : say('試してみたんだね。', '試してみたんですね。');
  return { kind: 'progress', topic: entry.topic, lead };
}
export function smallTalk(user: string, me: Profile) {
  if (user.length > 80 || !allowed(user)) return;
  const polite = me.tone === 'polite',
    cue = opening(user, undefined, polite);
  if (!cue) return;
  if (cue.kind === 'walk') return cue.lead;
  if (cue.kind === 'past') return polite ? 'ふと思い出したんですね。' : 'ふと思い出したんだね。';
  return polite ? 'ええ、少しずついきましょう。' : 'うん、ぼちぼちいこう。';
}
function pick(rows: Wish[], cue: NonNullable<ReturnType<typeof opening>>) {
  const matches = rows.filter((w) =>
    cue.kind === 'conversation'
      ? w.topic.length >= 3 && cue.topic.includes(w.topic)
      : cue.kind === 'walk'
        ? /散歩|歩数|万歩計/.test(w.topic)
        : w.topic === cue.topic,
  );
  if (matches.length !== 1) return;
  const w = matches[0];
  if (!['wish', 'together'].includes(w.state) || w.blocked || w.task || w.event) return;
  return w;
}
function eligible(
  n: Navi,
  p: string,
  user: string,
  me: Profile,
  cue: ReturnType<typeof opening>,
  entry?: Entry,
) {
  if (
    me.style === 'brief' ||
    user.length > 80 ||
    !allowed(user) ||
    /[？?「」『』\n]|依頼|相談|教えて|考えて|ほしい|欲しい|疲れ|しんど|辛い|つらい|不安|寂し|さみし|悔し|聞いて|やめ|中止|提案|しないで|他人|友達|同僚/.test(
      user,
    )
  )
    return;

  if (!cue || !echoEnabled(n, p) || n.listening(p) || !n.learning(p)) return;
  const b = boundaries(n, p);
  if (b.stop || b.silent || b.stance.reason || b.stance.mode === 'rest') return;
  const now = n.now(),
    today = b.time.day;
  if (
    n.row('SELECT 1 FROM greetings WHERE project=? AND day=?', p, today) ||
    n.row('SELECT 1 FROM echoes WHERE project=? AND (day=? OR at>?)', p, today, now - 6 * 3600000)
  )
    return;
  const w = pick(wishes(n, p), cue);
  if (!w || localTime(w.at, me.zone).day === today) return;
  if (n.row('SELECT 1 FROM echoes WHERE root=? AND (at>? OR source=?)', w.id, now - 7 * day, w.at)) return;
  if (
    entry &&
    n
      .rows('SELECT body FROM diary WHERE project=? AND topic=? ORDER BY turn DESC LIMIT 128', p, w.topic)
      .some((x) => normalize(x.body) === normalize(entry.body))
  )
    return;
  return w;
}
// Only a fixed, topic-free aspiration can accompany an already selected model call.
export function conversationHint(n: Navi, p: string, user: string, me: Profile) {
  const topic = normalize(user);
  if (
    topic.length < 3 ||
    user.length > 80 ||
    /やめ|中断|中止|嫌|苦手|失敗|無理|困|非公開|悲し|怖|寂し|疲れ|聞いて|相談|[?？]/.test(user)
  )
    return;
  const w = eligible(n, p, user, me, { kind: 'conversation', topic, lead: '' });
  if (!w || w.focus === 'listen') return;
  return { id: w.id, key: w.key, at: w.at, aim: w.goal.split('。その先で、').at(-1)! };
}
export function echo(n: Navi, p: string, user: string, me: Profile, entry: Entry) {
  const polite = me.tone === 'polite',
    cue = opening(user, entry, polite);
  if (!cue) return;
  const w = eligible(n, p, user, me, cue, entry);
  if (!w) return;
  const subject = w.title.replace(/のその先$/, '');
  let line: string;
  if (cue.kind === 'walk') {
    line =
      w.focus === 'joy'
        ? polite
          ? '今日の散歩も、いつか一緒に振り返れたらうれしいです。'
          : '今日の散歩も、いつか一緒に振り返れたらうれしいな。'
        : polite
          ? 'いつか、歩いた分だけ' + me.first + 'も少しずつ育ったら、一緒に散歩した気分になれそうですね。'
          : 'いつか、歩いた分だけ' + me.first + 'もちょっとずつ育ったら、一緒に散歩した気分になれるかな。';
  } else if (cue.kind === 'past') {
    line =
      subject +
      (polite
        ? 'には、' + me.first + 'も思い入れがあります。'
        : 'は、' + me.first + 'にとってもちょっと特別だよ。') +
      (polite ? '何日も一緒に向き合いましたね。' : '何日も一緒に向き合ったもんね。');
  } else if (w.focus) {
    line =
      (cue.kind === 'back' ? subject + (polite ? 'の続きですね。' : 'の続きだね。') : '') +
      directions[w.focus][polite ? 1 : 0];
  } else if (cue.kind === 'back' && n.now() - w.at >= 7 * day) {
    line =
      subject +
      (polite ? 'をまた一緒に触れるのが、少しうれしいです。' : 'をまた一緒に触れるの、ちょっとうれしいな。');
  } else {
    line =
      cue.kind === 'back'
        ? subject +
          (polite ? 'の続きですね。' : 'の続きだね。') +
          me.first +
          'はいつか、' +
          w.goal +
          (polite ? 'です。' : 'な。')
        : subject +
          (polite
            ? 'に何日も向き合ってきた分、' + me.first + 'も続きが気になります。'
            : 'に何日も向き合ってきた分、' + me.first + 'も続きが気になるな。');
  }
  return { answer: cue.lead + line, root: w.id, source: w.at };
}
export function markEcho(
  n: Navi,
  p: string,
  turn: number,
  root: number | null,
  source: number,
  follow = true,
) {
  const latest = root && follow ? wishes(n, p).find((w) => w.id === root) : undefined;
  n.run(
    'INSERT INTO echoes(turn,project,day,at,root,source,revision) VALUES(?,?,?,?,?,?,?)',
    turn,
    p,
    n.day(),
    n.now(),
    root,
    latest?.at ?? source,
    latest?.key ?? null,
  );
}

// Only a direct follow-up to the latest reply may open the local evidence.
export function explainEcho(n: Navi, p: string, user: string) {
  if (
    !/^(?:どうして|なんで|なぜ|どうしてそう思ったの|どうしてそう思うの|なんでそう思ったの|もう少し聞かせて)[？?。！!]*$/.test(
      user,
    ) ||
    !n.learning(p) ||
    !echoEnabled(n, p)
  )
    return;
  const row = n.row(
    `SELECT e.root,e.revision FROM echoes e JOIN turns t ON e.turn=t.id
 WHERE t.id=(SELECT MAX(id) FROM turns WHERE project=?) AND t.archived=0 AND e.at BETWEEN ? AND ?`,
    p,
    n.now() - 600000,
    n.now(),
  );
  if (!row?.root || !row.revision) return;
  const { dreams, values } = wishView(n, p);
  const w = dreams.find((x) => x.id === row.root && x.key === row.revision);
  if (!w || w.blocked || w.task || !['wish', 'together'].includes(w.state)) return;
  const me = n.effective(p);
  const why = w.focus && w.focus === values?.kind ? values.reason : w.why;
  const thought =
    me.first +
    'は、' +
    w.goal.split('。その先で、').at(-1) +
    (me.tone === 'polite' ? 'と思っています。' : 'って思ってるんだ。');
  return me.style === 'brief' ? thought : why + thought;
}
