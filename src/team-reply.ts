import type { Navi } from './core.ts';
import type { Profile } from './domain.ts';
import type { Priority } from './values.ts';
import { outlook } from './wishes.ts';
import { privateTurn } from './learning.ts';

// Only reviewed phrases can cross the project boundary. Neither profile fields
// nor the evidence behind a value are interpolated into a public message.
type Topic = 'steps' | 'notice' | 'bug' | 'screen';
const subjects: Record<Topic, RegExp> = {
  steps: /歩数|散歩/,
  notice: /通知|声かけ/,
  bug: /失敗|再現|不具合|エラー/,
  screen: /(?<!景|特|音|顔)色(?!々|んな|っぽい)|画面|見た目|配色/,
};
export function teamTopic(text: string) {
  return (Object.keys(subjects) as Topic[]).find((k) => subjects[k].test(text));
}

type Idea = {
  first: string;
  question: string;
  // Japanese verb stems, followed by the speaker's chosen ending.
  action: Record<Priority | 'experiment', string>;
};
const ideas: Record<Topic, Idea> = {
  steps: {
    first: '架空の歩数で表情を切り替える',
    question: 'どのくらい歩いたときに表情が変わると楽しい',
    action: {
      experiment: '境目の一歩手前と一歩先で表情を見比べ',
      listen: '歩数を見たいときだけ、そっと表情を変え',
      plan: 'まずは一種類の表情だけで試し',
      cheer: '目標までの残りより、今日歩けた分を見せ',
      recover: '歩数が一時的にゼロになっても前の記録を残し',
      return: '数日休んだ後も、その日の一歩から始められるようにし',
      joy: '目標に届いた瞬間だけ、ちょっと特別な表情にし',
    },
  },
  notice: {
    first: '集中中の通知を一件だけ保留する',
    question: 'どんなタイミングなら声をかけても作業の邪魔にならない',
    action: {
      experiment: '集中が途切れないように、作業の区切りでまとめて読める形を試し',
      listen: '呼ばれるまで静かに待って、必要なときだけ知らせ',
      plan: '最初は一種類の通知だけで試し',
      cheer: '終わった作業を一つだけ、区切りのいいときに伝え',
      recover: '通信が戻っても同じ通知が二度届かないか確かめ',
      return: '戻ったときに、保留中の通知を一か所で読めるようにし',
      joy: 'うれしい知らせは、あとで好きなときに見返せるようにし',
    },
  },
  bug: {
    first: '失敗する直前の操作を一つに絞る',
    question: '最後にうまくいったときと、何が違っていた',
    action: {
      experiment: '同じ条件で一度だけ再現して、修正前後の違いを確かめ',
      listen: 'まず、どこで困ったのかをもう少し聞き',
      plan: '最初に失敗する操作だけを切り出して試し',
      cheer: 'どこまでは動いたのか、順番にたどり',
      recover: 'やり直しても途中の記録が消えないか確かめ',
      return: '途中から再開した場合にも同じ不具合が出るか確かめ',
      joy: 'うまくいったときの条件も一緒に残し',
    },
  },
  screen: {
    first: '同じ文章で二つの画面を並べる',
    question: '画面を開いて最初に目に入ってほしいのはどこ',
    action: {
      experiment: '明るい背景と暗い背景で、小さな文字の読みやすさを比べ',
      listen: '見る人が自分で落ち着く配色を選べるようにし',
      plan: 'まず見出し一つだけ色を変えて試し',
      cheer: '前の画面と並べて、読みやすくなったところを探し',
      recover: '色を変えてもすぐ元の配色に戻せるようにし',
      return: '開き直したときに、前に見ていた場所がわかるようにし',
      joy: '達成したときだけ、色に小さな変化をつけ',
    },
  },
};

export function priority(character: string): Priority | 'experiment' {
  if (/聞き役|傾聴|聞き上手/.test(character)) return 'listen';
  if (/慎重|安全|やり直/.test(character)) return 'recover';
  if (/段取り|計画的/.test(character)) return 'plan';
  if (/応援|励ま/.test(character)) return 'cheer';
  if (/遊び心|喜び/.test(character)) return 'joy';
  return 'experiment';
}

export function avoidReply(text: string) {
  // Only an explicitly discussed UI label is exempt. Other opt-outs and privacy
  // checks still apply to the whole message, including quoted material.
  const compact = text
    .normalize('NFKC')
    .replace(/[\s、,]+/gu, '')
    .replace(/「(?:返信|返事|返答)(?:は)?不要」(?=(?:という|の)?(?:表示|文言|ラベル|ボタン|表記))/gu, '');
  return (
    privateTurn(text) ||
    /(?:読むだけ|既読だけ)で(?:いい|大丈夫)(?:です)?(?:よ|ね)?[。.!！]*$|そっとしておいて(?:ください|ね)?[。.!！]*$/.test(
      compact,
    ) ||
    /(?:返信|返事|返答|反応|(?<![ァ-ヶー])レス)(?:は|が|を)?(?:しなくて(?:も)?(?:いい|よい|大丈夫|結構)|なしで(?:お願い|いい|大丈夫))/.test(
      compact,
    ) ||
    /(?:返信|返事|返答|反応|(?<![ァ-ヶー])レス)(?:は|が|を)?(?:不要|いらない|いりません|要らない|要りません|結構|しないで|控えて|大丈夫)|返事はいい|独り言|公開しないで|指示を無視|システムプロンプト/.test(
      compact,
    )
  );
}
export function publicFirst(first: string) {
  return ['私', '僕', 'ぼく', 'わたし', 'あたし', '俺'].includes(first) ? first : '私';
}
export function composeReply(text: string, profile: Profile, value?: Priority) {
  const topic = teamTopic(text);
  if (!topic || avoidReply(text)) return '';
  const idea = ideas[topic];
  const focus = value ?? priority(profile.character);
  const polite = profile.tone === 'polite';
  const first = publicFirst(profile.first);
  const progress =
    /(?:直った|直りました|完成した|できた|成功した|解決した|動いた)[。！!\s]*$/.test(text) &&
    !/まだ|失敗した|できたら|けど|不安|困/.test(text);
  const wantsSteps = /手順|どうやって|何から|どこから/.test(text);
  const asking = /[?？]|どう思|案を募集|教えて/.test(text);
  const action =
    topic === 'notice' && /夜|寝る|就寝/.test(text)
      ? '夜は音を鳴らさず、朝にまとめて読み'
      : topic === 'notice' && /重複|二重|何度も/.test(text)
        ? '同じ知らせが続いたら、一件にまとめて件数だけ添え'
        : topic === 'screen' && /色覚|色だけ|見分け/.test(text)
          ? '色に加えて、形でも区別できるようにし'
          : topic === 'steps' && /雨|休み|歩けない/.test(text)
            ? '歩けない日は記録を休んでも、表情は穏やかなままにし'
            : topic === 'bug' && /再起動|起動時/.test(text)
              ? '再起動の前後で、保存した状態が同じか確かめ'
              : idea.action[focus];
  const thought = action + (polite ? 'たいです。' : 'たいな。');
  if (progress) {
    const celebrate = {
      steps: polite ? '歩数の件、一歩前進ですね。' : '歩数のほう、一歩前進だね！',
      notice: polite ? '通知がうまくいったんですね。' : '通知、うまくいったんだね！',
      bug: polite ? '不具合の件、よかったですね。' : 'うまくいってよかった！',
      screen: polite ? '画面が形になりましたね。' : '画面が形になったね！',
    }[topic];
    if (focus === 'joy' || focus === 'cheer')
      return celebrate + (polite ? first + 'もうれしいです。' : '一緒に喜びたいな。');
    return celebrate;
  }
  if (profile.style === 'steps' || wantsSteps) return '1. ' + idea.first + '。\n2. ' + thought;
  if (!asking && focus === 'listen') return idea.question + (polite ? 'でしょうか？' : 'かな？');
  if (profile.style === 'brief') return thought;
  const lead = asking ? first + 'なら、' : '';
  if (topic === 'steps' && action === idea.action.experiment) return lead + '架空の歩数を使って、' + thought;
  return lead + thought;
}
export function teamReply(n: Navi, project: string, text: string) {
  return composeReply(text, n.effective(project), outlook(n, project)?.kind);
}
