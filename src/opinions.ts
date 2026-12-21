import { createHash } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, choice, number, str, normalize } from './domain.ts';
import { relation, safeExcerpt } from './ideas.ts';
import { allowed, brief } from './sparks.ts';

export const labels = {
  helpful: '役立った',
  miss: '合わなかった',
  cost: '手間が大きかった',
  unclear: '差が分からなかった',
  adopted: '採用した',
  tried: '試した',
};
type Result = keyof typeof labels;
type Fact = { id: number; at: number; result: Result; detail: string; source: string };
type Progress = { at: number; body: string; stage: string; source: string };
type Base = { goal: string; trial: string; success: string };
const day = 86400000;
const types = ['helpful', 'miss', 'cost', 'unclear'] as const;

export function rememberProposal(n: Navi, s: Base & { seed: number; thought?: unknown }) {
  // Existing privacy promises keep Git excerpts and optional night output out of SQLite.
  const refs = JSON.parse(n.row('SELECT refs FROM sparks WHERE seed=?', s.seed).refs);
  if (s.thought || refs.some((r: any) => r.kind === 'git' || r.kind === 'task' || r.kind === 'report'))
    return;
  n.run('INSERT OR IGNORE INTO hypotheses VALUES(?,?,?,?)', s.seed, s.goal, s.trial, s.success);
}
function saved(n: Navi, p: string, event: unknown) {
  check(n.learning(p), '自動記憶を停止中です。');
  const s = n.row(
    `SELECT s.seed,s.event,s.topic,s.at,i.body,r.result,r.at rated,r.version,
 COALESCE((SELECT MAX(id) FROM trials WHERE seed=s.seed),0) latest
 FROM sparks s JOIN ideas i ON i.id=s.seed LEFT JOIN outcomes r ON r.seed=s.seed
 WHERE s.event=? AND i.project=? AND s.state IN ('saved','closed')`,
    number(event),
    p,
  );
  check(s, 'この案件に保存した提案を選んでください。');
  return s;
}
export function recordTrial(n: Navi, p: string, a: any) {
  const s = saved(n, p, a.id);
  check(s.latest === number(a.latest, 0), '試行記録が変わりました。再読込してください。');
  if (a.op === 'removeTrial') {
    check(
      n.run('DELETE FROM trials WHERE seed=? AND id=?', s.seed, number(a.trial)).changes,
      'この試行はありません。',
    );
  } else {
    const detail = str(a.detail, 120);
    check(
      allowed(detail) && !/[\n\r\u0000-\u001f]/.test(detail),
      '個人情報や秘密を除いた短い条件を入力してください。',
    );
    const result = choice(a.result, types);
    const last = n.row('SELECT * FROM trials WHERE seed=? ORDER BY id DESC LIMIT 1', s.seed);
    if (last && last.result === result && last.detail === detail && n.now() - last.at < 60000)
      return '同じ結果を記録済みです。';
    n.run('INSERT INTO trials(seed,at,result,detail) VALUES(?,?,?,?)', s.seed, n.now(), result, detail);
  }
  n.run('UPDATE settings SET revision=revision+1');
  return a.op === 'removeTrial'
    ? 'この試行を取り消し、残った根拠から考え直しました。'
    : '条件と結果を追加しました。';
}

// A single proposal casts at most one vote, whatever the number of attempts.
export function verdict(observations: { result: string }[]) {
  const has = (r: string) => observations.some((o) => o.result === r);
  if (has('helpful') && (has('cost') || has('miss') || has('unclear'))) return 'mixed';
  if (has('cost')) return 'cost';
  if (has('miss')) return 'miss';
  if (has('helpful')) return 'helpful';
  if (has('unclear')) return 'unclear';
  if (has('adopted')) return 'adopted';
  return 'tried';
}
function progress(n: Navi, p: string, after: number): Progress[] {
  return n
    .rows(
      `SELECT * FROM (
 SELECT at,body,stage,'日誌' source FROM diary WHERE project=? AND at>? AND stage IN ('stuck','done','found','tried')
 UNION ALL SELECT r.at,r.body,r.stage,'Teams' FROM reports r JOIN tasks t ON t.id=r.task
 WHERE t.project=? AND t.closed=0 AND r.at>? AND r.stage IN ('done','blocked'))
 WHERE at<=? ORDER BY at DESC LIMIT 80`,
      p,
      after,
      p,
      after,
      n.now(),
    )
    .filter((x) => allowed(x.body) && safeExcerpt(x.body));
}
function related(s: any, x: Progress) {
  const terms = relation(s.body, x.body).why;
  return (
    terms.some(
      (k) =>
        !k.includes(' × ') &&
        !/^(表示|機能|確認|試作|開発|完了|原因|ゲーム|習慣|アイデア整理|デバイス連携|検証|修正|問題|成功|失敗|実装|今日|明日)$/.test(
          k,
        ) &&
        (s.topic.split(' × ').includes(k) || normalize(k).length >= 3),
    ) ||
    s.topic
      .split(' × ')
      .some(
        (k: string) =>
          k.length >= 2 &&
          normalize(x.body).includes(normalize(k)) &&
          !/^(ゲーム|習慣|開発|機能|表示|原因|問題)$/.test(k),
      )
  );
}
function weigh(facts: Fact[], progress?: Progress) {
  const v = verdict(facts);
  const positive = facts.findLast((f) => f.result === 'helpful');
  const negative = facts.findLast((f) => ['miss', 'cost', 'unclear'].includes(f.result));
  const obstacle = progress && ['stuck', 'blocked'].includes(progress.stage);
  if (v === 'mixed')
    return {
      key: v,
      label: '条件を分けて再検証',
      why: '役立った場面と、同じ方法を勧めにくい場面がある。',
      next:
        '「' +
        positive!.detail +
        '」と「' +
        negative!.detail +
        '」で、目的と入力をそろえ、条件を一つだけ変えて比べる。',
      alternative: '使う場面を限定するか、条件にかかわらず使える別の方法を探す。',
    };
  if (v === 'cost')
    return {
      key: v,
      label: '負担を減らす',
      why: '手間が大きい。効果と続けやすさを分けて考えたい。',
      next: '5分で一番大切な操作だけを試し、以前と同じ結果を得るまでの手順を数える。',
      alternative: '自動化を増やす前に、不要な手順を省いて比べる。',
    };
  if (v === 'miss')
    return {
      key: v,
      label: '別の方法を試す',
      why: '今回の条件では合わなかった。目的まで諦める根拠はまだない。',
      next: '元の方法を外し、同じ目的を普段の手順で達成できるか一度試す。',
      alternative: '普段の手順でも難しければ、成功条件自体を見直す。',
    };
  if (obstacle)
    return {
      key: 'blocked',
      label: 'いったん保留',
      why: '関連する作業に行き詰まりがある。提案の失敗とはまだ判断できない。',
      next: '問題が起きる条件を一つだけ変え、前の結果を再現できるか確認する。',
      alternative: '提案を使わない場合にも同じ問題が起きるか比べる。',
    };
  if (v === 'helpful')
    return {
      key: v,
      label: '試した条件では継続',
      why: '役立ったという結果がある。ほかの場面にも広げられるかは未確認。',
      next: '「' + positive!.detail + '」で再現できるか、次の機会に一度だけ確かめる。',
      alternative: '元の手順でも同じ成果なら、手間の少ない方を選ぶ。',
    };
  if (v === 'unclear')
    return {
      key: v,
      label: '効果の判断を保留',
      why: '差を確認できていない。',
      next: '比較する指標を一つに絞り、変更前と変更後で同じ作業を行う。',
      alternative: '差がなければ元の方法を維持する。',
    };
  if (progress)
    return {
      key: 'ready',
      label: '今なら検証できそう',
      why: '関連する進展があった。効果を確かめる余地がある。',
      next: '新しい手がかりを使い、元の成功条件を一つだけ確かめる。',
      alternative: '以前の方法でも同じ結果が出るか比べる。',
    };
  return {
    key: 'pending',
    label: '結果待ち',
    why: facts.length ? '実施や採用だけでは効果は分からない。' : 'まだ試した結果を聞いていない。',
    next: '最初の成功条件に沿って結果を一つ記録する。',
    alternative: '試さずに保留してもよい。',
  };
}
export function review(n: Navi, p: string, event: number, recent?: Progress[]) {
  const s = saved(n, p, event);
  const original = n.row('SELECT goal,trial,success FROM hypotheses WHERE seed=?', s.seed) as
    | Base
    | undefined;
  const facts: Fact[] = n
    .rows(
      "SELECT id,at,result,detail,'試行' source FROM trials WHERE seed=? ORDER BY id DESC LIMIT 30",
      s.seed,
    )
    .reverse();
  if (s.result && s.result !== 'none')
    facts.unshift({ id: 0, at: s.rated, result: s.result, detail: '提案全体の評価', source: '評価' });
  facts.sort((a, b) => a.at - b.at || a.id - b.id);
  const news = (recent ?? progress(n, p, s.at)).filter((x) => x.at > s.at && related(s, x)).slice(0, 3);
  const visible = (at: number) => at > n.now() - 180 * day;
  const active = facts.filter((f) => visible(f.at));
  const clue = news.find((x) => x.at > (facts.at(-1)?.at ?? s.at) && x.at > n.now() - 7 * day);
  const current = weigh(active, clue);
  const scene = [s.body, original?.goal, original?.trial].join(' ');
  const observations = active.map((f) => f.detail).join(' ');
  if (
    current.key === 'mixed' &&
    active.findLast((f) => f.result === 'helpful')?.detail ===
      active.findLast((f) => ['miss', 'unclear', 'cost'].includes(f.result))?.detail
  ) {
    current.why = '同じ条件でも結果が分かれた。まだ原因を一つに絞れない。';
    current.next = '同じ入力と手順でもう一度試し、結果が違った回だけ環境の差を記録する。';
  } else if (current.key === 'mixed') {
    if (/グラス|案内|経路|矢印/.test(scene) && /日差し|日光|屋外|明るさ|逆光/.test(observations)) {
      current.alternative = '表示の見づらさと案内の出るタイミングを切り分けたい。';
      current.next =
        '同じ架空の曲がり角で案内の時刻を固定し、背景だけを明暗二通りに変える。読み間違いに差がなければ、次は案内を出す時刻を比べる。';
    } else if (/音声|読み上げ/.test(scene) && /騒音|雑音|屋外|ノイズ/.test(observations)) {
      current.alternative = '周囲の音と話し方のどちらが影響したかは未確認。';
      current.next =
        '短い録音を固定し、背景音の有無だけを変えて認識結果を比べる。差がなければ発話速度を変える。';
    } else if (active.some((f) => f.result === 'cost')) {
      current.alternative = '効果があっても準備の負担で続かない可能性がある。';
      current.next = '同じ作業で準備を一工程だけ省き、所要時間と成功条件の両方を比べる。効果を失うなら戻す。';
    }
  }
  if (clue && current.key === 'ready' && original)
    current.next =
      '「' + brief(clue.body) + '」を踏まえて、「' + brief(original.success) + '」をもう一度確かめる。';
  const alternative = n.alternative;
  const extra =
    alternative?.event === event &&
    current.key === 'mixed' &&
    pairFor(s.event, original, active)?.key === alternative.key
      ? alternative.thought
      : undefined;
  const history = facts.map((f, i) => ({
    ...f,
    name: labels[f.result],
    expired: !visible(f.at),
    then: weigh(facts.slice(0, i + 1).filter((a) => a.at > f.at - 180 * day)).label,
  }));
  return {
    extra,
    id: s.event,
    body: s.body,
    latest: s.latest,
    original,
    current,
    history,
    clue: clue && { ...clue, body: brief(clue.body) },
  };
}
export function reviews(n: Navi, p: string, ids: number[]) {
  if (!n.learning(p) || !ids.length) return [];
  const recent = progress(n, p, n.now() - 7 * day);
  return ids.map((id) => review(n, p, id, recent));
}
export function answer(n: Navi, p: string, text: string, id?: number) {
  const ask =
    /^(?:前の|前回の|この前の|この|あの)(?:案|提案)(?:について|は|、|を)?(?:今は?|その後)?どう(?:思う|思ってる|考えてる|思いますか)[。？?]*$/.test(
      text,
    );
  const trial = text.match(
    /^(?:前の|前回の|この前の|この|あの)(?:案|提案)[、を ]*(?:試したら[、 ]*)?([^「」『』?？。]{1,80}?)(?:では|だと|のときは)(役に立った|役立った|合わなかった|手間が大きかった|差が分からなかった)(?:よ|です)?[。！!]*$/,
  );
  if (!n.learning(p) || (!ask && !trial)) return;
  if (!id) {
    const candidates = n.rows(
      "SELECT s.event FROM sparks s JOIN ideas i ON i.id=s.seed WHERE s.state='saved' AND i.project=? LIMIT 2",
      p,
    );
    if (candidates.length !== 1) return 'どの案か確認したいので、企画から一つ選んでください。';
    id = Number(candidates[0].event);
  }
  if (trial) {
    if (!allowed(trial[1]) || /仮に|例えば|友人|知人|他人|同僚|だそう|と言って|[『』]/.test(trial[1]))
      return 'この条件は試行記録に追加しません。';
    const result = trial[2] === '役に立った' ? 'helpful' : types.find((k) => labels[k] === trial[2]);
    recordTrial(n, p, { id, latest: saved(n, p, id).latest, result, detail: trial[1] });
  }
  const r = review(n, p, id),
    me = n.effective(p);
  return (
    me.first +
    'は今、「' +
    r.current.label +
    '」' +
    (me.tone === 'polite' ? 'と考えています。' : 'だと思う。') +
    r.current.why +
    (r.clue ? '手がかりは「' + r.clue.body + '」。' : '') +
    r.current.next
  );
}

function pairFor(event: number, base: Base | undefined, facts: Fact[]) {
  const a = facts.findLast((f) => f.id && f.result === 'helpful');
  const b = facts.findLast((f) => f.id && ['cost', 'miss', 'unclear'].includes(f.result));
  if (!base || !a || !b || a.detail === b.detail) return;
  const excerpts = [brief(base.goal), ...[a, b].map((f) => brief(labels[f.result] + '・' + f.detail))];
  if (!excerpts.every((v) => allowed(v) && safeExcerpt(v))) return;
  const key =
    'compare:' +
    createHash('sha256')
      .update(JSON.stringify([event, a.id, b.id, excerpts]))
      .digest('hex');
  return { event, key, excerpts };
}
export function comparison(n: Navi, p: string, include?: string) {
  const rows = n.rows(
    `SELECT h.*,s.event FROM hypotheses h JOIN sparks s ON s.seed=h.seed JOIN ideas i ON i.id=s.seed JOIN trials t ON t.seed=s.seed WHERE s.state='saved' AND i.project=? AND t.at>? GROUP BY s.seed ORDER BY max(t.at) DESC LIMIT 10`,
    p,
    n.now() - day,
  );
  for (const s of rows) {
    const facts = n
      .rows(
        'SELECT * FROM trials WHERE seed=? AND at>? ORDER BY id DESC LIMIT 30',
        s.seed,
        n.now() - 180 * day,
      )
      .reverse();
    const pair = pairFor(s.event, s, facts);
    if (
      pair &&
      (pair.key === include || !n.row('SELECT 1 FROM receipts WHERE project=? AND hash=?', p, pair.key))
    )
      return pair;
  }
}
