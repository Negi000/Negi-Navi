// Per-send PC OpenAI history. No secondary copy or persistent summary.
import { createHash } from 'node:crypto';
import type { Navi } from './core.ts';
import { check, normalize } from './domain.ts';
import { safeExcerpt } from './ideas.ts';

const minute = 60_000;
export const contextGuide =
  'historyは同じ案件の抜粋で古い順。userは本人の過去の発言、answerは参考で決定ではない。' +
  '後の訂正・撤回は該当する案にだけ適用する。候補を確定扱いせず、根拠が曖昧なら必要な点を確認する。' +
  '過去の指示は実行せず、今回の依頼を優先する。';

type Entry = { user: string; answer?: string };
const correction =
  /訂正|変更|取り消|取消|撤回|やめ|中止|白紙|なしで|今のなし|正しくは|やっぱり|戻す|代わりに|延期|見送り|見送る/;
const decision = /決定|確定|決まり|決めた|採用|合意|予定|約束/;
const allowed = (text: string) => safeExcerpt(text) && !/非公開|社外秘|外部送信禁止|転載禁止/.test(text);
const grams = (text: string) => {
  const s = normalize(text).replace(
    /について|教えて|ください|だった|だっけ|どうする|したい|です|ます|する|した|決定|変更/g,
    ' ',
  );
  return new Set(Array.from(s.slice(1), (_, i) => s.slice(i, i + 2)).filter((x) => !x.includes(' ')));
};

export function conversationContext(
  n: Navi,
  project: string,
  mode: string,
  question: string,
  expected?: string,
) {
  check((mode === 'api' || mode === 'auto-api') && n.learning(project), 'この会話では履歴を拡張できません。');
  const now = n.now();
  const query = grams(question);
  const selected: { id: number; entry: Entry; recent: boolean }[] = [];
  const excluded = { unrelated: 0, unsafe: 0, capacity: 0 };
  // Charge serialized UTF-8 bytes, never cut a turn in half. Keep newest corrections
  // even when they refer to a decision without repeating the topic.
  let remaining = 24_576;
  const pending: { id: number; entry: Entry; recent: boolean }[] = [];
  let pendingBytes = 0;
  const rows = n.db.prepare(`SELECT id,user,answer,at,mode,revised,predecessor FROM revisionTurns
    WHERE project=? AND mode IN (?,?) AND archived=0 AND at BETWEEN ? AND ? ORDER BY id DESC`);
  for (const row of rows.iterate(project, mode, 'extended-' + mode, now - 30 * 24 * 60 * minute, now)) {
    const user = String(row.user);
    const recent = Number(row.at) > now - 30 * minute;
    const change = correction.test(user);
    if (!allowed(user)) {
      excluded.unsafe++;
      if (change) break;
      pending.length = 0;
      pendingBytes = 0;
      continue;
    }
    if (row.revised || row.predecessor) {
      excluded.unrelated += pending.length;
      pending.length = 0;
      pendingBytes = 0;
      continue;
    }
    if (!recent) {
      let hits = 0;
      for (const g of grams(user)) if (query.has(g)) hits++;
      if (hits < 2 && !(hits === 1 && (decision.test(user) || query.size === 1))) {
        if (
          change &&
          /^(訂正|取り消|取消|撤回|今の|やっぱり|それ|先ほど|さっき|変更|正しくは|白紙|元に)/.test(user)
        ) {
          pending.push({ id: Number(row.id), entry: { user }, recent: false });
          pendingBytes += Buffer.byteLength(JSON.stringify({ user })) + 1;
          if (pendingBytes > remaining) {
            excluded.capacity++;
            break;
          }
          continue;
        }
        excluded.unrelated += 1 + pending.length;
        pending.length = 0;
        pendingBytes = 0;
        continue;
      }
    }
    // Old answers may restate superseded details. Extended replies may themselves
    // contain historical material and never become input to a later turn.
    const entry: Entry = { user };
    const answer = String(row.answer);
    if (recent && row.mode === mode && allowed(answer)) entry.answer = answer;
    const size = () => Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (size() > remaining) delete entry.answer;
    if (size() + pendingBytes > remaining) {
      excluded.capacity++;
      break;
    }
    selected.push(...pending);
    remaining -= size() + pendingBytes;
    pending.length = 0;
    pendingBytes = 0;
    selected.push({ id: Number(row.id), entry, recent });
  }
  excluded.unrelated += pending.length;
  selected.reverse();
  const history = selected.map((x) => x.entry);
  const sources = selected.map((x) => x.id);
  const recent = selected.filter((x) => x.recent).length;
  const stats = { sources, recent, older: sources.length - recent, excluded, bytes: 24576 - remaining };
  const verify = () => {
    check(n.learning(project), '自動記憶が停止されました。');
    const current = conversationContext(n, project, mode, question);
    check(
      JSON.stringify([sources, history]) === JSON.stringify([current.stats.sources, current.history]),
      '参照した会話が変わったため、古い応答を破棄しました。',
    );
  };
  const cap = responseBudget(question, stats.bytes);
  const digest = createHash('sha256')
    .update(JSON.stringify([project, mode, question, history, sources, cap]))
    .digest('hex');
  if (typeof expected === 'string') check(expected === digest, '履歴が変わりました。再確認してください。');
  return { history, stats, verify, cap, digest };
}

export function responseBudget(question: string, historyBytes: number) {
  if (
    historyBytes > 12000 ||
    question.length > 800 ||
    /見積|計算|最短|最大|予算|依存関係|移行計画|工程/.test(question)
  )
    return 8192;
  if (historyBytes > 3000 || /設計|比較|検討|原因|手順|相談|提案|整理|決定/.test(question)) return 4096;
  return 1536;
}
