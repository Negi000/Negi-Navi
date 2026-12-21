const reasons = {
  decision: '決定',
  hold: '保留',
  stop: '停止',
  owner_required: '本人の判断待ち',
  no_response: '応答なし',
  timeout: '時間切れ',
  turn_limit: '発言枠終了',
  budget_limit: '予算到達',
  all_declined: '全員辞退',
  duplicate: '意見の重複',
  overrun: '見積超過',
  unknown_cost: '費用未確認',
  unknown_estimate: '見積不能',
};
const answers = { joined: '参加', declined: '辞退', invited: '未回答' };
const kinds = {
  opinion: '意見',
  objection: '異論',
  silent: '見送り',
  reserved: '予約中',
  duplicate: '重複',
  unknown: '費用不明',
  overrun: '見積超過',
};
function node(tag, text, style) {
  const n = document.createElement(tag);
  n.textContent = text;
  if (style) n.className = style;
  return n;
}
export function openMeetings({ remote, agent, epoch }, call) {
  const dialog = node('dialog', '', 'sharing');
  dialog.setAttribute('aria-label', '会議と議事録');
  const header = node('div', '', 'row');
  const body = node('div', '読み込み中');
  const notice = node('p', '');
  notice.setAttribute('role', 'alert');
  let busy = false;
  const pending = new Map();
  const request = async (action, fields = {}) =>
    (await call('t2Meeting', { action, epoch, ...fields })).value;
  async function run(fn) {
    if (busy) return;
    busy = true;
    notice.textContent = '';
    try {
      await fn();
    } catch (e) {
      notice.textContent = e.message;
      dialog.scrollTop = 0;
    } finally {
      busy = false;
    }
  }
  function button(label, fn, primary = false) {
    const b = node('button', label, primary ? 'primary' : '');
    b.type = 'button';
    b.onclick = () => run(fn);
    return b;
  }
  async function list(before) {
    const rows = await request('list', { before });
    body.replaceChildren(node('h2', '会議と議事録'));
    if (!rows.length) body.append(node('p', '招待された会議はありません。'));
    for (const r of rows) {
      const item = node('article', '', 'excerpt');
      item.append(
        node('small', r.reason ? reasons[r.reason] : '開催中 ／ ' + answers[r.answer]),
        node('p', r.goal),
        button('議題と議事録を見る', () => minutes(r.agendaId)),
      );
      body.append(item);
    }
    if (rows.length === 20) body.append(button('以前の会議', () => list(rows.at(-1).cursor)));
    dialog.scrollTop = 0;
  }
  async function minutes(agendaId) {
    const m = await request('minutes', { agendaId });
    const action = async (op, prompt) => {
      if (!confirm(remote + ' ／ ' + agent + '\n' + m.goal + '\n' + prompt)) return;
      const key = agendaId + '/' + op;
      if (!pending.has(key)) pending.set(key, crypto.randomUUID());
      await request(op, {
        agendaId,
        confirm: true,
        requestId: pending.get(key),
        text: op === 'speak' ? m.suggestion : undefined,
      });
      pending.delete(key);
      await minutes(agendaId);
    };
    body.replaceChildren(
      node('h2', m.goal),
      node('small', '第' + m.revision + '版 ／ ' + (m.reason ? reasons[m.reason] : '開催中')),
      node('p', '対象外　' + m.later),
      node('p', '受入条件　' + m.success),
      node('p', '期限　' + new Date(m.deadline).toLocaleString('ja-JP')),
      node(
        'p',
        `発言枠 ${m.entries.length} / ${m.turns}　精算 ${m.spent} ＋ 予約 ${m.reserved} / ${m.micros} µUSD`,
      ),
      node('p', m.guests.map((g) => g.agent + '（' + answers[g.answer] + '）').join('　')),
      button('更新', () => minutes(agendaId)),
    );
    if (m.note) body.append(node('h3', reasons[m.reason]), node('p', m.note, 'excerpt'));
    if (!m.reason && m.answer === 'invited') {
      const reply = m.interested ? '参加' : '辞退';
      body.append(
        node(
          'p',
          m.interested
            ? '提出した議題、または意見を出せる話題なので参加したいです。'
            : 'この話題は今回は見送ります。',
        ),
        button(
          'ナビの判断で回答（' + reply + '）',
          () => action('decide', reply + 'と回答します。発言は別途確認します。'),
          true,
        ),
        button('辞退', () => action('decline', 'この会議を辞退しますか？')),
      );
    }
    body.append(node('h3', '発言記録'));
    for (const [index, e] of m.entries.entries()) {
      body.append(node('small', `${index + 1}　${e.agent} ／ ${kinds[e.kind]}`));
      if (e.text) body.append(node('p', e.text, 'excerpt'));
    }
    if (
      !m.reason &&
      m.answer === 'joined' &&
      m.suggestion &&
      !m.entries.some((e) => e.text === m.suggestion)
    ) {
      body.append(
        node('h3', 'ナビの意見案'),
        node('p', m.suggestion, 'excerpt'),
        button(
          '意見を確認して送信',
          () => action('speak', m.suggestion + '\nこの意見を無料で送信しますか？'),
          true,
        ),
      );
    }
    dialog.scrollTop = 0;
  }
  const close = node('button', '閉じる');
  close.onclick = () => dialog.close();
  header.append(
    node('strong', remote + ' ／ ' + agent),
    button('一覧', () => list()),
    close,
  );
  dialog.append(header, notice, body);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  run(() => list());
}
