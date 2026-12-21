export class InputError extends Error {}
export function check(ok: unknown, why = '入力を確認してください。'): asserts ok {
  if (!ok) throw new InputError(why);
}
export function str(x: unknown, limit = 200): string {
  check(typeof x === 'string' && x.trim() && x.length <= limit && !x.includes('\0'));
  return x.trim();
}
export function choice<T extends string>(x: unknown, values: readonly T[]): T {
  check(values.includes(x as T));
  return x as T;
}
export function number(x: unknown, min = 1, max = Number.MAX_SAFE_INTEGER) {
  check(typeof x === 'number' && Number.isSafeInteger(x) && x >= min && x <= max);
  return x;
}
export const defaults = {
  name: 'ナギ',
  owner: '',
  first: '私',
  tone: 'casual',
  style: 'normal',
  character: '好奇心旺盛で落ち着いた開発の相棒。根拠を大切にし、迷ったら小さな実験を提案する。',
  zone: 'Asia/Tokyo',
  quietStart: 23,
  quietEnd: 8,
  cooldown: 15,
  daily: 4,
  proactive: true,
};
export type Profile = typeof defaults;
export function validate(p: Profile): Profile {
  try {
    new Intl.DateTimeFormat('ja', { timeZone: str(p.zone, 64) });
  } catch {
    throw new InputError('タイムゾーンが不正です。');
  }
  check(typeof p.proactive === 'boolean');
  return {
    name: str(p.name, 30),
    owner: p.owner === '' ? '' : str(p.owner, 30),
    first: str(p.first, 12),
    tone: choice(p.tone, ['casual', 'polite']),
    style: choice(p.style, ['normal', 'brief', 'steps']),
    character: str(p.character, 500),
    zone: p.zone,
    quietStart: number(p.quietStart, 0, 23),
    quietEnd: number(p.quietEnd, 0, 23),
    cooldown: number(p.cooldown, 0, 1440),
    daily: number(p.daily, 1, 30),
    proactive: p.proactive,
  };
}
export const lessons = {
  brief: '結論から短く答える',
  steps: '手順を番号付きで説明する',
  polite: '丁寧な言葉で話す',
  casual: '親しみのある言葉で話す',
  sparse: '自発的な声かけの間隔を最低60分にする',
} as const;
export type Lesson = keyof typeof lessons;
export const keys = Object.keys(lessons) as Lesson[];
export const dimension = (k: Lesson) =>
  k === 'sparse' ? 'cooldown' : ['brief', 'steps'].includes(k) ? 'style' : 'tone';
export function adapt(p: Profile, active: Lesson[]) {
  const a = { ...p };
  for (const k of active) {
    if (k === 'sparse') a.cooldown = Math.max(60, a.cooldown);
    else if (k === 'brief' || k === 'steps') a.style = k;
    else a.tone = k;
  }
  return a;
}
export function feedback(text: string): Lesson | undefined {
  if (/^(?:次からは?|もっと)?(?:短く|簡潔に|手短に)(?:して|答えて|お願い)?[。！!]*$/.test(text))
    return 'brief';
  if (/^(?:次からは?)?(?:手順で|番号付きで)(?:説明して|教えて|答えて)?[。！!]*$/.test(text)) return 'steps';
  if (/^(?:敬語で|丁寧に)(?:話して|お願い)?[。！!]*$/.test(text)) return 'polite';
  if (/^(?:タメ口で|くだけて)(?:話して|お願い)?[。！!]*$/.test(text)) return 'casual';
  if (/^(?:通知|声かけ)を減らして[。！!]*$/.test(text)) return 'sparse';
}
export const states = {
  idle: '実行前',
  starting: '起動中',
  working: '作業中',
  saving: '結果を保存中',
  waiting: '実行枠待ち',
  stopping: '停止処理中',
  reconciling: '照合中',
  verifying: '検証中',
  'verification-wait': '検証待ち',
  attention: '記録の確認が必要',
  review: '成果のレビュー待ち',
  accepted: '受入済み（反映は未確認）',
  applying: '反映中',
  applied: '反映済み',
  restoring: '復元中',
  'rolled-back': '反映取消済み',
  unknown: '状態不明',
};
export type State = keyof typeof states;
export const isPrompt = (s: State) => ['review', 'attention', 'verification-wait'].includes(s);
export function parseSnapshot(v: any, now: number) {
  check(v?.schema === 'negi-navi-status/1');
  const key = choice(v.key, Object.keys(states) as State[]);
  if (key === 'unknown') return { key, at: now, expires: now };
  const at = Date.parse(str(v.observedAt, 40)),
    expires = Date.parse(str(v.expiresAt, 40));
  check(
    at <= now + 10000 && expires > now && expires > at && expires - at <= 120000,
    '状態の有効期限を確認してください。',
  );
  return { key, at, expires };
}
let priorZone: string | undefined, priorFormat: Intl.DateTimeFormat | undefined;
export function localTime(now: number, zone: string) {
  const fmt =
    priorFormat && zone === priorZone
      ? priorFormat
      : new Intl.DateTimeFormat('sv-SE', {
          timeZone: zone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          hourCycle: 'h23',
        });
  priorZone = zone;
  priorFormat = fmt;
  const p = Object.fromEntries(fmt.formatToParts(now).map((i) => [i.type, i.value]));
  return { hour: +p.hour, day: p.year + p.month + p.day };
}
export function quiet(h: number, p: Profile) {
  return p.quietStart <= p.quietEnd
    ? h >= p.quietStart && h < p.quietEnd
    : h >= p.quietStart || h < p.quietEnd;
}
export function normalize(s: string) {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 96))
    .replace(/[\p{P}\p{Z}\s]/gu, '');
}
// Rank only current entries. No external embeddings or summaries.
export function rank(q: string, key: string, body: string) {
  const needle = normalize(q),
    k = normalize(key),
    b = normalize(body);
  if (!needle) return 0;
  if (k === needle) return 100;
  if (k.includes(needle) || b.includes(needle)) return 80;
  if (k.length >= 2 && needle.includes(k)) return 65;
  const grams = new Set(Array.from({ length: needle.length - 1 }, (_, i) => needle.slice(i, i + 2)));
  const hits = [...grams].filter((g) => k.includes(g) || b.includes(g)).length;
  return hits >= 2 ? (50 * hits) / grams.size : 0;
}

// The chat response and the interruption policy must recognize the same requests.
export function supportIntent(s: string) {
  if (
    /^(?:(?:一人|ひとり|独り)で(?:開発|作業)(?:してると|していると|するのは|してて)|個人開発(?:って|は))、?(?:ちょっと|やっぱり|なんか)?(?:寂しい|さみしい|孤独だ)(?:ね|な|なあ|よ|です)?[。！!]*$/.test(
      s,
    )
  )
    return 'listen';
  if (/^(今日はここまで|もう寝る|おやすみ|今日は休む|今日はおしまい|今日はもう休む)[。！!]*$/.test(s))
    return 'rest';
  if (
    /^(?:今日は|今は|ちょっと|ただ|もう|まだ)*(?:話を聞いて|聞いてほしい|聞いてほしいだけ|聞いてくれる|話を聞いてほしい|疲れた|しんどい|つらい|辛い|寂しい|さみしい|何もできなかった|何も進まなかった|そっとしておいて)[。！？!?]*$/.test(
      s,
    )
  )
    return 'listen';
}
