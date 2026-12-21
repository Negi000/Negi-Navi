// Only controlled vocabulary and public issue numbers enter the comparison.
import type { Navi } from './core.ts';
import { check, choice, localTime, number } from './domain.ts';
import { sparkView } from './sparks.ts';
import { createHash } from 'node:crypto';

const day = 86400000;
const metrics: Record<string, [RegExp, string, string]> = {
  Android: [/android|アンドロイド/i, 'Androidで表示が欠ける画面数', 'OS版と画面サイズ'],
  Vulkan: [/vulkan/i, 'Vulkan描画で乱れたフレーム数', 'GPUドライバー'],
  ARM64: [/ARM64|aarch64|ラズパイ/i, 'ARM64での起動時間', 'ストレージの速度'],
  メモリ: [/メモリ|memory/i, '操作後のメモリ増加量', 'キャッシュの残り方'],
  性能: [/性能|処理時間|performance/i, '処理時間', '端末の温度'],
  遅延: [/遅延|latency/i, '入力から応答までの時間', '回線の混雑'],
  クラッシュ: [/クラッシュ|落ちる|crash/i, '同じ手順での異常終了回数', '入力データの違い'],
};
export function shared(labels: string, text: string) {
  return labels.split('・').filter((k) => Object.hasOwn(metrics, k) && metrics[k][0].test(text));
}
export type Report = { id: number; at: number; topics: string[] };
export type Release = { at: number; published: number; repo: string; tag: string; labels: string };
export function latest(n: Navi, repo: string): Release | undefined {
  return n.row(
    "SELECT * FROM probes WHERE repo=? AND status='ok' AND at>? AND at<=? ORDER BY at DESC LIMIT 1",
    repo,
    n.now() - 7 * day,
    n.now(),
  );
}
export function issuePath(repo: string) {
  return repo + '#issues';
}
export function compare(n: Navi, p: string, item: Release, text: string, seed?: number) {
  const { repo, labels, tag } = item;
  const prior: Release | undefined = n.row(
    "SELECT * FROM probes WHERE repo=? AND status='ok' AND at<? AND at>? ORDER BY at DESC LIMIT 1",
    repo,
    item.at,
    item.at - 60 * day,
  );
  const delta = prior ? labels.split('・').filter((x) => x && !prior.labels.split('・').includes(x)) : [];
  const change = prior
    ? prior.tag === tag
      ? '前回と同じタグ。別の裏付けとして数えません。'
      : '前回確認した ' +
        prior.tag +
        ' から ' +
        tag +
        ' に変化。' +
        (delta.length
          ? '今回の抽出語に加わったのは「' + delta.join('・') + '」。機能の追加時期は未確認です。'
          : '抽出語から変更内容は判断できません。')
    : '';
  const sample =
    n.research?.compare === false
      ? undefined
      : n.row(
          'SELECT * FROM probes WHERE repo=? AND tag=? AND at>=? AND at<=? ORDER BY at DESC LIMIT 1',
          issuePath(repo),
          tag,
          item.at,
          n.now(),
        );
  const reports: Report[] = sample?.status === 'ok' ? JSON.parse(sample.labels) : [];
  const relevant = shared(labels, text);
  const hits = reports.filter((x) => x.topics.some((k) => relevant.includes(k)));
  // Keep the metric stable after a measurement, even when a new issue mentions another metric.
  const fingerprint = (k: string) =>
    createHash('sha256')
      .update(JSON.stringify([repo, tag, k, metrics[k][1]]))
      .digest('hex')
      .slice(0, 20);
  const measured =
    seed &&
    relevant.find((k) =>
      n.row(
        'SELECT 1 FROM observations WHERE seed=? AND fingerprint=? AND at>?',
        seed,
        fingerprint(k),
        n.now() - 90 * day,
      ),
    );
  const topic = measured || hits[0]?.topics.find((k) => relevant.includes(k)) || relevant[0];
  const issues = hits
    .filter((h) => h.topics.includes(topic))
    .slice(0, 3)
    .map((h) => ({ id: h.id, at: h.at, url: 'https://github.com/' + repo + '/issues/' + h.id }));
  const evidence = !topic
    ? '開発の条件と一致する具体的な語が足りないため、判断を保留します。'
    : issues.length
      ? '公開後の未解決Issueにも「' +
        topic +
        '」に関わる不具合の記述があります。利用バージョンや再現条件は未確認です。'
      : sample?.status === 'ok'
        ? '最新10件の範囲では関連する不具合報告を拾えませんでした。問題がないとは断定できません。'
        : sample?.status === 'failed'
          ? 'Issue照会に失敗したため、公開報告との比較は保留します。'
          : '公開報告との照合は未実施です。';
  const common = {
    change,
    evidence,
    issues,
    checked: sample?.status === 'ok' ? sample.at : undefined,
    previous: prior && { tag: prior.tag, url: 'https://github.com/' + repo + '/releases/tag/' + prior.tag },
  };
  if (!topic) return { ...common, experiment: undefined };
  const [, metric, other] = metrics[topic];
  const signal = JSON.parse(
    n.row('SELECT signals FROM publicSignals WHERE probe=?', item.at)?.signals ?? '{}',
  )[topic];
  const basis =
    signal === 'risk'
      ? '公式の同じ行に制約・不具合を示す語があります。改善を前提にせず、適用条件を先に確認します。'
      : signal === 'fix'
        ? issues.length
          ? '公式文には修正・改善を示す語もありますが、公開後の報告が同じ条件を指すかは不明です。'
          : '公式文で修正・改善の語が同じ行にあります。手元でも効くかは未確認です。'
        : '公式文では語の一致のみ確認できました。効果の方向は仮定です。';
  const key = fingerprint(topic);
  const rows = seed
    ? n.rows(
        'SELECT id,result FROM observations WHERE seed=? AND fingerprint=? AND at>? AND at<=? ORDER BY id DESC LIMIT 5',
        seed,
        key,
        n.now() - 90 * day,
        n.now(),
      )
    : [];
  const support = rows.filter((x) => x.result === 'lower').length;
  const against = rows.filter((x) => x.result === 'higher').length;
  const flat = rows.length - support - against;
  let stance = issues.length
    ? '本番への適用は保留し、まず報告された条件を確認します。'
    : 'まだ未検証です。比較する価値はあります。';
  if (rows.length) {
    stance =
      support && against
        ? '結果が逆転しました。条件によって効果が変わる可能性があります。'
        : against
          ? '悪化した条件があるため、今は切り替えを勧めません。'
          : flat
            ? '一貫した改善は確認できません。採用を保留します。'
            : support >= 2
              ? '手元では複数日に改善しました。試した条件に限って有望です。'
              : '改善したのは1日だけです。別の日にも確かめたいです。';
    if (issues.length && support) stance += ' 公開報告と同じ条件でも再現するかが次の確認点です。';
  }
  if (signal === 'risk') stance += ' 公式の制約に該当するか確認するまで採用は保留します。';
  const pairKey =
    seed && support && against && n.research?.ai
      ? 'investigate:' +
        createHash('sha256')
          .update(JSON.stringify([seed, key, support, against, flat, basis, evidence]))
          .digest('hex')
      : undefined;
  const extra = pairKey && n.alternative?.key === pairKey ? n.alternative.thought : undefined;
  const experiment = {
    pairKey,
    extra,
    key,
    topic,
    basis,
    latest: rows[0]?.id ?? 0,
    support,
    against,
    flat,
    stance,
    hypothesis:
      '「' +
      topic +
      '」が手元の条件と重なります。' +
      tag +
      ' を使うと、現在の構成より' +
      metric +
      'が減るかもしれません。',
    alternative: '差が出ても、' + other + 'が原因かもしれません。',
    plan:
      '対象OSと版の適合を確認後、隔離した環境で入力と端末を揃え、現行版と候補版を交互に各5回試します。' +
      metric +
      'の中央値を比較します。',
    reject: '候補版で同じか増えた場合、この条件での改善仮説は取り下げます。',
  };
  return { ...common, experiment };
}
export function measurements(n: Navi, p: string, seed: number): string[] {
  if (!n.learning(p)) return [];
  return n
    .rows('SELECT repo,tag,topic,day,result FROM observations WHERE seed=? ORDER BY id DESC LIMIT 10', seed)
    .map((r) =>
      [
        r.day,
        r.repo,
        r.tag,
        metrics[r.topic]?.[1],
        r.result === 'lower' ? '減少' : r.result === 'higher' ? '増加' : '同じ',
      ].join('  '),
    );
}
export function observeExperiment(n: Navi, p: string, a: any) {
  check(n.learning(p));
  const s = sparkView(n, p).find((x) => x.id === number(a.id) && x.state === 'saved');
  const e = s?.research?.comparison.experiment;
  check(
    s && e && e.key === a.key && e.latest === number(a.latest, 0),
    '比較対象が変わりました。再読み込みしてください。',
  );
  if (a.result === 'undo') {
    check(
      e.latest &&
        n.run('DELETE FROM observations WHERE seed=? AND fingerprint=? AND id=?', s.seed, e.key, e.latest)
          .changes,
    );
    return '直近の比較結果を取り消しました。';
  }
  const result = choice(a.result, ['lower', 'higher', 'same'] as const);
  n.run(
    'INSERT OR REPLACE INTO observations(seed,fingerprint,repo,tag,topic,day,at,result) VALUES(?,?,?,?,?,?,?,?)',
    s.seed,
    e.key,
    s.research!.repo,
    s.research!.tag,
    e.topic,
    localTime(n.now(), n.profile().zone).day,
    n.now(),
    result,
  );
  return '今日の比較結果で見立てを更新しました。';
}

// Share the existing nightly comparison slot. The only outbound fields are fixed phrases and counts.
export function researchPair(n: Navi, p: string, include?: string) {
  if (n.research?.project !== p || !n.research.ai || !n.learning(p)) return;
  for (const s of sparkView(n, p)) {
    const e = s.research?.comparison.experiment;
    if (s.state !== 'saved' || !e?.pairKey) continue;
    if (e.pairKey !== include && n.row('SELECT 1 FROM receipts WHERE project=? AND hash=?', p, e.pairKey))
      continue;
    return {
      event: s.id,
      key: e.pairKey,
      excerpts: [
        '候補版で' + metrics[e.topic][1] + 'が減るという仮説。' + e.basis,
        '端末内の別日の測定で、減少' + e.support + '日、増加' + e.against + '日、同じ' + e.flat + '日。',
        s.research!.comparison.evidence + ' 比較時に変わった条件は不明。',
      ],
    };
  }
}
