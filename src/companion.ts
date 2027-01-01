import { Routines } from './routines.ts';
import {
  supportIntent,
  check,
  choice,
  number,
  str,
  normalize,
  localTime,
  quiet,
  type Profile,
} from './domain.ts';
import { eligible, privateTurn } from './learning.ts';

export const stages = {
  stuck: '行き詰まり',
  found: '発見',
  tried: '試したこと',
  done: '達成',
  next: '次の一歩',
  moment: '思い出',
};
export const approaches = {
  listen: 'まず話を聞く',
  plan: '小さな一歩を提案する',
  cheer: '進んだところを伝える',
};
type Style = keyof typeof approaches;
type Stage = keyof typeof stages;
type Entry = { body: string; stage: Stage; topic: string };
type Episode = Entry & { turn: number; day: string; at: number; version: number };
const dayMs = 86400000;
const unfinished = ['stuck', 'found', 'next', 'tried'];
const label = (day: string) =>
  day.slice(0, 4) + '年' + Number(day.slice(4, 6)) + '月' + Number(day.slice(6)) + '日';
export function topicName(s: string) {
  const t = s.replace(
    /^(?:(?:今日は?|明日は?|初めて|昨日から悩んでた|さっき|やっと|ようやく|ついに|とうとう|今度は|また|無事に|まずは|次は|私は|昨日から|ずっと)[、, ]*)+/,
    '',
  );
  const head = t.split(
    /が|を|は|で|に|の(?:原因|問題|不具合|バグ|修正|エラー|実装|テスト|続き)|[、。！？!?]/,
  )[0];
  return head.length >= 2 &&
    head.length <= 36 &&
    head !== t &&
    !/^(これ|それ|あれ|さっき|昨日|原因|問題|今回|前回|同じ|こっち|自分|明日|なんとか|やること)$/.test(head)
    ? head
    : '';
}
function topicOf(s: string) {
  return normalize(topicName(s));
}
function diaryEligible(text: string) {
  if (
    privateTurn(text) ||
    text.length > 500 ||
    /(?:パスコード|認証コード|暗証|シークレット|ログイン情報|token|password|診察|通院|治療|病院|処方|位置情報|現在地|ID番号|友だち|先輩|知人|彼氏|彼ら|チームメイト|コード例|サンプル|\d{10,})/i.test(
      text,
    ) ||
    /昨日(?!から悩んでた)|先週|昔は|以前|明後日|とか言|という例|かどうか|だそう|としたら|できたら|た場合|という設定|と言われ|と言わ|そうです|気がする|っぽい|かもしれ|わけじゃ|わけでは|とは限|ないことはない|(?:直った|できた|通った|成功した|完成した|解決した)(?:ら|はず|か|と)|[?？]/.test(
      text,
    )
  )
    return;
  // Unlike enduring preferences, a dated observation may concern just today.
  if (
    !eligible(
      text
        .replace(/かない|かなかった/g, '')
        .replace(/昨日から悩んでた|今日|今回|さっき|今だけ|今週|とりあえず|明日は?/g, ''),
    )
  )
    return;
  return true;
}

// Only the current utterance can become a dated event. The provider cannot supply its text or topic.
export function personalEvent(text: string): Entry | undefined {
  if (text.length > 120 || !diaryEligible(text)) return;
  const body = text.replace(/[。！!]+$/, '');
  if (/[。！!\n]|誰か|知り合い|先生|子供|子ども|両親|父|母|兄|姉|弟|妹|後輩|彼|さん|くん|ちゃん|他人|という話|聞いた|みたい|そうだ|夢の中|架空|だったら|なくて|なかった|明日|作り話|日誌|残さないで|記憶|記録|判定|分類|保存|observation|milestone|meaningful/i.test(body)) return;
  if (!/(?:た|だ)(?:よ|ね|んだ|んだよ|んです)?$/.test(body)) return;
  const topic = topicOf(body);
  if (topic.length < 3) return;
  return { body, topic, stage: 'moment' };
}

export function detect(text: string): Entry | undefined {
  if (!diaryEligible(text)) return;
  // A standalone reaction loses its subject. Retain just the adjacent event and
  // reaction, verbatim, when the speaker clearly describes a personal experience.
  const personal = !/(?:が|誰か|知り合い|子ども|子供|家族|父|母|兄|姉|弟|妹|さん|くん|ちゃん|他の人|彼|聞いた|という話|みたい|そうだ|ごっこ|夢の中|架空|だったら)/.test(text);
  const pair = personal && text.match(
    /(?:^|[。！!\n])\s*([^。！!\n]+(?:見た|見られた|出会えた|焼いた|描いた|撮った|弾けた|登った|走り切った)(?:んだ|よ)?[。！!]\s*(?:すごく|本当に|とても)?(?:嬉しかった|うれしかった|楽しかった|感動した)(?:よ|んだ)?)[。！!]*$/,
  );
  if (pair && pair[1].length <= 160 && topicOf(pair[1]).length >= 3)
    return { body: pair[1], stage: 'moment', topic: topicOf(pair[1]) };
  for (const part of text.split(/[。！!\n]/).reverse()) {
    const body = part.trim();
    if (!body || body.length > 160) continue;
    if (/(?:明日|次は|今度は)/.test(body) && !/^(明日は?|次は|今度は)/.test(body)) continue;
    const s = body.replace(/(?:んです|です|よね|だよ|よ|ね|なあ|な|んだ|んだよ|んですよね|んだけど)$/, '');
    let stage: Stage | undefined;
    if (
      /(?:行き詰まった|詰まってる|詰まった|詰まっている|進まない|直らない|動かない|動かなかった|できなかった|うまくいかない|失敗した|落ちる|通らない|通らなかった|解決していない|解決してない|終わらない|苦戦している|苦戦中)$/.test(
        s,
      )
    )
      stage = 'stuck';
    else if (
      /(?:原因|条件|理由|箇所|問題点|再現手順|手がかり).{0,28}(?:分かった|わかった|見つかった|判明した|特定できた|絞れた|切り分けた|分かりました|わかりました)$/.test(
        s,
      )
    )
      stage = 'found';
    else if (
      /(?:試した|試してみた|試しました|調べた|検証した|作ってみた|切り分けた|取り組んだ|実験した)$/.test(s)
    )
      stage = 'tried';
    else if (
      /^(?:明日は?|次は|今度は).+(?:試す|調べる|確認する|から始める|直す|進める|やる|作る|する|取り組む)$/.test(
        s,
      )
    )
      stage = 'next';
    else if (
      /(?:直った|直した|直りました|解決した|解決できた|できた|完成した|完成しました|公開した|動いた|通った|通りました|成功した|リリースした|仕上げた|終わった|実装した|改善した|改善しました|作った|できました|動きました)$/.test(
        s,
      )
    )
      stage = 'done';
    else if (/(?:嬉しかった|うれしかった|楽しかった|印象に残った|感動した|思い出になった)$/.test(s))
      stage = 'moment';
    // Save a concrete first experience, not every routine errand or future intention.
    if (
      !stage && personal && /^(?:今日[は、, ]*)?初めて[、, ]*.+(?:焼いた|育てた|編んだ|描いた|撮った|登った|走り切った|弾けた|出場した|参加した|披露した)$/.test(s)
      && topicOf(body).length >= 3
    ) stage = 'moment';
    if (stage && !(/^(明日は?|次は|今度は)/.test(body) && stage !== 'next'))
      return { body, stage, topic: topicOf(body) };
  }
}
export function responseSignal(s: string): Style | undefined {
  if (
    /^(?:話を|ただ)?聞いて(?:くれ|もらえ)(?:て|ると)(?:助かる|助かった|嬉しい|うれしい|ありがとう|安心する|安心した)[。！!]*$/.test(
      s,
    )
  )
    return 'listen';
  if (
    /^(?:次の一歩|提案|アドバイス|具体案|手順)(?:が|は)(?:助かった|助かる|役に立った|ありがたい)[。！!]*$/.test(
      s,
    )
  )
    return 'plan';
  if (
    /^(?:励ましてくれて|応援してくれて|励ましが|応援が)(?:助かった|嬉しかった|ありがとう|うれしい|嬉しい)[。！!]*$/.test(
      s,
    )
  )
    return 'cheer';
}
function memoryQuestion(s: string) {
  return s.match(
    /^(?:前に|以前|昔|あの時の)?(.{2,50}?)(?:のこと|の件|の話|の思い出)(?:を|、)?(?:覚えてる|覚えている|覚えていますか|教えて)[？?。！!]*$/,
  )?.[1];
}
export function sortTogether(user: string) {
  return /^(?:じゃあ、?)?(?:一緒に)?整理(?:して|しよう|してほしい|したい|お願い|でお願い)[。！!]*$/.test(
    user,
  );
}

export function closingCue(user: string) {
  const tail =
    user
      .split(/[。！!\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .at(-1) ?? '';
  return supportIntent(tail) ? tail : '';
}

export function thanks(user: string) {
  return /^(?:どうも|いつも|今日も)?ありがと(?:う|ー)(?:ね|ございます|ございました)?[。！!]*$/.test(user);
}

export function salutation(user: string, polite: boolean) {
  const word = user.replace(/[。！!]/g, '');
  if (word === 'ただいま') return polite ? 'おかえりなさい。' : 'おかえり。';
  if (polite && word === 'おはよう') return 'おはようございます。';
  return word + '。';
}

export function intent(s: string) {
  const need = supportIntent(s);
  if (need) return need;
  if (
    /^(?:今日の(?:日誌|振り返り|まとめ)|今日は何した|今日やったこと)(?:を見せて|を教えて)?[。！？!?]*$/.test(
      s,
    )
  )
    return 'day';
  if (
    /^(?:前回の続き|昨日の続き|続きから|続きやろう|どこまでやった|どこまで進んだ|前回どこまで)(?:から|を教えて|やろう|だっけ)?[。！？!?]*$/.test(
      s,
    )
  )
    return 'resume';
  if (/^思い出[：:]/.test(s) || memoryQuestion(s)) return 'history';
  if (/^(こんにちは|おはよう|ただいま|こんばんは)[。！!]*$/.test(s)) return 'hello';
}
export class Companion extends Routines {
  learning(project: string) {
    return !this.row('SELECT 1 FROM paused WHERE project=?', project);
  }
  day() {
    return localTime(this.now(), this.profile().zone).day;
  }
  relationship(project: string) {
    const days = this.rows(
      'SELECT day,style,turn FROM support WHERE project=? AND at>? ORDER BY at DESC,turn DESC LIMIT 5',
      project,
      this.now() - 90 * dayMs,
    );
    const votes = days.map((d) => d.style as Style);
    const winner = votes.find(
      (s) =>
        votes.filter((x) => x === s).length >= 2 && votes.filter((x) => x === s).length > votes.length / 2,
    );
    return { days, style: winner ?? null };
  }
  diary(project: string, query = '', limit = 60): Episode[] {
    return this.rows(
      'SELECT turn,at,day,stage,body,topic,version FROM diary WHERE project=? AND instr(search,?)>0 ORDER BY turn DESC LIMIT ?',
      project,
      normalize(query),
      limit,
    ) as Episode[];
  }
  private prior(project: string, topic: string): Episode | undefined {
    if (!topic) return;
    return this.row(
      "SELECT * FROM diary WHERE project=? AND topic=? AND stage!='moment' ORDER BY turn DESC LIMIT 1",
      project,
      topic,
    );
  }
  // Only an explicit return to the same activity, never a generic keyword match.
  phoneMoment(project: string, user: string): Episode | undefined {
    if (!/^(?:また|次は|今度は|もう一度|久しぶりに)/.test(user) ||
        /一般的|一般論|抜きで|思い出さないで|触れず|触れないで|忘れて|話したくない|関係なく|使わず|使わないで|別の話|持ち出さないで|(?:過去|前)の話は(?:なし|しないで)/.test(user)) return;
    const topic = topicOf(user.replace(/^(?:もう一度|久しぶりに)[、, ]*/, ''));
    if (topic.length < 3) return;
    const item = this.row(
      `SELECT d.*,t.revised,t.predecessor,t.archived,t.mode FROM diary d
       JOIN revisionTurns t ON t.id=d.turn
       WHERE d.project=? AND d.topic=? ORDER BY d.turn DESC LIMIT 1`,
      project, topic,
    );
    if (item?.stage === 'moment' && item.at > this.now() - 90 * dayMs && item.day < this.day() &&
        !item.archived && !item.revised && !item.predecessor &&
        ['phone-0-once-api', 'phone-0-auto-local'].includes(item.mode)) return item;
  }
  private openEntry(project: string): Episode | undefined {
    // Latest status per subject. A different topic never closes a thread.
    return this.row(
      "SELECT * FROM diary d WHERE project=? AND stage IN ('stuck','found','next','tried') AND topic!='' AND NOT EXISTS (SELECT 1 FROM diary x WHERE x.project=d.project AND x.topic=d.topic AND x.stage!='moment' AND x.turn>d.turn) ORDER BY turn DESC LIMIT 1",
      project,
    );
  }
  companionView(project: string, query: string) {
    const stats = this.row(
      'SELECT count(*) total,count(DISTINCT day) days,min(day) first FROM diary WHERE project=?',
      project,
    );
    return {
      stages,
      approaches,
      today: this.day(),
      stats,
      relationship: this.relationship(project),
      entries: this.diary(project, query),
    };
  }
  vote(project: string, turn: number, style: Style) {
    check(!this.row('SELECT 1 FROM paused WHERE project=?', project), '自動記憶を停止中です。');
    const row = this.row('SELECT day,at FROM diary WHERE project=? AND turn=?', project, turn);
    check(row, '日誌を読み直してください。');
    this.run(
      'INSERT OR REPLACE INTO support(project,day,turn,style,at) VALUES(?,?,?,?,?)',
      project,
      row.day,
      turn,
      style,
      row.at,
    );
    this.run('UPDATE settings SET revision=revision+1');
  }
  journalAction(project: string, a: any) {
    if (a.op === 'support')
      return this.vote(project, number(a.id), choice(a.style, Object.keys(approaches) as Style[]));
    if (a.op === 'resetSupport') this.run('DELETE FROM support WHERE project=?', project);
    else {
      const row = this.row(
        'SELECT * FROM diary WHERE project=? AND turn=? AND version=?',
        project,
        number(a.id),
        number(a.version),
      );
      check(row, '日誌を読み直してください。');
      if (a.op === 'removeEntry') this.run('DELETE FROM diary WHERE turn=?', row.turn);
      else {
        const body = str(a.body, 160);
        check(!privateTurn(body));
        this.run(
          'UPDATE diary SET body=?,search=?,topic=?,stage=?,version=version+1 WHERE turn=?',
          body,
          normalize(body),
          topicOf(body),
          choice(a.stage, Object.keys(stages)),
          row.turn,
        );
        this.run('DELETE FROM support WHERE turn=?', row.turn);
      }
      // Old replies may cite the former excerpt. Keep them display-only.
      this.run('UPDATE turns SET archived=1 WHERE project=? AND id>=?', project, row.turn);
    }
    this.run('UPDATE settings SET revision=revision+1');
  }
  // Only an unambiguous reference to a previously shared, ordinary phone turn.
  // Resolve locally after accepting the reply, without extending the model history.
  reconsider(project: string, event: Entry) {
    const noun = event.body.match(/^(?:あの|例の|この前の)([一-龠ァ-ヶー]{2,16})(?:は|が|を|、)/)?.[1];
    if (!noun || !/(?:大切|大事|宝物|欠かせない|特別|かけがえ)/.test(event.body) ||
        /(?:じゃな|ではな|なくな|なくて|手放|捨て|別の|他の)/.test(event.body)) return false;
    const rows = this.rows(
      `SELECT t.id,t.user,t.at FROM modelTurns t JOIN ordinaryTurns o ON o.turn=t.id
       WHERE t.project=? AND t.mode='phone-0-auto-api' AND t.archived=0 AND t.at>?
       AND instr(t.user,?)>0 ORDER BY t.at DESC LIMIT 2`,
      project, this.now() - 30 * dayMs, noun,
    );
    if (rows.length !== 1) return false;
    const t = rows[0];
    const previous = personalEvent(t.user);
    if (!previous || !new RegExp('(?:^|で|の|に|、)' + noun + '(?:を|が|は)').test(previous.body)) return false;
    this.rememberEntry(project, t.id, previous, t.at);
    this.run("UPDATE turns SET mode='phone-0-once-api' WHERE id=?", t.id);
    this.run('DELETE FROM ordinaryTurns WHERE turn=?', t.id);
    return true;
  }
  rememberEntry(project: string, turn: number, e: Entry, at = this.now()) {
    this.run(
      'INSERT INTO diary(project,turn,at,day,body,search,stage,topic) VALUES(?,?,?,?,?,?,?,?)',
      project,
      turn,
      at,
      localTime(at, this.profile().zone).day,
      e.body,
      normalize(e.body),
      e.stage,
      e.topic,
    );
  }
  recall(project: string, user: string, entry?: Entry) {
    const kind = intent(user);
    if (kind === 'day')
      return (
        this.rows(
          'SELECT * FROM diary WHERE project=? AND day=? ORDER BY turn DESC LIMIT 5',
          project,
          this.day(),
        ) as Episode[]
      ).reverse();
    if (kind === 'history') {
      const q = str(memoryQuestion(user) ?? user.slice(4), 80);
      check(normalize(q));
      const recent = this.diary(project, q, 5).reverse();
      if (recent.length === 5) {
        // Preserve where a long-running story began.
        recent[0] = this.row(
          'SELECT * FROM diary WHERE project=? AND instr(search,?)>0 ORDER BY turn LIMIT 1',
          project,
          normalize(q),
        );
      }
      return recent;
    }
    if (kind === 'resume' || kind === 'hello') {
      const open = this.openEntry(project);
      const latest = this.diary(project, '', 1)[0];
      const item = kind === 'resume' && latest && !latest.topic ? latest : (open ?? latest);
      if (
        kind === 'hello' &&
        (!open ||
          !item ||
          item.stage === 'stuck' ||
          this.row(
            `SELECT 1 FROM mutedQuestions m JOIN interests w ON m.id=w.id JOIN diary d ON d.turn=w.entry WHERE d.project=? AND d.topic=? AND d.turn<=? AND NOT EXISTS(SELECT 1 FROM diary z WHERE z.project=d.project AND z.topic=d.topic AND z.turn BETWEEN d.turn AND ? AND z.stage='done')`,
            project,
            item.topic,
            item.turn,
            item.turn,
          ) ||
          this.row('SELECT 1 FROM greetings WHERE project=? AND day>?', project, item.day) ||
          item.day === this.day() ||
          this.now() - item.at > 7 * dayMs)
      )
        return [];
      return item ? [item] : [];
    }
    const prior = this.prior(project, entry?.topic ?? topicOf(user));
    return prior ? [prior] : [];
  }
  // Temporary conversational context, never a preference vote. No new data to expire or erase.
  listening(project: string) {
    const recent = this.rows(
      "SELECT user FROM turns WHERE project=? AND archived=0 AND mode IN ('local','phone-0-local','phone-0-social','phone-0-auto-local') AND at BETWEEN ? AND ? ORDER BY id DESC LIMIT 6",
      project,
      this.now() - 15 * 60000,
      this.now(),
    );
    for (const { user } of recent) {
      if (
        sortTogether(user) ||
        thanks(user) ||
        intent(user) === 'hello' ||
        /^(もう大丈夫|もう元気|作業再開|休憩終わり)[。！!]*$/.test(user)
      )
        break;
      const cue = closingCue(user);
      if (cue) return supportIntent(cue) === 'listen';
    }
    return false;
  }

  followUp(project: string, user: string, p: Profile, allowDiary = true) {
    const polite = p.tone === 'polite';
    if (sortTogether(user) && allowDiary) {
      const last = this.diary(project, '', 1)[0];
      if (!last || this.now() - last.at > 15 * 60000 || !['stuck', 'tried', 'found'].includes(last.stage))
        return polite ? 'どの話から整理しましょうか？' : 'どの話から整理しようか？';
      if (last.stage === 'found')
        return polite
          ? 'その手がかりを確かめるなら、どの条件を一つ変えられそうですか？'
          : 'その手がかりを確かめるなら、どの条件を一つ変えられそう？';
      const context =
        p.style === 'brief' ? '' : '「' + last.body + '」' + (polite ? 'の件ですね。' : 'のことだね。');
      return (
        context +
        (polite ? '期待した動きと、実際の動きはどう違いましたか？' : 'どうなるはずで、実際にはどうなった？')
      );
    }
    if (!this.listening(project) || /[「」『』？?]|教えて|調べて|検索|依頼|通知|覚えて|見せて/.test(user))
      return;
    if (
      /(?:つらい|しんどい|悔しい|うまくいかない|進まない|直らない|不安だ|大変だった)(?:んだ|んだよね|です|なあ)?[。！!…]*$/.test(
        user,
      )
    )
      return polite
        ? 'それはしんどいですね。今は答えを急がなくて大丈夫ですよ。'
        : 'それはしんどいね。今すぐ答えを出さなくてもいいよ。';
    if (/(?:なんだ|んだよね|のに|だった|だったんだ|でさ|だけど|だよね|んです)[。！!…]*$/.test(user))
      return polite ? 'ええ、聞いていますよ。' : 'うん、聞いてるよ。';
  }

  reply(project: string, user: string, p: Profile, history: Episode[], e?: Entry) {
    const polite = p.tone === 'polite',
      who = p.owner ? p.owner + '、' : '';
    const kind = intent(user),
      prior = history[0];
    const say = (casual: string, formal: string) => who + (polite ? formal : casual);
    if (thanks(user)) return say('どういたしまして。', 'どういたしまして。');
    if (kind === 'rest' && user.startsWith('おやすみ'))
      return say('おやすみ。ゆっくり眠ってね。', 'おやすみなさい。ゆっくり休んでくださいね。');
    if (kind === 'rest' || (user.includes('そっとしておいて') && kind === 'listen'))
      return say(
        '今日はここまでにしよう。ゆっくり休んでね。',
        '今日はここまでにしましょう。ゆっくり休んでくださいね。',
      );
    // A second disclosure is a continuation, not a new request for advice.
    // Use only adjacent non-archived turns in this project.
    if (kind === 'listen' && !e && this.learning(project)) {
      const [previous, earlier] = this.rows(
        'SELECT user,mode,archived,at FROM turns WHERE project=? ORDER BY id DESC LIMIT 2',
        project,
      );
      if (
        previous &&
        !previous.archived &&
        ['local', 'phone-0-local', 'phone-0-auto-local', 'phone-0-social'].includes(previous.mode) &&
        previous.at <= this.now() &&
        previous.at > this.now() - 15 * 60000 &&
        intent(previous.user) === 'listen'
      ) {
        const lonely = /寂しい|さみしい|孤独/;
        const tired = /疲れた|しんどい|つらい|辛い/;
        const feeling = lonely.test(user) ? lonely : tired.test(user) ? tired : undefined;
        if (
          feeling &&
          feeling.test(previous.user) &&
          earlier &&
          !earlier.archived &&
          earlier.at > this.now() - 15 * 60000 &&
          ['local', 'phone-0-local', 'phone-0-auto-local', 'phone-0-social'].includes(earlier.mode) &&
          intent(earlier.user) === 'listen' &&
          feeling.test(earlier.user)
        ) {
          return say('うん。聞いてるよ。', 'ええ、聞いていますよ。');
        }
        if (lonely.test(user) && lonely.test(previous.user))
          return say(
            'うん。ここにいるよ。話がまとまってなくても、そのまま聞くよ。',
            'ええ、ここで聞いています。話がまとまっていなくても大丈夫ですよ。',
          );
        if (tired.test(user) && tired.test(previous.user))
          return say(
            'うん、しんどいね。無理に言葉にしなくてもいいよ。',
            'しんどいですね。無理に言葉にしなくても大丈夫ですよ。',
          );
      }
    }
    if (kind === 'listen' && /寂しい|さみしい|孤独/.test(user))
      return say('そっか、寂しいんだね。ここで一緒に話そう。', '寂しいんですね。ここで一緒に話しましょう。');
    if (kind === 'listen' && /疲れた|しんどい|つらい|辛い/.test(user)) {
      if (e?.stage === 'done')
        return say('やったね。今日はもう、ゆっくりしよう。', 'やりましたね。今日はゆっくりしましょう。');
      return say('お疲れさま。うん、聞いてるよ。', 'お疲れさまです。お話、聞いていますよ。');
    }
    if (kind === 'listen' && /聞いて/.test(user))
      return say('うん。話したいところからでいいよ。', 'はい。話したいところからで大丈夫ですよ。');
    if (kind === 'listen')
      return say(
        'うん、聞いてるよ。今はうまく言葉にできなくても大丈夫。',
        '聞いていますよ。今はうまく言葉にできなくても大丈夫です。',
      );
    if (kind === 'day' || kind === 'history') {
      if (!history.length) return say('該当する記録はまだないよ。', '該当する記録はまだありません。');
      const lines = history.map((h) => label(h.day) + '・' + stages[h.stage] + '　' + h.body);
      if (kind === 'day' && p.style !== 'brief') {
        const last = history.at(-1)!;
        const start = history.find((h) => h.topic && h.topic === last.topic && h.stage === 'stuck');
        if (start && last.stage === 'done')
          lines.push(
            say(
              '最初に詰まっていたところから、ここまで来たね。お疲れさま。',
              '最初に詰まっていたところから、ここまで来ましたね。お疲れさまでした。',
            ),
          );
        else if (last.stage === 'found')
          lines.push(
            say(
              '今日つかんだ手がかり、次に続けるときに思い出そう。',
              '今日つかんだ手がかり、次に続けるときに振り返りましょう。',
            ),
          );
      }
      return lines.join('\n');
    }
    if (kind === 'resume' || (kind === 'hello' && prior)) {
      if (!prior) return say('続きの記録はまだないよ。', '続きの記録はまだありません。');
      const today = this.day();
      const yesterday = new Date(
        Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6)) - dayMs,
      )
        .toISOString()
        .slice(0, 10)
        .replaceAll('-', '');
      const when =
        prior.day === today ? 'さっき' : prior.day === yesterday ? '昨日' : label(prior.day) + 'に';
      const log = when + '、' + '「' + prior.body.replace(/^今日は?/, '') + '」';
      const greeting = kind === 'hello' ? salutation(user, polite) : '';
      return say(greeting + log + 'って話してたね。', greeting + log + 'と話していましたね。');
    }
    if (!e) return;
    const listening = this.listening(project);
    const style = listening ? 'listen' : this.relationship(project).style;
    if (unfinished.includes(e.stage) && e.stage !== 'next' && style === 'listen') {
      if (listening && e.stage === 'stuck' && prior?.stage !== 'stuck')
        return say('そっか。そこが引っかかってたんだね。', 'そうですか。そこが引っかかっていたんですね。');
      if (prior?.stage === 'stuck' && e.stage === 'stuck' && this.now() - prior.at <= 7 * dayMs)
        return say(
          'うん、そこがずっと引っかかってるんだね。',
          'ええ、そこがずっと引っかかっているんですね。',
        );
      return say(
        'うん、聞いてるよ。続きも、話したいところからでいいよ。',
        '聞いていますよ。話したいところからで大丈夫です。',
      );
    }
    if (e.stage === 'stuck' && prior?.stage === 'stuck' && this.now() - prior.at <= 7 * dayMs) {
      if (style === 'plan' && prior.day !== this.day())
        return say(
          'まだ続いてるんだね。最後に動いた時との差分から見てみようか。',
          'まだ続いているんですね。最後に動いた時との差分から見てみましょうか。',
        );
      if (prior.day !== this.day())
        return say(
          '前にも話してたところだね。手がかりが欲しいね。',
          '前にも話していたところですね。手がかりが欲しいですね。',
        );
      return say('うーん、なかなか手ごわいね。', 'なかなか手ごわいですね。');
    }
    if (
      e.stage === 'stuck' &&
      prior?.stage === 'done' &&
      /たところ|したことで|することで|たら/.test(prior.body)
    ) {
      const detail = label(prior.day) + 'の記録に「' + prior.body + '」';
      return say(
        detail + 'ってあるよ。今回も同じ原因かは、まだ分からないね。',
        detail + 'とあります。今回も同じ原因かは、まだ分かりません。',
      );
    }
    if (e.stage === 'stuck' && prior?.stage === 'done')
      return say(
        label(prior.day) + 'には「' + prior.body + '」って話してたね。今回はどこで止まったのか、聞かせて。',
        label(prior.day) +
          'には「' +
          prior.body +
          '」と話していましたね。今回はどこで止まったか、聞かせてください。',
      );
    if (e.stage === 'done') {
      const [previous, earlier] = this.diary(project, '', 2);
      if (
        !prior &&
        previous?.stage === 'done' &&
        previous.topic &&
        e.topic &&
        previous.topic !== e.topic &&
        this.now() - previous.at < 30 * 60000
      ) {
        if (earlier?.stage === 'done' && this.now() - earlier.at < 30 * 60000 && p.style !== 'brief')
          return say(
            '「' + e.body + '」も今日の成果に加わったね。',
            '「' + e.body + '」も今日の成果に加わりましたね。',
          );
        return say('こっちもできたんだ！　今日は進むね。', 'こちらもできたんですね！　今日は進みますね。');
      }
      if (
        prior?.stage === 'found' &&
        prior.body.includes('原因') &&
        /直った|直りました/.test(e.body) &&
        p.style !== 'brief' &&
        this.row('SELECT 1 FROM greetings WHERE project=? AND day=?', project, this.day()) &&
        prior.day < this.day()
      ) {
        const date = label(prior.day).split('年')[1];
        return say(
          date + 'に原因をつかんで、ついに直ったんだね！　お疲れさま。',
          date + 'に原因をつかんで、ついに直りましたね！　お疲れさまでした。',
        );
      }
      const path =
        p.style !== 'brief' && prior && unfinished.includes(prior.stage)
          ? label(prior.day) + 'には「' + prior.body + '」って話してたね。'
          : '';
      if (path && prior.stage === 'found')
        return say(
          path + 'あの手がかりから、ここまで来たんだね。お疲れさま！',
          path.replace('って話してたね。', 'と話していましたね。') +
            'あの手がかりから、ここまで来ましたね。お疲れさまでした！',
        );
      return say(
        path + 'やったね！　ここまでお疲れさま。',
        path.replace('って話してたね。', 'と話していましたね。') + 'やりましたね。お疲れさまでした！',
      );
    }
    if (e.stage === 'moment')
      return say('その時のこと、また一緒に振り返ろうね。', 'その時のこと、また一緒に振り返りましょう。');
    if (e.stage === 'next') return say('次はそこから始めようね。', '次はそこから始めましょう。');
    if (style === 'plan')
      return e.stage === 'found'
        ? say(
            '次はその条件だけを変えて、結果を比べてみよう。',
            '次はその条件だけを変えて、結果を比べてみましょう。',
          )
        : say(
            'まずは直前に変えたところを一つだけ切り分けてみよう。',
            'まずは直前に変えたところを一つだけ切り分けてみましょう。',
          );
    if (e.stage === 'found')
      return say(
        '手がかりをつかんだね。そこまで絞れたのは大きいよ。',
        '手がかりをつかみましたね。そこまで絞れたのは大きいです。',
      );
    if (e.stage === 'tried')
      return say('一つ試せたね。結果も聞かせてね。', '一つ試せましたね。結果も聞かせてくださいね。');
    if (style === 'cheer')
      return say(
        'うまくいかないことも言葉にできたね。ここまでお疲れさま。',
        'うまくいかないことを言葉にできましたね。ここまでお疲れさまでした。',
      );
    return say(
      'そこが引っかかってるんだね。一緒に整理する？　それとも今は聞いていようか。',
      'そこが引っかかっているんですね。一緒に整理しますか、それとも今はお話を聞きましょうか。',
    );
  }
  canGreet(project: string, p: Profile) {
    return (
      p.proactive &&
      !quiet(localTime(this.now(), p.zone).hour, p) &&
      this.row('SELECT focus FROM settings').focus <= this.now() &&
      !this.row('SELECT 1 FROM paused WHERE project=?', project)
    );
  }
}
