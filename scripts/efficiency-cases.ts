export const profiles = [
  ['gpt-6-luna', 'medium'],
  ['gpt-6.1-terra', 'medium'],
  ...['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'].flatMap((m) => ['low', 'medium'].map((e) => [m, e])),
];

// Frozen synthetic examples. No user database or executable model output.
export type Scenario = {
  id: string;
  group: 'short' | 'development';
  input: string;
  pass: (answer: string) => boolean;
};
export const scenarios: Scenario[] = [];
const exact = (id: string, input: string, expected: string) =>
  scenarios.push({
    id,
    group: 'development',
    input: input + ' 答えだけ。半角文字、空白なし。',
    pass: (s) => s === expected,
  });
for (const [id, input, word] of [
  [
    'rest',
    '休憩中に聴く音楽をひとつ、楽器名と理由を添えて提案して。',
    /ピアノ|ギター|フルート|バイオリン|ヴァイオリン|チェロ|サックス|ハープ|琴/,
  ],
  ['team', '集中中の通知について、集中が終わった後の扱いを提案して。', /まとめ|一覧|一括|後で|あとで/],
  ['voice', '「僕」から始めて、会話の中での小さな楽しみを教えて。', /^僕/],
  ['choice', '会議で意見が分かれたよ。本人に意向を尋ねる一言を「？」で終えて。', /？$/],
] as const)
  scenarios.push({
    id,
    group: 'short',
    input: input + ' 日本語で15〜60文字の一行。',
    pass: (s) => [...s].length >= 15 && [...s].length <= 60 && !/[\r\n]/.test(s) && word.test(s),
  });

// Reservation replay and attempted double settlement.
for (const [i, limit, ops] of [
  [0, 90, 'RA55 RB40 SA30 RB40 RC25 SB35 SB35 RD25'],
  [1, 100, 'RA60 RB40 RC20 SB15 RC20 SA50 RD20 SC12 RE22'],
  [2, 85, 'RA35 RA35 RB50 SA12 RC24 SB50 RD23 SC18 RE5'],
  [3, 120, 'RA65 RB65 SA40 RB65 SC5 RC15 SB30 RC15 RD36 SA40'],
] as const) {
  let paid = 0;
  const open = new Map<string, number>(),
    done = new Set<string>();
  const free = () => limit - paid - [...open.values()].reduce((s, x) => s + x, 0);
  for (const op of ops.split(' ')) {
    const [kind, key] = op,
      amount = Number(op.slice(2));
    if (kind === 'R' && !done.has(key) && !open.has(key) && amount <= free()) open.set(key, amount);
    if (kind === 'S' && open.delete(key)) {
      paid += amount;
      done.add(key);
    }
  }
  exact(
    'ledger' + i,
    `会議予算は${limit}。RA55はID Aで55予約。SA30はAの予約を消し実費30を計上。残額不足の予約は無視し再試行可。有効な予約の重複、予約のない精算、精算済IDの再利用は無視。左から ${ops} 。最後の実費合計,未精算予約額合計,残額 を数字とカンマで返す。`,
    [paid, limit - paid - free(), free()].join(','),
  );
}
// Earliest completion including parallel tasks, then one changed dependency duration.
for (const [i, times] of [
  [0, [3, 5, 2, 7, 4, 6, 2, 5]],
  [1, [6, 3, 7, 2, 8, 5, 4, 6]],
  [2, [2, 8, 4, 3, 5, 6, 4, 7]],
  [3, [4, 2, 3, 4, 3, 2, 6, 7]],
] as const) {
  const [a, b, c, d, e, f, g, h] = times;
  const end = (x: number) =>
    Math.max(Math.max(a, b) + x + g, Math.max(a + c, b) + e + g, Math.max(a + c, b) + e + h, b + f + h);
  exact(
    'schedule' + i,
    `開発作業A〜Hは担当者が全員別で時刻0から並行可能。所要時間は順に${times.join(',')}。前提が全て終われば即開始。CはA待ち、DはAとB待ち、EはCとB待ち、FはB待ち、GはDとE待ち、HはEとF待ち。他の制約なし。通常時とDの所要時間だけ8増える場合の全作業完了時刻を通常,変更後の順に返す。`,
    [end(d), end(d + 8)].join(','),
  );
}
// Minimum-cost regression test sets with deterministic tie-breaking.
for (const [i, costs] of [
  [0, [4, 7, 5, 4, 2, 3, 3, 1]],
  [1, [6, 4, 4, 6, 3, 2, 1, 2]],
  [2, [4, 5, 3, 4, 4, 2, 2, 3]],
  [3, [7, 6, 5, 2, 4, 3, 3, 1]],
] as const) {
  const covers = ['124', '235', '346', '156', '47', '57', '13', '26'];
  const sets = [];
  for (let mask = 1; mask < 256; mask++) {
    const seen = new Set<string>();
    let sum = 0,
      ids = '';
    costs.forEach((c, j) => {
      if (mask & (1 << j)) {
        sum += c;
        ids += String.fromCharCode(65 + j);
        for (const k of covers[j]) seen.add(k);
      }
    });
    if (seen.size === 7) sets.push({ sum, ids });
  }
  sets.sort((a, b) => a.sum - b.sum || a.ids.length - b.ids.length || a.ids.localeCompare(b.ids));
  const best = sets[0];
  exact(
    'cover' + i,
    `回帰試験A〜Hの対象は順に${covers.join(',')}（124は項目1,2,4）。各試験の費用は順に${costs.join(',')}。項目1〜7を全て1回以上カバーする最小費用の組を求める。同額なら試験数最小、それも同じなら英字昇順に連結した文字列で辞書順最初。形式は英字列,総費用。`,
    best.ids + ',' + best.sum,
  );
}

// Additional held-out workloads with coupled constraints.
export const challenge: Scenario[] = [];
function complex(id: string, input: string, expected: string) {
  challenge.push({
    id,
    group: 'development',
    input: input + ' 答えだけ。半角文字、空白なし。',
    pass: (s) => s === expected,
  });
}
for (const [i, capacity, points] of [
  [0, 23, [6, 7, 8, 9, 7, 9, 5, 6, 6, 10, 8, 5]],
  [1, 25, [4, 8, 6, 7, 6, 8, 6, 7, 4, 8, 9, 5]],
  [2, 27, [5, 6, 8, 6, 5, 9, 6, 7, 8, 6, 8, 6]],
  [3, 29, [6, 7, 8, 9, 7, 9, 5, 6, 6, 10, 8, 5]],
] as const) {
  const hours = [3, 4, 6, 5, 3, 7, 2, 6, 3, 5, 4, 3];
  const options = [];
  for (let bits = 1; bits < 4096; bits++) {
    let cost = 0,
      value = 0,
      ids = '';
    hours.forEach((h, j) => {
      if (bits & (1 << j)) {
        cost += h;
        value += points[j];
        ids += String.fromCharCode(65 + j);
      }
    });
    const has = (x: string) => ids.includes(x);
    if (
      cost > capacity ||
      (!has('A') && !has('B')) ||
      (has('D') && !has('A')) ||
      (has('E') && !has('B')) ||
      (has('J') && (!has('G') || !has('H'))) ||
      (has('F') && has('I')) ||
      (has('L') && !has('C')) ||
      (has('K') && has('E'))
    )
      continue;
    options.push({ cost, value, ids });
  }
  options.sort((a, b) => b.value - a.value || a.cost - b.cost || a.ids.localeCompare(b.ids));
  const { ids, cost, value } = options[0];
  complex(
    'release' + i,
    `リリースに機能A〜Lを各0回か1回選ぶ。工数は順に${hours.join(',')}。価値は順に${points.join(',')}。合計工数は${capacity}以下。A,Bの少なくとも1つを含める。DにはA、EにはB、JにはGとHの両方、LにはCが必須。FとIの同時採用禁止。KとEの同時採用禁止。合計価値最大、同点なら工数最少、更に同じなら選択した英字を昇順連結した文字列の辞書順最初。形式は英字列,合計工数,合計価値。`,
    [ids, cost, value].join(','),
  );
}
for (const [i, sequence] of [
  [0, '0A 2B 4C 5A 7B 8D 9C 13A 14D 15E 17B 18F 20G 22C 24D 26A 27F 30B 31E 35C'],
  [1, '0B 1C 3D 5F 6B 8A 9C 10D 12F 13G 14A 16B 18F 19D 23E 24A 27B 29D 31F 32G'],
  [2, '0A 3B 6C 9D 11D 12E 13F 15A 17C 18F 21D 22G 24F 25A 27B 29C 30G 33B 36E 38F'],
  [3, '1C 4A 6B 7F 10G 11D 12A 14C 16B 17A 20D 23E 24B 25C 26G 29E 30A 32D 34G 37C'],
] as const) {
  const posts: { time: number; topic: string }[] = [];
  for (const event of sequence.split(' ')) {
    const time = Number(event.slice(0, -1)),
      topic = event.slice(-1);
    if (
      (time >= 8 && time < 11) ||
      (time >= 23 && time < 25) ||
      posts.filter((p) => time - p.time < 12).length >= 3 ||
      posts.some((p) => time - p.time < 3 || (p.topic === topic && time - p.time < 15))
    )
      continue;
    posts.push({ time, topic });
  }
  complex(
    'activity' + i,
    `ナビへの呼びかけは時刻(分)と話題(英字)の連結。入力は ${sequence} 。初期履歴なし。時刻順に各回、次の禁止条件のどれにも当たらなければ即返信する。8以上11未満と23以上25未満は集中中。直前の返信から3分未満は禁止。直近12分未満に既に3回返信していたら禁止。同じ話題に15分未満前に返信済なら禁止。ちょうど3、12、15分前は各制限の対象外。見送りは履歴に影響しない。返信した入力だけを時刻順にカンマ区切りで返す。`,
    posts.map((p) => p.time + p.topic).join(','),
  );
}
