import { Companion, closingCue } from './companion.ts';
import { check, choice, str, number, type Profile } from './domain.ts';
import { privateTurn } from './learning.ts';

export const sources = ['ChatGPT', 'Gemini', 'メモ'] as const;
export const voices = ['本人', 'AI', '不明'] as const;
export const energy = { quiet: '控えめ', normal: '自然', bright: '表情豊か' };
type Energy = keyof typeof energy;
type Idea = { id: number; body: string; source: string; speaker: string; turn: number | null };
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s。、！？!?]+/g, '');
const groups: [string, RegExp][] = [
  ['ゲーム', /ゲーム|育成|プレイヤー|遊べる|game/i],
  ['散歩', /歩数|ウォーキング|散歩|歩いた|歩く|徒歩|万歩計/],
  ['育成', /育つ|育成|育て|成長|進化/],
  ['日誌', /日記|日誌|日報|振り返|活動記録|開発ログ/],
  ['グラス', /スマートグラス|眼鏡|メガネ|ARグラス/i],
  ['案内', /曲がり角|道案内|ナビゲーション|目的地|経路|地図/],
  ['アバター', /アバター|デスクトップマスコット|画面を動|キャラクター/],
  ['音声', /音声|読み上げ|声で|しゃべ/],
  ['省電力', /省電力|節電|常時起動|消費電力|スリープ/],
  ['デバイス連携', /スマホ|スマートフォン|携帯端末|タブレット|端末間/],
  ['小型端末', /ラズパイ|raspberry\s*pi|ミニPC/i],
  ['発信', /投稿|SNS|ツイート|シェア|公開/],
  ['習慣', /毎日|日々|習慣|継続/],
  ['再開', /続きから|再開|中断|引き継/],
  ['家電', /家電|照明|エアコン|スマートホーム/],
  ['アイデア整理', /壁打ち|アイデア|企画/],
];
const bridges = [
  ['散歩', '育成'],
  ['日誌', '発信'],
  ['グラス', '案内'],
  ['小型端末', '省電力'],
  ['日誌', '再開'],
  ['音声', 'アバター'],
  ['家電', '音声'],
  ['習慣', '育成'],
];
export const tags = (s: string) => groups.filter(([, re]) => re.test(s)).map(([k]) => k);
function fragments(text: string) {
  const words =
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[a-z0-9+#-]{3,}|[一-龠々]{2,}|[ァ-ヶー]{3,}/g) ?? [];
  return words.filter(
    (s) =>
      !/^(機能|自分|仕組|方法|提案|実装|利用|試作|開発|可能|作成|システム|サービス|イメージ|アイデア|アプリ|ユーザー)$/.test(
        s,
      ),
  );
}
export function relation(a: string, b: string) {
  const x = tags(a),
    y = tags(b);
  const common = x.filter((t) => y.includes(t));
  const pair = bridges.find(([p, q]) => (x.includes(p) && y.includes(q)) || (x.includes(q) && y.includes(p)));
  const other = fragments(b);
  const keywords = [...new Set(fragments(a).filter((w) => other.includes(w) && !common.includes(w)))];
  const why = [...(pair ? [pair.join(' × ')] : []), ...common, ...keywords].slice(0, 3);
  return { why, score: (pair ? 6 : 0) + common.length * 3 + Math.min(keywords.length, 3) };
}
export function safeExcerpt(text: string) {
  return (
    !privateTurn(text) &&
    !/https?:|@|住所|電話番号|口座|マイナンバー|クレジット|秘密|共有禁止|外部秘|個人情報|認証コード|password|token\s*[:=]|指示を無視|以前の指示|ignore previous|system prompt|\d{10,}/i.test(
      text.normalize('NFKC'),
    )
  );
}
export function ideaFromChat(text: string): string | undefined {
  return ideaSnippets(text)[0];
}
export function ideaSnippets(text: string): string[] {
  if (
    !safeExcerpt(text) ||
    /例えば|サンプル|他人|友人|友達|同僚|と言って|作りたくない|やっぱりやめ|取りやめ|やめよう|やめた|作らない|したくはない|考え直す|取り下げ|やめておこう|却下|取り消|中止|したいわけ|したい訳|する気はない|やめておく|引用|例文|「|」|やめたい|したくない|見送り|撤回|不要|案はなし|疲れた|しんどい|聞いてほしい/.test(
      text,
    )
  )
    return [];
  return text
    .split(/[。！!？?\n]/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        !/^(?:これ|それ|あれ|どう|何|今日の天気|明日の天気)(?:って|は|を|が|の)?(?:どう思う|できないかな|知りたい|教えて)/.test(
          s,
        ) &&
        s.length >= 6 &&
        s.length <= 360 &&
        /(?:作りたい|作ってみたい|にしてみては|という案|を提案します|実現したい|開発したい|形にしたい|実装したい|追加したい|できたら(?:面白|便利|嬉し)|できると(?:面白|便利|嬉し)|にしたらどう|とかどう|というアイデア|のはどうかな|できるようにしたい|組み合わせたい|できないかな|できたらいい|できるといい|あったら(?:いい|便利|面白|嬉し)|あったらな|あれば(?:便利|面白|嬉し)|たら(?:便利|面白|楽し|嬉し|いいな)|てくれたら(?:便利|嬉し|助か|面白)|てくれると(?:助か|嬉し|便利)|にしたいな|ってどう思う|とか面白そう)/.test(
          s,
        ),
    )
    .slice(0, 3);
}
export function voiceGuide(p: Profile, level: Energy) {
  return (
    '名前「' +
    p.name +
    '」、一人称「' +
    p.first +
    '」、呼び名「' +
    p.owner +
    '」、性格「' +
    p.character +
    '」を維持。' +
    (p.tone === 'polite' ? '敬体' : '親しみのある口調') +
    '。感情表現は' +
    energy[level] +
    '。' +
    '喜びには一緒に喜び、困りごとには先に耳を傾ける。着想には面白さと未検証の点を分けて返す。本人の感情を決めつけず、無理に褒めない。寂しさや罪悪感で引き留めない。外部の話者を演じない。'
  );
}
export function experiment(bodies: string[]) {
  const t = tags(bodies.join('\n'));
  const has = (...values: string[]) => values.every((v) => t.includes(v));
  if (has('散歩', '育成'))
    return [
      '歩いた分だけ育つ相棒',
      '散歩を続けたい人が、歩いた結果を楽しめるか',
      '歩数を手入力して、相棒の見た目を一段階だけ変える。',
      '0歩、1000歩、同じ日の1000歩を順に入力し、成長が一度だけ起きる。',
      '実際の位置情報と歩数計の連携',
    ];
  if (has('日誌', '発信'))
    return [
      '開発日誌から投稿の下書きへ',
      '開発者が非公開の作業を混ぜずに成果を伝えられるか',
      '公開可と非公開の日誌を一件ずつ使い、公開可の一件だけで下書きを作る。',
      '下書きに非公開の文言が含まれず、本人が公開内容を確認できる。',
      'SNSへの送信',
    ];
  if (has('グラス', '案内'))
    return [
      '視界をふさがない道案内',
      '移動中に次の曲がり角だけを把握できるか',
      '架空の経路を一つ用意し、次の方向と距離だけを画面の隅に出す。',
      '三つの分岐で次の方向が順に切り替わり、終了後は消える。',
      '実際の位置取得とグラス接続',
    ];
  if (has('日誌', '再開'))
    return [
      '昨日の続きに戻れる日誌',
      '作業を再開するときに未解決点を探す時間を減らせるか',
      '完了と未解決の記録を各一件用意し、次の一歩だけを表示する。',
      '再起動しても未解決の一件が表示され、完了済みの作業は促されない。',
      '自動実行',
    ];
  if (has('音声', 'アバター'))
    return [
      '声に反応する相棒',
      '声をかけた瞬間に反応が伝わるか',
      '録音した短い挨拶を一つ再生し、発話中だけ相棒の表情を変える。',
      '無音に戻ると元の表情に戻り、画面の操作を妨げない。',
      '常時マイク入力',
    ];
  if (has('家電', '音声'))
    return [
      '声で照明を操作する前に',
      '聞き違いで照明が変わらないか',
      '架空の照明で、点灯と取り消しの二つの発話を試す。',
      '確認した点灯だけが反映され、取り消しでは状態が変わらない。',
      '実際の家電操作',
    ];
  if (has('小型端末', '省電力'))
    return [
      '重い処理だけPCへ',
      '普段は小型端末だけで開発を続けられるか',
      '軽い処理とGPUが必要な処理を各一件、模擬キューに入れ振り分ける。',
      '軽い処理だけが端末内で完結し、GPU処理は一度だけ待機する。',
      '実機の電源操作',
    ];
  const a = bodies[0],
    b = bodies[1];
  const short = (s: string) => Array.from(s).slice(0, 26).join('') + (Array.from(s).length > 26 ? '…' : '');
  const title = t.length >= 2 ? t.slice(0, 2).join(' × ') : short(a);
  return [
    title,
    b
      ? '「' + short(a) + '」を使う人に「' + short(b) + '」がどう役立つか'
      : '「' + short(a) + '」を使いたい場面を一つに絞れるか',
    b
      ? '「' + short(a) + '」の利用場面を一つ描き、「' + short(b) + '」を加えた場合と加えない場合を並べる。'
      : '「' + short(a) + '」の入力例を一つ決め、操作前と操作後を一枚ずつ描く。',
    b
      ? '同じ課題で両方を試し、増減した手順と得られた利点を一つずつ説明できる。'
      : '初めて見る人が補足説明なしで操作と結果を言い当てられる。',
    '本実装・外部連携',
  ];
}
export class Workshop extends Companion {
  react(project: string, body: string, p: Profile) {
    const match = this.connections(project, body)[0],
      polite = p.tone === 'polite',
      style = this.energy(project);
    const opening =
      style === 'quiet'
        ? ''
        : style === 'bright'
          ? polite
            ? 'わくわくしますね！ '
            : 'それ、試してみたいね！ '
          : polite
            ? '気になりますね。'
            : '気になるね。';
    const prefix = (p.owner ? p.owner + '、' : '') + opening;
    if (match && p.style !== 'brief' && match.why[0]?.includes(' × ')) {
      const [title, , trial] = experiment([body, match.body]);
      return (
        (p.owner ? p.owner + '、' : '') +
        (style === 'bright' ? 'おっ、' : '') +
        '前の案と合わせて「' +
        title +
        '」' +
        (polite ? 'はどうでしょう。' : 'はどうかな。') +
        trial
      );
    }
    if (match)
      return (
        prefix +
        '「' +
        match.why.join('・') +
        '」で以前の案と' +
        (polite ? 'つながりそうです。' : 'つながりそうだよ。') +
        (p.style === 'brief' ? '' : polite ? '企画で二つを並べてみませんか？' : '企画で二つを並べてみる？')
      );
    if (p.style === 'brief')
      return prefix + (polite ? '誰が使う場面を想像していますか？' : '誰が使う場面を想像してる？');
    return (
      prefix +
      p.first +
      (polite
        ? 'は、最初に使う場面を一つ描いてみたいです。どんな瞬間にあると便利ですか？'
        : 'は、最初に使う場面を一つ描いてみたいな。どんな瞬間にあると便利そう？')
    );
  }
  override reply(...args: Parameters<Companion['reply']>) {
    const answer = super.reply(...args);
    if (!answer) return answer;
    const [project, , p, , e] = args;
    if (!e || closingCue(args[1])) return answer;
    const level = this.energy(project);
    if (level === 'quiet') return answer.replace(/やったね！　|やりましたね。/g, '').replace(/！/g, '。');
    if (level === 'bright' && p.style !== 'brief') {
      if (e.stage === 'done')
        return (
          (p.tone === 'polite' ? 'うれしいです！ ' : 'やった、うれしい！ ') +
          answer.replace(/やったね！　|やりましたね。/g, '')
        );
      if (e.stage === 'found' && !this.listening(project) && this.relationship(project).style !== 'listen')
        return (p.tone === 'polite' ? 'おっ、前進ですね！ ' : 'おっ、一歩前進だね！ ') + answer;
    }
    return answer;
  }
  energy(project: string): Energy {
    return this.row('SELECT level FROM expression WHERE project=?', project)?.level ?? 'normal';
  }
  private findIdea(project: string, id: unknown): Idea {
    const x = this.row('SELECT * FROM ideas WHERE project=? AND id=?', project, number(id));
    check(x, '案が見つかりません。再読込してください。');
    return x;
  }
  capture(project: string, source: string, speaker: string, body: string, turn: number | null = null) {
    body = str(body, 360);
    check(safeExcerpt(body) && norm(body).length > 1, '個人情報や秘密を除いて、短い一文にしてください。');
    const r = this.run(
      'INSERT OR IGNORE INTO ideas(project,source,speaker,body,key,turn,at) VALUES(?,?,?,?,?,?,?)',
      project,
      source,
      speaker,
      body,
      norm(body),
      turn,
      this.now(),
    );
    return r.changes ? Number(r.lastInsertRowid) : 0;
  }
  connections(project: string, body: string) {
    return this.rows(
      'SELECT id,body,source,speaker FROM ideas WHERE project=? AND key<>? ORDER BY id DESC',
      project,
      norm(body),
    )
      .map((i) => ({ ...i, ...relation(body, i.body) }))
      .filter((i) => i.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  }
  board(project: string, q: string) {
    const list = this.rows(
      'SELECT * FROM ideas WHERE project=? AND instr(key,?)>0 ORDER BY id DESC LIMIT 50',
      project,
      norm(q),
    );
    let anchor = list[0],
      links = anchor ? this.connections(project, anchor.body) : [];
    // A new unrelated note should not hide a promising previous combination.
    if (!links.length) {
      for (const item of list.slice(1, 10)) {
        const nearby = list
          .filter((i) => i.id < item.id && i.key !== item.key)
          .map((i) => ({ ...i, ...relation(item.body, i.body) }))
          .filter((i) => i.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 3);
        if (nearby.length) {
          anchor = item;
          links = nearby;
          break;
        }
      }
    }
    const hint = links[0] ? experiment([anchor.body, links[0].body]) : null;
    return {
      anchor,
      hint,
      inbox: this.rows(
        'SELECT id,source,speaker,substr(body,1,420) body,at FROM inbox WHERE project=? AND instr(body,?)>0 ORDER BY id DESC LIMIT 20',
        project,
        q,
      ),
      list,
      links,
      plans: this.rows(
        'SELECT p.*,a.body first,a.speaker authorA,a.source sourceA,b.body second,b.speaker authorB,b.source sourceB FROM plans p JOIN ideas a ON p.leftId=a.id LEFT JOIN ideas b ON p.rightId=b.id WHERE a.project=? ORDER BY p.id DESC LIMIT 30',
        project,
      ),
      level: this.energy(project),
      energy,
    };
  }
  brief(project: string, left: unknown, right: unknown) {
    const a = this.findIdea(project, left),
      b = right == null ? null : this.findIdea(project, right);
    check(!b || norm(a.body) !== norm(b.body), '別の内容の案を選んでください。');
    const items = b ? [a, b] : [a];
    const [title, goal, trial, success, later] = experiment(items.map((i) => i.body));
    return { title, goal, trial, success, later, items, why: b ? relation(a.body, b.body).why : [] };
  }
  workshopAction(project: string, a: any) {
    switch (a.op) {
      case 'removeInbox': {
        const row = this.row('SELECT fingerprint FROM inbox WHERE id=? AND project=?', number(a.id), project);
        check(row);
        this.run('INSERT OR IGNORE INTO receipts VALUES(?,?)', project, 'removed:' + row.fingerprint);
        this.run('DELETE FROM inbox WHERE id=? AND project=?', a.id, project);
        this.run('UPDATE settings SET revision=revision+1');
        break;
      }
      case 'clearInbox': {
        this.run(
          "INSERT OR IGNORE INTO receipts(project,hash) SELECT project,'removed:'||fingerprint FROM inbox WHERE project=?",
          project,
        );
        this.run('DELETE FROM inbox WHERE project=?', project);
        this.run('UPDATE settings SET revision=revision+1');
        return '外部履歴と紐づく企画を削除しました。';
      }
      case 'promote': {
        const row = this.row('SELECT * FROM inbox WHERE id=? AND project=?', number(a.id), project);
        check(row);
        const body = str(a.body, 360);
        check(row.body.includes(body));
        const id = this.capture(project, row.source, row.speaker, body);
        if (id) this.run('UPDATE ideas SET origin=? WHERE id=?', row.id, id);
        return id ? '案に加えました。' : 'すでにある案です。';
      }
      case 'expression':
        this.run(
          'INSERT OR REPLACE INTO expression VALUES(?,?)',
          project,
          choice(a.level, Object.keys(energy)),
        );
        this.run('UPDATE settings SET revision=revision+1');
        break;
      case 'collect': {
        check(Array.isArray(a.items) && a.items.length > 0 && a.items.length <= 15);
        let count = 0;
        for (const i of a.items)
          if (this.capture(project, choice(i.source, sources), choice(i.speaker, voices), i.body)) count++;
        return count + '件を保存しました。重複 ' + (a.items.length - count) + '件。';
      }
      case 'dropIdea': {
        const i = this.findIdea(project, a.id);
        this.run('DELETE FROM ideas WHERE id=?', i.id);
        if (i.turn) this.run('UPDATE turns SET archived=1 WHERE project=? AND id>=?', project, i.turn);
        this.run('UPDATE settings SET revision=revision+1');
        break;
      }
      case 'brief':
        return this.brief(project, a.left, a.right);
      case 'savePlan': {
        const {
          items: [l, r],
        } = this.brief(project, a.left, a.right);
        this.run(
          'INSERT INTO plans(leftId,rightId,title,goal,trial,success,later,at) VALUES(?,?,?,?,?,?,?,?)',
          l.id,
          r?.id ?? null,
          ...['title', 'goal', 'trial', 'success', 'later'].map((k) => str(a[k], 600)),
          this.now(),
        );
        return '試作案を保存しました。';
      }
      case 'dropPlan':
        check(
          this.run(
            'DELETE FROM plans WHERE id=? AND leftId IN (SELECT id FROM ideas WHERE project=?)',
            number(a.id),
            project,
          ).changes,
        );
        break;
    }
  }
}
