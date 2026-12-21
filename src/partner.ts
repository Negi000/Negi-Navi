import { reviews, verdict } from './opinions.ts';
import { occupied, consultation } from './daytime.ts';
import { resting, pace } from './policy.ts';
import type { Navi } from './core.ts';
import { check, choice, number } from './domain.ts';
import { safeExcerpt, tags, relation } from './ideas.ts';

const DAY = 86400000;
export const results = {
  tried: '試した',
  adopted: '採用した',
  helpful: '役立った',
  cost: '手間が大きかった',
  miss: '合わなかった',
  none: '評価を取り消す',
};
type Outcome = keyof typeof results;
type History = {
  topic: string;
  helpful: number;
  adopted: number;
  tried: number;
  cost: number;
  miss: number;
  mixed: number;
  unclear: number;
  passed: number;
  delta: number;
};
const empty = (topic: string): History => ({
  topic,
  helpful: 0,
  adopted: 0,
  tried: 0,
  cost: 0,
  miss: 0,
  mixed: 0,
  unclear: 0,
  passed: 0,
  delta: 0,
});
const safe = (s: string) =>
  safeExcerpt(s) &&
  !/(非公開|やめた|中止|嫌い|撤回|見送り|したくない|作らない|不要|しないで|他人|友人|病歴|診断|例文|引用)/.test(
    s,
  );
export function experience(n: Navi, p: string) {
  const map = new Map<string, History>();
  if (!n.learning(p)) return map;
  const rows = n.rows(
    `WITH facts AS (
     SELECT seed,at,result FROM outcomes WHERE result!='none' AND at>?
     UNION ALL SELECT t.seed,t.at,t.result FROM trials t JOIN ideas i ON i.id=t.seed
     WHERE t.at>? AND i.project=? AND t.id IN (SELECT id FROM trials WHERE seed=t.seed ORDER BY id DESC LIMIT 30)
    )
    SELECT s.topic,s.state,group_concat(DISTINCT f.result) votes FROM sparks s JOIN ideas i ON i.id=s.seed
    LEFT JOIN facts f ON f.seed=s.seed WHERE i.project=? AND ((s.state='pass' AND s.at>?) OR f.seed IS NOT NULL)
    GROUP BY s.seed ORDER BY COALESCE(max(f.at),s.at) DESC LIMIT 100`,
    n.now() - 180 * DAY,
    n.now() - 180 * DAY,
    p,
    p,
    n.now() - 180 * DAY,
  );
  for (const row of rows) {
    const x = map.get(row.topic) ?? empty(row.topic);
    if (row.state === 'pass') x.passed++;
    else x[verdict(row.votes.split(',').map((result: string) => ({ result })))]++;
    // Repeated reports for one proposal replace each other. A bookmark, delay or trial is not a success.
    x.delta = Math.max(
      -4,
      Math.min(4, 2 * x.helpful + x.adopted - 2 * x.miss - x.cost - Math.min(1, x.passed)),
    );
    map.set(row.topic, x);
  }
  return map;
}
export function stance(x: History | undefined, polite: boolean) {
  if (!x) return '';
  if (x.mixed)
    return (
      '条件によって結果が分かれたので、今回は同じ入力で二つの条件を比べ' +
      (polite ? 'ましょう。' : 'たいな。')
    );
  if (x.cost > x.helpful)
    return '前に手間が大きかったので、今回は実装前に紙の上で確かめ' + (polite ? 'ましょう。' : 'よう。');
  if (x.miss > x.helpful + x.adopted)
    return (
      '前は合わなかったので、同じ方法を繰り返す前に使う場面を一つに絞り' +
      (polite ? 'ましょう。' : 'たいな。')
    );
  if (x.helpful > x.miss + x.cost)
    return (
      'この話題では以前、役立ったという反応が' + x.helpful + '件' + (polite ? 'ありました。' : 'あったよ。')
    );
  if (x.adopted)
    return (
      'この話題で採用した案があり' +
      (polite ? 'ます。効果は別に確認しましょう。' : 'ます。効果も確かめよう。')
    );
  return '';
}
export function evaluate(n: Navi, p: string, a: any) {
  check(n.learning(p), '自動記憶を再開してください。');
  const e = n.row(
    `SELECT s.seed,r.version,r.result FROM sparks s JOIN ideas i ON i.id=s.seed LEFT JOIN outcomes r ON r.seed=s.seed
 WHERE s.event=? AND i.project=? AND s.state IN ('saved','closed')`,
    number(a.id),
    p,
  );
  check(e && (e.version ?? 0) === number(a.version, 0), '評価が更新されました。読み直してください。');
  const result = choice(a.result, Object.keys(results) as Outcome[]);
  if (e.result === result) return '記録済みです。';
  check(result !== 'none' || e.result);
  n.run(
    `INSERT INTO outcomes(seed,result,at,version) VALUES(?,?,?,1) ON CONFLICT(seed) DO UPDATE SET result=excluded.result,at=excluded.at,version=version+1`,
    e.seed,
    result,
    n.now(),
  );
  n.run('UPDATE settings SET revision=revision+1');
  return result === 'none'
    ? '次の提案への反映を取り消しました。'
    : '「' + results[result] + '」として次の提案に反映します。';
}

export function history(n: Navi, p: string) {
  if (!n.learning(p)) return null;
  const profile = n.effective(p);
  const topics = [...experience(n, p).values()].map((x) => ({
    ...x,
    stance: stance(x, profile.tone === 'polite'),
  }));
  const records = n.rows(
    `SELECT s.event id,s.topic,i.body,s.state,r.result,r.version,r.at FROM sparks s JOIN ideas i ON i.id=s.seed
 LEFT JOIN outcomes r ON r.seed=s.seed WHERE i.project=? AND s.state IN ('saved','closed') ORDER BY max(COALESCE(r.at,s.at),coalesce((SELECT at FROM trials WHERE seed=s.seed ORDER BY id DESC LIMIT 1),0)) DESC LIMIT 40`,
    p,
  );
  const days = n.row("SELECT count(distinct day) n FROM diary WHERE project=? AND stage='done'", p).n;
  const shared =
    days >= 2
      ? '「' +
        p +
        '」で、成果を残せた日が' +
        days +
        '日になりました。' +
        (profile.tone === 'polite'
          ? 'これからも小さな前進を一緒に残したいです。'
          : '少しずつ形になるのを一緒に見られるのがうれしいな。')
      : '';
  const opinions = reviews(
    n,
    p,
    records.map((r) => r.id),
  );
  return { topics, records: records.map((r, i) => ({ ...r, opinion: opinions[i] })), shared, results };
}

export function perspective(n: Navi, p: string, text: string) {
  const profile = n.effective(p),
    polite = profile.tone === 'polite';
  if (!safeExcerpt(text) || /[「」『』]|友人|例文|引用/.test(text)) return;
  const ask = text.replaceAll(profile.name, 'ナビ');
  if (
    /^(?:ナビは)?この(?:プロジェクト|開発|案件)(?:のこと|について|を|、|は)?どう思(?:う|ってる|いますか)[？?。]*$/.test(
      ask,
    )
  ) {
    const wins = n
      .rows("SELECT body,day FROM diary WHERE project=? AND stage='done' ORDER BY turn DESC LIMIT 90", p)
      .filter((x) => safe(x.body));
    const first = wins
      .slice()
      .reverse()
      .find((x) => x.day !== wins[0].day);
    if (!first)
      return polite ? '最初の小さな達成を一緒に見つけたいです。' : '最初の小さな達成を一緒に見つけたいな。';
    return (
      '「' +
      first.body +
      '」から「' +
      wins[0].body +
      '」まで来' +
      (polite ? 'ましたね。' : 'たね。') +
      profile.first +
      'は、少しずつ形になっていくこの過程が好き' +
      (polite ? 'です。' : 'だよ。')
    );
  }
  if (
    /^(?:ナビ|君|あなた)(?:は|なら)?(?:何を大切にしてる|何を大切にしていますか|何が好き|どんな案が好き|どんな提案が好き)[？?。]*$/.test(
      ask,
    )
  ) {
    const best = [...experience(n, p).values()]
      .filter((x) => x.helpful >= 2 && x.delta > 0)
      .sort((a, b) => b.delta - a.delta)[0];
    return (
      profile.first +
      'は、' +
      (best
        ? '「' +
          best.topic +
          '」のように、試した結果が見える案が好き' +
          (polite ? 'です。' : 'だよ。') +
          'この案件で役立ったと教えてもらった案が' +
          best.helpful +
          '件あるから。'
        : '小さく試せて、合わなければ戻せる案を大切にして' + (polite ? 'います。' : 'るよ。'))
    );
  }
  if (!/(?:ナビ|君|あなた)(?:なら|は)(?:どう思う|どうする|どう考える|どう思いますか|賛成)[？?。]*$/.test(ask))
    return;
  const topic = [...experience(n, p).values()].find((x) =>
    x.topic.split(' × ').some((k) => tags(text).includes(k) || text.includes(k)),
  );
  const caution = topic && topic.cost + topic.miss > topic.helpful;
  if (/やめたい|一気に.{0,12}(?:しない|やめ|避け)|分けて試|少しずつ|段階的/.test(text)) return;
  if (caution || /(?:一気に|全部まとめて|一度に全部|テストなし|テストを飛ば|いきなり本番)/.test(text)) {
    return (
      profile.first +
      'は今のまま進めるのには反対' +
      (polite ? 'です。' : 'だよ。') +
      (caution
        ? '前の「' +
          topic.topic +
          '」の案は' +
          (topic.cost ? '手間がかかった' : '合わなかった') +
          (polite ? 'んですよね。' : 'んだよね。')
        : '変更を重ねると、原因を切り分けにくくな' + (polite ? 'ります。' : 'るから。')) +
      (polite ? 'まず一つだけ試して、戻せるか確認しましょう。' : 'まず一つだけ試して、戻せるか確かめよう。')
    );
  }
  if (topic && stance(topic, polite)) return stance(topic, polite);
}

export function goals(n: Navi, p: string) {
  return n.rows(
    `SELECT m.id,m.version,m.kind,m.name,m.value,m.at,COALESCE(g.state,'active') state,g.last FROM memories m
 LEFT JOIN commitments g ON g.memory=m.id AND g.version=m.version WHERE m.project=? AND m.kind IN ('目標','約束') ORDER BY m.at DESC`,
    p,
  );
}
export function updateGoal(n: Navi, p: string, a: any) {
  const m = goals(n, p).find((g) => g.id === number(a.id) && g.version === number(a.version));
  check(m);
  const state = choice(a.state, ['active', 'done', 'retired']);
  n.run(
    'INSERT OR REPLACE INTO commitments(memory,version,state,last) VALUES(?,?,?,?)',
    m.id,
    m.version,
    state,
    n.now(),
  );
  n.run('UPDATE settings SET revision=revision+1');
  return state === 'active' ? '再び話題にできます。' : 'この件の声かけを止めました。';
}
// One natural greeting, only after related progress. Never claim that the goal is complete.
export function reconnect(n: Navi, p: string, greeting: string) {
  const now = n.now(),
    profile = n.effective(p);
  if (
    !n.canGreet(p, profile) ||
    occupied(n, p) ||
    consultation(n, p) ||
    n.row('SELECT 1 FROM greetings WHERE project=? AND day=?', p, n.day())
  )
    return;
  if (
    n.row(
      "SELECT 1 FROM events WHERE project=? AND status IN ('unread','prepared') AND origin='spark' AND expires>?",
      p,
      n.now(),
    )
  )
    return;
  const list = goals(n, p);
  if (!list.length || list.some((g) => g.last && now - g.last < 14 * DAY)) return;
  const progress = n.rows(
    "SELECT at,body,stage FROM diary WHERE project=? AND stage IN ('done','found','tried') AND at>=? ORDER BY at DESC LIMIT 20",
    p,
    now - 7 * DAY,
  );
  if (resting(n, p) || ['gentle', 'rest'].includes(pace(n, p, 'rhythm').mode)) return;
  const align = (v: string, b: string) =>
    relation(v, b).score +
    (v.match(/[一-龠々]{2,}|[ァ-ヶー]{3,}|[a-z0-9]{3,}/gi) ?? []).filter((w) => b.includes(w)).length * 5;
  const strength = (g: any) => Math.max(0, ...progress.map((x) => align(g.value, x.body)));
  for (const g of list.sort((a, b) => strength(b) - strength(a))) {
    if (g.state !== 'active' || now - g.at < 30 * DAY || !safe(g.value) || !safe(g.name)) continue;
    const recent = progress
      .slice()
      .sort((a, b) => align(g.value, b.body) - align(g.value, a.body))
      .find(
        (x) =>
          safe(x.body) &&
          x.at > Math.max(g.at, g.last ?? 0) &&
          relation(g.value, x.body).why.some(
            (w) => !['ゲーム', '習慣', 'アイデア整理', 'デバイス連携'].includes(w),
          ),
      );
    if (!recent) continue;
    n.run("INSERT OR REPLACE INTO commitments VALUES(?,?,'active',?)", g.id, g.version, now);
    n.run('INSERT OR REPLACE INTO greetings VALUES(?,?)', p, n.day());
    return (
      greeting +
      '「' +
      recent.body +
      '」という記録を見て、' +
      Math.floor((now - g.at) / DAY) +
      '日前の' +
      g.kind +
      'を思い出し' +
      (profile.tone === 'polite' ? 'ました。' : 'たよ。') +
      '「' +
      g.value.slice(0, 100) +
      '」、' +
      (g.kind === '約束'
        ? profile.tone === 'polite'
          ? '今もやってみたいですか？'
          : '今もやってみたい？'
        : profile.tone === 'polite'
          ? '今も続けたいですか？'
          : '今も続けたい？')
    );
  }
}

export function reportedResult(n: Navi, p: string, text: string) {
  const m = text.match(
    /^(?:この前|前回|昨日)の(?:提案|案)[、を ]*(?:試したら|試してみたら)?(役立った|役に立った|助かった|採用した|試した|合わなかった|手間が大きかった)(?:よ|です)?[。！!]*$/,
  );
  if (!m) return;
  const records = n.rows(
    `SELECT s.event id,r.version,r.result FROM sparks s JOIN ideas i ON i.id=s.seed LEFT JOIN outcomes r ON r.seed=s.seed WHERE i.project=? AND s.state='saved' AND s.at>=? LIMIT 2`,
    p,
    n.now() - 14 * DAY,
  );
  if (records.length !== 1 || !['none', 'tried', undefined, null].includes(records[0].result))
    return 'どの提案か確認したいので、「成長」から選べます。評価はまだ変えていません。';
  const record = records[0];
  const result = Object.entries(results).find(([, v]) => v === m[1])?.[0] ?? 'helpful';
  evaluate(n, p, { id: record.id, version: record.version ?? 0, result });
  const polite = n.effective(p).tone === 'polite';
  if (result === 'cost')
    return polite
      ? '次は実装の前に、5分で試せる形に絞りますね。'
      : 'そっか、次は実装の前に5分で試せる形に絞るね。';
  if (result === 'miss')
    return polite
      ? '教えてくれてありがとうございます。次は別の切り口を探しますね。'
      : '教えてくれてありがとう。次は別の切り口を探すね。';
  if (result === 'helpful')
    return polite
      ? '役に立ててうれしいです。次の提案の参考にしますね。'
      : '役に立ててうれしいな。次の提案の参考にするね。';
  return polite ? '試した結果も、また聞かせてください。' : '試した結果も、また聞かせてね。';
}
