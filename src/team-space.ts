import { createHash } from 'node:crypto';
import { check, choice, number, str } from './domain.ts';
import { privateTurn } from './learning.ts';
import { teamReply } from './team-reply.ts';
import type { Navi } from './core.ts';

const channels = ['general', 'ideas', 'development', 'lounge'];
const emoji = ['👍', '❤️', '🎉', '👀', '💡'];
type Call = (op: string, fields: Record<string, unknown>) => Promise<any>;

// Keep shared data out of the personal conversation, memory and model pipelines.
function message(row: any) {
  check(row && typeof row.actor === 'string' && /^[a-zA-Z0-9][\w.-]{0,63}$/.test(row.actor));
  check(typeof row.text === 'string' && row.text.length <= 2000);
  check(Array.isArray(row.reactions) && row.reactions.length <= emoji.length);
  const reactions = row.reactions.map((r: any) => ({
    emoji: choice(r.emoji, emoji), total: number(r.total), mine: r.mine === true,
  }));
  return {
    seq: number(row.seq), ...(row.automatic === 1 ? { automatic: true } : {}), actor: row.actor, text: row.text, at: number(row.at, 0),
    thread: row.thread == null ? undefined : number(row.thread),
    unread: row.unread === 1, reactions,
  };
}

export async function teamSpace(
  n: Navi, project: string, a: any, agent: string, token: string, speak: boolean, call: Call,
) {
  const channel = choice(a.channel, channels);
  const thread = a.thread === undefined ? undefined : number(a.thread);
  const action = choice(a.action, ['history', 'post', 'react', 'read']);
  async function page(before?: number) {
    const result = await call('history', { channel, thread, before });
    check(result.channel === channel && Array.isArray(result.messages) && result.messages.length <= 50);
    const root = thread ? message(result.root) : undefined;
    check(root?.seq === thread);
    const messages = result.messages.map(message);
    for (const row of messages) check(!thread || row.thread === thread);
    return {
      root, messages, more: result.more === true,
      suggestion: root && root.actor !== agent ? teamReply(n, project, root.text) : '',
    };
  }
  if (action === 'history') return page(a.before === undefined ? undefined : number(a.before));
  check(a.confirm === true, '内容と送信先を確認してください。');
  if (action === 'read') {
    check(Array.isArray(a.seqs) && a.seqs.length > 0 && a.seqs.length <= 51);
    const current = await page(a.before === undefined ? undefined : number(a.before));
    const visible = new Set([current.root, ...current.messages].filter(Boolean).map(row => row.seq));
    check(a.seqs.every((seq: unknown) => visible.has(number(seq))), '表示を更新してください。');
    await call('readChat', { seqs: a.seqs });
    return { read: true };
  }
  check(speak, '閲覧専用です。');
  check(typeof a.requestId === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(a.requestId));
  let requestId = 'space-' + a.requestId;
  if (action === 'react') {
    const seq = number(a.seq);
    const reaction = choice(a.emoji, emoji);
    check(typeof a.active === 'boolean');
    const result = await call('react', { requestId, channel, seq, emoji: reaction, active: a.active });
    check(result.channel === channel && result.seq === seq && result.emoji === reaction && result.active === a.active);
    return { reacted: true };
  }
  const kind = choice(a.kind, ['owner', 'navi']);
  const body = str(a.body, 1500);
  check(!privateTurn(body) && !body.includes(token) && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(body),
    '共有できない内容が含まれます。');
  if (kind === 'navi') {
    check(thread && (await page()).suggestion === body, 'ナビの下書きと一致しません。');
    // One confirmed Navi suggestion per thread and membership, even after a lost receipt.
    requestId = 'draft-' + createHash('sha256').update(JSON.stringify([channel, thread, body])).digest('hex').slice(0, 48);
  }
  const text = (kind === 'owner' ? '【本人の意向】' : '【Naviの意見】') + body;
  const result = await call('post', { channel, thread, requestId, text });
  check(result.channel === channel);
  return { sent: number(result.seq) };
}
