import type { Navi } from './core.ts';
import { check, number, str } from './domain.ts';
import { labels } from './progress.ts';
import { privateTurn } from './learning.ts';

type Intent = { goal: string; later: string; success: string };
type Section = keyof Intent;
const names = { goal: '当初の目的', later: '対象外', success: '受入条件' };
const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<=\d),(?=\d{3}\b)/g, '');
const measurements = (s: string) =>
  normalize(s)
    .match(/-?\d+(?:\.\d+)?\s*(?:歩|秒|分|件|回|台|人|枚|%|ms|mb|gb|px)?/g)
    ?.map((x) => x.replace(/\s/g, '')) ?? [];
const clauses = (s: string) =>
  s
    .split(/[。！\n；;]+|、(?=.{1,60}(?:とき|場合|すると|戻すと|では|なら))/u)
    .map((x) => x.trim())
    .filter(Boolean);

// Find relevant quotes, never infer a pass from lexical similarity.
function terms(text: string) {
  const words =
    normalize(text)
      .replace(/以下|以上|以内|未満|秒|件|歩で/g, ' ')
      .replace(/テスト|確認|成功|実装|対応|表示する|できる|こと/g, ' ')
      .match(/[a-z][a-z0-9_-]+|[ァ-ヺー]{2,}|[一-龠々]{2,}|[一-龠][ぁ-ん]{1,2}/gu) ?? [];
  return [...new Set(words.map((w) => w.replace(/[をがのはにでと]$/, '')).filter((w) => w.length >= 2))];
}
function signal(s: string) {
  if (
    /確認できない|成功していない|未確認|未検証|未実施|未テスト|試していない|予定|不明|これから|確認できず|[？?]/.test(
      s,
    )
  )
    return 'unknown';
  if (
    /失敗(?!なし|はない|しな)|不合格|未達|エラー発生|不具合|できな|できず|戻らな|変わらな|動かな|未対応|差し戻し|差戻し|未実装|NG\b/i.test(
      s,
    )
  )
    return 'problem';
  if (
    /成功(?!率)|合格|確認済|確認した|確認できた|通過|再現した|になった|に戻った|変わった|動作した|pass\b/i.test(
      s,
    )
  )
    return 'observed';
  return 'mention';
}
function assess(section: Section, text: string, lines: string[]) {
  const keys = terms(text),
    numbers = measurements(text);
  const hits = lines
    .map((quote) => {
      const line = normalize(quote),
        got = measurements(quote);
      const matched = keys.filter((w) => line.includes(w));
      const missing = numbers.filter((x) => !got.includes(x));
      const score = matched.length + (numbers.length - missing.length) * 2;
      return { quote, missing, score, matched, signal: signal(quote) };
    })
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score);
  const result = (state: string, reason: string, ...evidence: typeof hits) => ({
    section,
    label: names[section],
    text,
    state,
    reason,
    quotes: evidence.map((x) => x.quote),
  });
  if (!hits.length) return result('missing', '対応する記述を見つけられませんでした。');
  if (section === 'later') {
    const excluded = (s: string) =>
      /対象外|未実装|未使用|行わず|使わず|していない|しない|しません|せず|なし|含めず/.test(s);
    const risk = hits.find(
      (h) =>
        (keys.length <= 1 ||
          h.matched.some((w) => !/^(取得|保存|送信|追加|使用|実装|連携|導入|収集)$/.test(w))) &&
        !excluded(h.quote) &&
        /取得|保存|送信|追加|使用|実装|連携|導入|収集/.test(h.quote),
    );
    if (risk)
      return result('scope', '対象外にした作業にも触れています。実際の変更範囲を確かめたいです。', risk);
    return result('mention', '範囲に関する記載があります。差分での裏付けはありません。', hits[0]);
  }
  // Only compare one explicit bound with one reported measurement of the same unit.
  const bound = normalize(text).match(/(-?\d+(?:\.\d+)?)\s*(秒|分|件|回|%|ms|mb|gb|px)(以内|以下|未満|以上)/);
  if (bound && numbers.length === 1 && keys.length) {
    const [, limit, unit, op] = bound;
    const measurementsForKey = hits
      .filter((h) => h.matched.length === keys.length && h.signal !== 'unknown')
      .flatMap((h) => {
        const values = measurements(h.quote);
        if (
          values.length !== 1 ||
          !values[0].endsWith(unit) ||
          /以内|以上|以下|未満|目標|見込|想定|予測/.test(h.quote)
        )
          return [];
        const value = Number(values[0].slice(0, -unit.length));
        if (!Number.isFinite(value) || !Number.isFinite(+limit)) return [];
        const within = op === '以上' ? value >= +limit : op === '未満' ? value < +limit : value <= +limit;
        return [{ h, within, value }];
      });
    const miss = measurementsForKey.find((x) => !x.within),
      ok = measurementsForKey.find((x) => x.within);
    if (miss && ok)
      return result(
        'conflict',
        '基準の内側と外側の数値が両方あります。測定環境と版を確認したいです。',
        miss.h,
        ok.h,
      );
    if (miss)
      return result(
        'limit',
        '報告の ' + miss.value + unit + ' は希望した ' + bound[0] + ' の範囲外です。',
        miss.h,
      );
    if (ok && !hits.some((h) => h.signal === 'problem' || h.signal === 'unknown'))
      return result('reported', '記載値は基準内です。測定条件と再現性は未検証です。', ok.h);
  }
  const exact = hits.filter((h) => !h.missing.length && h.matched.length);
  if (!exact.length) {
    const h = hits.find((h) => h.matched.length) ?? hits[0];
    return result(
      'missing',
      h.missing.length
        ? '同じ条件での記載が不足しています。確認したい値は ' + h.missing.join('、') + ' です。'
        : '数値だけでは同じ動作か判断できません。',
      h,
    );
  }
  const problem = exact.find((h) => h.signal === 'problem'),
    observed = exact.find((h) => h.signal === 'observed');
  if (problem && observed)
    return result(
      'conflict',
      '成功と失敗の両方に関連する記述があります。同じ版・手順での結果を確認したいです。',
      problem,
      observed,
    );
  if (problem) return result('problem', '失敗や未対応を示す記述があります。', problem);
  const uncertain = exact.find((h) => h.signal === 'unknown');
  if (uncertain) return result('missing', '保留や未確認を示す記述があります。', uncertain);
  if (observed) return result('reported', '結果を述べた箇所です。条件全体を満たすかは未検証です。', observed);
  return result('mention', '関連する記載だけでは、実際の動作まで読み取れません。', exact[0]);
}

export function assessOutcome(
  intent: Intent,
  body: string,
  blocked = false,
  voice = { first: '私', tone: 'polite' },
) {
  const lines = clauses(body);
  check(lines.length > 0 && lines.length <= 120, '報告を1〜120文にまとめてください。');
  for (const value of [intent.goal, intent.later, intent.success]) {
    const length = clauses(value).length;
    check(length > 0 && length <= 30, '目的・対象外・受入条件はそれぞれ1〜30文にまとめてください。');
  }
  const rows = (['goal', 'success', 'later'] as const).flatMap((section) =>
    clauses(intent[section]).map((text) => assess(section, text, lines)),
  );
  const criteria = rows.filter((x) => x.section === 'success');
  const priority = ['scope', 'conflict', 'limit', 'problem', 'missing', 'mention'];
  const focus = priority
    .map(
      (state) =>
        rows.find((r) => r.state === state && (state === 'scope' || r.section === 'success')) ??
        rows.find((r) => r.state === state && r.section === 'goal'),
    )
    .find(Boolean);
  const progress = criteria.find((x) => x.state === 'reported');
  const polite = voice.tone === 'polite';
  const excerpt = (s: string) => (s.length > 120 ? s.slice(0, 120) + '…' : s);
  const lead = progress
    ? '「' +
      excerpt(progress.quotes[0]) +
      '」' +
      (polite ? 'という報告がありました。' : 'って報告が来てるね。')
    : '';
  const subject = focus?.text ?? intent.goal;
  const evidence = focus?.quotes[0];
  const concern = focus
    ? voice.first + 'が気になるのは「' + excerpt(subject) + '」' + (polite ? 'です。' : 'のところ。')
    : '';
  const why = !focus
    ? polite
      ? '次は実際の使い心地を一緒に確かめたいです。'
      : '次は実際に触って、思った通りか一緒に確かめたいな。'
    : focus.state === 'problem' && evidence
      ? '「' +
        excerpt(evidence) +
        '」' +
        (polite
          ? 'とあるので、同じ手順で再現するか確かめたいです。'
          : 'ってあるから、同じ手順でもう一度試したいな。')
      : focus.reason;
  const question =
    focus?.state === 'scope'
      ? '「' + subject + '」は今回の変更に含まれていますか？ 該当する差分を見せてください。'
      : focus?.state === 'conflict'
        ? '「' + subject + '」について、結果が分かれた時の版と実行環境の違いを教えてください。'
        : focus?.state === 'problem'
          ? '「' + subject + '」が期待と違った時の入力と再現手順、修正後に同じ手順で試した結果はありますか？'
          : '「' + subject + '」について、試した版・手順・期待した動作と実際の結果を教えてください。';
  return {
    rows,
    summary: (blocked ? '作業が止まっています。' : '') + lead + concern + why,
    question,
  };
}

export function compareLocal(n: Navi, project: string, intent: Intent, a: Record<string, unknown>) {
  let body: string,
    source: string,
    blocked = false;
  if (a.source === 'report') {
    const r = n.row(
      `SELECT r.* FROM reports r JOIN tasks t ON t.id=r.task
      WHERE t.project=? AND t.closed=0 AND r.task=? AND r.id=?
      AND r.id=(SELECT max(id) FROM reports WHERE task=t.id)
      AND NOT EXISTS (SELECT 1 FROM replies WHERE report=r.id)`,
      project,
      number(a.task),
      number(a.report),
    );
    check(
      r && ['review', 'done', 'blocked'].includes(r.stage),
      '報告が更新されたか対象外です。開き直してください。',
    );
    body = r.body;
    blocked = r.stage === 'blocked';
    source = '依頼 #' + r.task + ' ／ 報告 #' + r.id + ' ／ ' + labels[r.stage as keyof typeof labels];
  } else {
    check(a.source === 'manual');
    body = str(a.body, 3000);
    source = '手入力の報告';
  }
  check(
    !privateTurn(body) && !/[\p{Cf}\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(body),
    '秘密や制御文字を取り除いてください。',
  );
  return { source, body, ...assessOutcome(intent, body, blocked, n.effective(project)) };
}
