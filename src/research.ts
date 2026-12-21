import { compare, latest, issuePath, shared, type Release, type Report } from './inquiry.ts';
import { reports } from './interests.ts';
import type { Navi } from './core.ts';
import { boundaries, funds, summary } from './deliberation.ts';
import { threads } from './interests.ts';
import { context, match } from './sparks.ts';

const day = 86400000;
const catalog = [
  {
    repo: 'maplibre/maplibre-native',
    topic: /スマートグラス|道案内|地図|MapLibre/i,
    trial: '同じ曲がり角を地図と矢印だけの表示で示し、進む方向を判断する時間を比べる。',
  },
  {
    repo: 'ggml-org/whisper.cpp',
    topic: /音声認識|文字起こし|whisper/i,
    trial: '同じ10秒の録音で、文字起こしの所要時間と誤認識した語数を今の方法と比べる。',
  },
  {
    repo: 'home-assistant/core',
    topic: /スマートホーム|スマート家電|home assistant/i,
    trial: '仮想の照明を一つ用意し、同じ操作を二度受けても状態が逆転しないか確かめる。',
  },
  {
    repo: 'Tencent/ncnn',
    topic: /ncnn|Vulkan/i,
    trial: '同じ入力画像とモデルで処理時間とピークメモリを測り、現在の構成と比べる。',
  },
  {
    repo: 'ggml-org/llama.cpp',
    topic: /llama\.cpp|エッジモデル|ローカルLLM/i,
    trial: '同じ短文を三つ使い、応答までの時間と最大メモリが手元の端末で許容できるか測る。',
  },
  {
    repo: 'godotengine/godot',
    topic: /Godot/i,
    trial: '既存プロジェクトのコピーで最小シーンを一つだけ開き、入力と描画が従来どおりか比べる。',
  },
];
const cues: [RegExp, string][] = [
  [/\bvulkan\b/i, 'Vulkan'],
  [/\bandroid\b/i, 'Android'],
  [/\barm64\b|\baarch64\b/i, 'ARM64'],
  [/\bmemory\b/i, 'メモリ'],
  [/\bperformance\b/i, '性能'],
  [/\blatency\b/i, '遅延'],
  [/\bcrash(es)?\b/i, 'クラッシュ'],
];
export type Research = { project: string; compare?: boolean; ai?: boolean; request?: typeof fetch };
export function budget(n: Navi, p: string) {
  const { lookup, lastLookup } = funds(n);
  return {
    compare: n.research?.project === p && n.research.compare !== false,
    enabled: n.research?.project === p,
    week: lookup.used,
    limit: lookup.limit,
    last: lastLookup,
  };
}
function permitted(n: Navi, p: string) {
  return n.research?.project === p && !boundaries(n, p).lookupStop;
}
function targets(n: Navi, p: string) {
  const now = n.now();
  const open = threads(n, p).filter((x) => !x.closed);
  // A development event may have won the tick before the network worker woke up.
  const linked = n.rows(
    `SELECT w.id,w.at,i.body FROM interests w JOIN ideas i ON w.idea=i.id
 JOIN connections c ON c.interest=w.id JOIN sparks s ON s.event=c.event JOIN events e ON e.id=s.event
 WHERE w.project=? AND w.closed=0 AND ((s.state='open' AND e.status IN ('unread','prepared') AND e.expires>?) OR (s.state='saved' AND s.at>?)) LIMIT 12`,
    p,
    now,
    now - 7 * day,
  );
  const items = [
    ...context(n, p, now).filter((c) => ['memory', 'journal', 'git'].includes(c.kind)),
    ...reports(n, p),
  ];
  return [...open, ...linked]
    .flatMap((x) => {
      const source = catalog.find((s) => s.topic.test(x.body));
      if (!source || x.at > now) return [];
      const related = items.filter((c) => c.body !== x.body && c.at <= now && match(x.body, c));
      const recent = related.find((c) => c.kind !== 'memory' && c.at > x.at);
      // One sustained question or corroboration, never a keyword in a passing chat.
      if (!recent && !related.length && now - x.at < day) return [];
      if (now - x.at > 30 * day && !recent) return [];
      return [
        {
          id: x.id,
          source,
          text: [x.body, ...related.map((c) => c.body)].join(' '),
          recent: !!recent,
          score:
            (recent ? 4 : 0) +
            (related.some((c) => c.kind === 'memory') ? 2 : 0) +
            (now - x.at >= day ? 1 : 0),
          signal: Math.max(x.at, ...related.map((c) => c.at)),
        },
      ];
    })
    .sort((a, b) => b.score - a.score || b.signal - a.signal);
}
async function read(repo: string, path: string, request: typeof fetch) {
  const r = await request('https://api.github.com/repos/' + repo + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Negi-Navi' },
  });
  if (!r.ok || !r.body) {
    await r.body?.cancel();
    throw Error('unavailable');
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of r.body) {
    size += chunk.length;
    if (size > 512 * 1024) throw Error('oversize');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
const issueQuery = '/issues?state=open&sort=created&direction=desc&per_page=10';
async function scan(item: Release, request: typeof fetch, now: number) {
  const data = await read(item.repo, issueQuery, request);
  if (!Array.isArray(data) || data.length > 10) throw Error('invalid');
  const hits = new Map<number, Report>();
  for (const x of data) {
    const id = x?.number,
      at = Date.parse(x?.created_at);
    if (
      !Number.isSafeInteger(id) ||
      id < 1 ||
      x.pull_request ||
      x.state !== 'open' ||
      x.html_url !== 'https://github.com/' + item.repo + '/issues/' + id ||
      !Number.isFinite(at) ||
      at < item.published ||
      at > now ||
      typeof x.title !== 'string' ||
      x.title.length > 500
    )
      continue;
    if (
      !/\b(?:bug|error|fail(?:ed|ure|s)?|crash(?:es|ing)?|broken|regression|freeze|hang|leak|incorrect|slow|flicker)\b/i.test(
        x.title,
      )
    )
      continue;
    const topics = shared(
      item.labels,
      x.title +
        ' ' +
        cues
          .filter(([re]) => re.test(x.title))
          .map(([, k]) => k)
          .join(' '),
    );
    if (topics.length) hits.set(id, { id, at, topics });
  }
  return { tag: item.tag, published: item.published, labels: JSON.stringify([...hits.values()]) };
}
async function release(repo: string, request: typeof fetch, now: number) {
  const data = await read(repo, '/releases/latest', request);
  const tag = data.tag_name;
  const published = Date.parse(data.published_at);
  if (
    data.draft !== false ||
    data.prerelease !== false ||
    typeof tag !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/.test(tag) ||
    !Number.isFinite(published) ||
    published > now ||
    data.html_url !== 'https://github.com/' + repo + '/releases/tag/' + tag
  )
    throw Error('invalid');
  const labels = cues
    .filter(([re]) => typeof data.body === 'string' && re.test(data.body))
    .map(([, label]) => label)
    .slice(0, 3);
  // Keep only the kind of language used near a cue, never the remote prose.
  const lines =
    typeof data.body === 'string'
      ? data.body
          .split(/\r?\n/)
          .slice(0, 300)
          .map((s: string) => s.slice(0, 240))
      : [];
  const signals = Object.fromEntries(
    cues
      .filter(([, k]) => labels.includes(k))
      .map(([re, k]) => {
        const related = lines.filter((s: string) => re.test(s));
        const risk = related.some((s: string) =>
          /\b(?:known issue|regression|unsupported|not fixed|not supported|limitation)\b/i.test(s),
        );
        const fix = related.some((s: string) =>
          /\b(?:fix(?:ed|es)?|improve(?:d|s|ment)?|reduc(?:e|ed|es)|optimi[sz](?:e|ed|es))\b/i.test(s),
        );
        return [k, risk ? 'risk' : fix ? 'fix' : 'mention'];
      }),
  );
  return { tag, published, labels: labels.join('・'), signals };
}
export function lookupPlan(n: Navi, p: string) {
  const skip = (reason: string) => ({ decision: summary('none', 'idle', reason), target: undefined });
  if (n.research?.project !== p) return skip('公開調査はオフ');
  const stop = boundaries(n, p).lookupStop;
  if (stop) return skip(stop);
  const b = budget(n, p),
    now = n.now();
  if (b.week >= b.limit) return skip('公開照会の週間上限');
  if (b.last != null && now - b.last < day) return skip('前回の照会から24時間以内');
  const options = targets(n, p).flatMap((t) => {
    const repo = t.source.repo;
    const prev = n.row('SELECT at,status FROM probes WHERE repo=? ORDER BY at DESC LIMIT 1', repo);
    if (
      !prev ||
      (now - prev.at >= 7 * day &&
        (t.signal > prev.at || (prev.status !== 'ok' && now - t.signal < 14 * day)))
    )
      return [{ ...t, key: repo, item: undefined as Release | undefined }];
    if (!b.compare || !t.recent) return [];
    const item = latest(n, repo);
    if (!item || !shared(item.labels, t.text).length) return [];
    const key = issuePath(repo);
    if (n.row('SELECT 1 FROM probes WHERE repo=? AND at>?', key, now - 7 * day)) return [];
    return [{ ...t, key, item, score: t.score + 1 }];
  });
  const target = options.sort((a, b) => b.score - a.score)[0];

  if (!target) return skip('未確認の手がかりはありません。');
  return {
    target,
    decision: summary(
      target.item ? 'issue' : 'release',
      'lookup',
      target.source.repo +
        (target.item
          ? ' の公式情報と開発に共通点があり、反対の報告も確認します。'
          : ' に関係する問いと新しい材料、または継続した関心があります。'),
    ),
  };
}
export async function explore(n: Navi) {
  const config = n.research;
  if (!config) return;
  const p = config.project,
    now = n.now();
  const pick = n.tx(() => {
    const { target } = lookupPlan(n, p);
    if (!target) return;
    n.run('DELETE FROM probes WHERE at<=?', now - 60 * day);
    n.run(
      "INSERT INTO probes(at,repo,status,tag) VALUES(?,?,'pending',?)",
      now,
      target.key,
      target.item?.tag ?? null,
    );
    return target;
  });
  if (!pick) return;
  try {
    const result = pick.item
      ? await scan(pick.item, config.request ?? fetch, now)
      : await release(pick.source.repo, config.request ?? fetch, now);
    if (
      n.research !== config ||
      !permitted(n, p) ||
      !targets(n, p).some(
        (t) =>
          t.id === pick.id &&
          t.source === pick.source &&
          (!pick.item ||
            (config.compare !== false &&
              t.recent &&
              shared(pick.item.labels, t.text).length &&
              latest(n, t.source.repo)?.at === pick.item.at)),
      )
    ) {
      n.run("UPDATE probes SET status='discarded' WHERE at=?", now);
      return;
    }
    n.tx(() => {
      if ('signals' in result)
        n.run('INSERT INTO publicSignals VALUES(?,?)', now, JSON.stringify(result.signals));
      n.run(
        "UPDATE probes SET status='ok',tag=?,published=?,labels=? WHERE at=?",
        result.tag,
        result.published,
        result.labels,
        now,
      );
    });
  } catch {
    n.run("UPDATE probes SET status='failed' WHERE at=?", now);
  }
}
const checks: Record<string, string> = {
  Vulkan: '同じ場面をVulkanの有無で描画し、画面の乱れと描画時間を比べる。',
  ARM64: 'ARM64環境で最小サンプルを起動し、起動時間とメモリ使用量を記録する。',
  メモリ: '同じ操作を10回繰り返し、初回と最後のメモリ使用量を比べる。',
  性能: '同じ入力を5回ずつ試し、処理時間の中央値を現在の構成と比べる。',
  遅延: '同じ入力を5回ずつ試し、操作から反応までの時間を現在の構成と比べる。',
  クラッシュ: '手元の再現手順を隔離したテスト環境で繰り返し、終了する条件を記録する。',
  Android: 'Androidの小さな画面で同じ操作を試し、表示の欠けや押しにくい箇所を記録する。',
};
export function finding(n: Navi, p: string, body: string, context = '', seed?: number) {
  if (n.research?.project !== p || !n.learning(p)) return;
  const source = catalog.find((s) => s.topic.test(body));
  if (!source) return;
  const item = latest(n, source.repo);
  if (!item) return;
  const topic = String(item.labels)
    .split('・')
    .find((k) => k && (body + context).toLowerCase().includes(k.toLowerCase()));
  const trial =
    topic && checks[topic]
      ? '手元の話題とリリース文に「' + topic + '」が共通。' + checks[topic]
      : source.trial;
  return {
    comparison: compare(n, p, item, body + ' ' + context, seed),
    repo: source.repo,
    tag: item.tag,
    published: item.published,
    checked: item.at,
    labels: item.labels,
    trial,
    url: 'https://github.com/' + source.repo + '/releases/tag/' + item.tag,
  };
}
