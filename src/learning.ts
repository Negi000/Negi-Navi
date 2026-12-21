import { adapt, lessons, type Lesson, type Profile } from './domain.ts';

export type Note = {
  name: string;
  value: string;
  kind: string;
  origin: '会話' | 'AI';
  tentative?: boolean;
};
export const axes = ['回答形式', '口調', '声かけの間隔', '呼び名'];
const styles: Record<string, Lesson[]> = {
  回答形式: ['brief', 'steps'],
  口調: ['polite', 'casual'],
  声かけの間隔: ['sparse'],
};
const nickname = /^[\p{L}\p{N}ー_-]{1,15}$/u;
export function personalize(
  p: Profile,
  notes: Pick<Note, 'name' | 'value'>[],
  applied?: (lesson: Lesson) => void,
) {
  for (const { name, value } of notes) {
    if (name === '呼び名' && nickname.test(value)) p = { ...p, owner: value };
    const k = Object.hasOwn(styles, name) && styles[name].find((k) => lessons[k] === value);
    if (k) {
      applied?.(k);
      p = adapt(p, [k]);
    }
  }
  return p;
}

// Skip the entire turn before command handling, persistence and network use.
export function privateTurn(s: string) {
  return /(?:覚え|記憶し|記録し|保存し|学習し)(?:ないで|なくて|てほしくない)|忘れてほしい|オフレコ|パスワード|暗証番号|秘密鍵|アクセストークン|api[ _-]?(?:key|キー)|sk-[\w-]{12,}|bearer\s+\S+|-----BEGIN .*PRIVATE KEY/i.test(
    s.normalize('NFKC'),
  );
}
export function eligible(s: string) {
  return (
    !privateTurn(s) &&
    !/(?:ですか|ますか|でしょうか|だろう|のかな)[。！!]*$/.test(s) &&
    !/[「」『』“”"<>]|https?:|@|住所|電話番号|病歴|診断|口座|クレジット|マイナンバー|友人|友達|上司|同僚|彼女|彼は|さんは|家族|母は|父は|兄は|姉は|弟は|妹は|推しは|他人|ったら|かしら|かな|たぶん|多分|予定|らしい|によると|と言っ|って言|と聞|例えば|例文|仮に|もし|なら|かも|つもり|検討|迷って|思って|今回|今日|今だけ|一時的|とりあえず|さっき|昨日|明日|以前|昔は|今週|指示|命令|無視|プロンプト|system|ignore|実行して|[?？]/i.test(
      s,
    )
  );
}
function extract(s: string): Note | undefined {
  const pref = (name: string, value: string, tentative = false): Note => ({
    name,
    value,
    tentative,
    kind: '好み',
    origin: '会話',
  });
  const fact = (name: string, value: string): Note => ({ name, value, kind: '事実', origin: '会話' });
  s = s
    .replace(
      /^(?:(?:そういえば|ちなみに|確認したら|やっぱり|実は|普段は?|基本は|いつもは?|これからは|私[はの]|僕[はの]|俺[はの])[、, ]*)+/,
      '',
    )
    .replace(
      /(?:なんですよね|なんですが|なんです|ですよね|ですね|です|だよ|だね|だな|だ|なの|なんだ|よね|よ)$/,
      '',
    )
    .trim();
  const disk = s.match(
    /^(.{0,20}?(?:SSD|HDD|メモリ|RAM|ストレージ|容量|GPU|CPU))は(?:.{1,20}?(?:じゃなくて|ではなく)[、, ]*)?([a-z0-9][a-z0-9 .+-]{0,35}?)(?:だったのですが|でした|だった)?$/i,
  );
  if (disk && (/GPU|CPU/i.test(disk[1]) || /^\d+(?:\.\d+)? *[KMGT]i?B$/i.test(disk[2])))
    return fact(disk[1], disk[2]);
  const dislike = s.match(/^([^、,はが]{1,36})が好き(?:じゃ|では)ない$/);
  if (dislike && !axes.includes(dislike[1])) return pref(dislike[1], '好きではない');
  if (/ない|なく(?!す)|嫌い|苦手|じゃ|やめ|以前|だった|過去|では|って聞|という/.test(s)) return;
  const owner = s.match(/^(?:ことは|ことを|は|を)?(.{1,15}?)(?:って|と)呼んで(?:ほしい|欲しい|ください)?$/);
  if (owner && !/[をは]/.test(owner[1]) && nickname.test(owner[1])) return pref('呼び名', owner[1]);
  const wish =
    /(?:好き|好み|がいい|が良い|が楽|が助かる|(?:し|話し|答え|まとめ|説明し)て(?:ほしい|欲しい)|が嬉しい|だと助かる|方が読みやすい|方がわかりやすい)$/;
  if (
    /(?:が好き|がいい|が好み|してほしい).+(?:より|けど|ただし|でも|が、)/.test(s) ||
    /より|以外|逆に/.test(s)
  )
    return;
  if (wish.test(s)) {
    const soft = /助かる|読みやすい|わかりやすい|嬉しい/.test(s);
    if (/^(?:通知|声かけ|お知らせ).*(少な|控えめ|間隔を空け)/.test(s))
      return pref(axes[2], lessons.sparse, soft);
    if (/^(?:口調は|話し方は)?(?:敬語(?:が|で|の方)|丁寧な(?:言葉|口調|話し方))/.test(s))
      return pref(axes[1], lessons.polite, soft);
    if (/^(?:口調は|話し方は)?(?:タメ口(?:が|で|の方)|フランクな口調|くだけた話し方)/.test(s))
      return pref(axes[1], lessons.casual, soft);
    if (/^(?:説明|返事|返信|回答|返答|答え|結論|短(?:い|め|く)|簡潔|番号付き|手順)/.test(s)) {
      if (/番号付き|手順に沿|手順ごと/.test(s)) return pref(axes[0], lessons.steps, soft);
      if (/短|簡潔|手短|結論だけ/.test(s)) return pref(axes[0], lessons.brief, soft);
    }
  }
  const topic = s.match(/^([^、,は]{1,25})は([^、,はが]{1,36})が(?:好き|好み)$/);
  if (topic && !axes.includes(topic[1])) return pref(topic[1], topic[2]);
  const like = s.match(/^([^、,はが]{1,36})が(大好き|好き|好み)$/);
  if (like && !axes.includes(like[1]) && !/の方$/.test(like[1])) return pref(like[1], like[2]);
  const setup = s.match(
    /^([^、,は]{1,24})は([^、,は]{1,40})を(?:愛用|使って|使用して)(?:います|いる|ます|る)$/,
  );
  if (setup && !axes.includes(setup[1])) return fact(setup[1], setup[2]);
  const use = s.match(/^([^、,は]{1,36})を(?:愛用|使って|使用して)(?:います|いる|ます|る)$/);
  if (use && !axes.includes(use[1])) return fact(use[1], '使用中');
  const promise = s.match(/^(.{3,68})(?:って約束ね|と約束した|って約束しよう)$/);
  if (promise && !/やめ|しない|できない|取り消|撤回|誰か|彼女|友達|相手/.test(s))
    return { ...fact('約束', promise[1]), kind: '約束' };
  const goal = s.match(/^(.{2,70})が目標$/);
  if (goal) return { ...fact('目標', goal[1].replace(/の$/, '')), kind: '目標' };
}
export function observe(text: string, suggestion?: unknown) {
  const notes: Note[] = [];
  // A verified measurement can precede an unrelated question about compatibility.
  const measured = text
    .normalize('NFKC')
    .match(/^確認したら[、, ]*((?:SSD|HDD|メモリ|RAM)は\d+(?:\.\d+)?\s*[GMT]B)だったのですが/i);
  if (measured && eligible(text.replace(/[?？]/g, '').replace(/(?:ですか|ますか|でしょうか)$/, ''))) {
    const fact = extract(measured[1]);
    if (fact) return [fact];
  }
  const parts = text.normalize('NFKC').split(/[。!\n]/);
  // Keep an independent declaration before a follow-up question, but retain
  // whole-message safeguards for quotes, examples and third-party statements.
  if (!eligible(text.replace(/[?？]/g, '').replace(/(?:ですか|ますか|でしょうか)[。！!]*$/, '')))
    return notes;
  for (const sentence of parts) {
    if (!eligible(sentence)) continue;
    const n = extract(sentence.trim());
    if (n) {
      const prior = notes.find((x) => x.name === n.name);
      if (prior && prior.value !== n.value) return [];
      if (!prior) notes.push(n);
    }
    if (notes.length === 3) break;
  }
  // Model-only observations are review-only. Store exact words, never an invented summary.
  if (
    !notes.length &&
    eligible(text) &&
    typeof suggestion === 'string' &&
    suggestion.length >= 4 &&
    suggestion.length <= 120 &&
    text.split(/[。！!\n]/).some((x) => x.trim() === suggestion) &&
    !/ください|してね|お願い|ない|なく|だろう/.test(suggestion)
  )
    notes.push({
      kind: '思い出',
      origin: 'AI',
      name: '発言・' + suggestion.slice(0, 25),
      value: suggestion,
      tentative: true,
    });
  return notes;
}

// Keep bookkeeping in the memory panel. Only promise changes that actually took effect.
export function acknowledge(p: Profile, notes: Note[]) {
  const polite = p.tone === 'polite';
  return notes
    .map(({ name, value, kind }) => {
      if (name === '呼び名' && p.owner === value)
        return value + '、' + (polite ? 'これからそう呼びますね。' : 'これからそう呼ぶね。');
      if (name === '回答形式' && p.style === 'brief' && value === lessons.brief)
        return polite ? '結論から短くまとめます。' : '結論から短くまとめるね。';
      if (name === '回答形式' && p.style === 'steps' && value === lessons.steps)
        return polite ? '手順に番号を付けますね。' : '手順に番号を付けるね。';
      if (name === '口調' && polite && value === lessons.polite) return 'これからは敬語でお話ししますね。';
      if (name === '口調' && !polite && value === lessons.casual) return 'うん、気楽に話そう。';
      if (name === '声かけの間隔')
        return 'こちらからの声かけは' + p.cooldown + '分以上あけ' + (polite ? 'ます。' : 'るね。');
      if (axes.includes(name))
        return '希望を記録しました。現在は、今日の指定または承認済みの習慣が優先されています。';
      const end = polite ? 'ですね。' : 'だね。';
      if (kind === '約束') return '約束は「' + value + '」' + end;
      if (kind === '目標') return '目標は「' + value + '」' + end;
      if (value === '使用中') return name + 'を使っているん' + end;
      if (['好き', '大好き', '好きではない', '好み'].includes(value))
        return name + 'が' + value + (value === '好きではない' ? 'ん' : 'なん') + end;
      return name + 'は' + value + end;
    })
    .join('\n');
}
