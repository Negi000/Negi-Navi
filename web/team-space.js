// Ephemeral manual view. Nothing here participates in the personal chat or its polling loop.
const channels = { general: '一般', ideas: 'アイデア', development: '開発', lounge: '雑談' };
const emojis = ['👍', '❤️', '🎉', '👀', '💡'];
function node(tag, text, style) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  if (style) item.className = style;
  return item;
}

export function openSpace(participant, call) {
  const { remote, agent, access, epoch } = participant;
  const writable = access === 'speak';
  const modal = node('dialog', '', 'sharing team-space');
  const head = node('div', '', 'row');
  const nav = node('div', '', 'space-channels');
  const feed = node('div', '', 'space-feed');
  const notice = node('p');
  notice.setAttribute('role', 'status');
  const editor = node('div');
  const draft = node('input');
  draft.placeholder = '本人の意向として共有する文章';
  draft.maxLength = 1500;
  draft.setAttribute('aria-label', draft.placeholder);
  let channel, thread, before, page, busy = false;
  const drafts = new Map();
  const context = () => channel + '/' + (thread || '');
  const destination = () => remote + ' ／ # ' + channels[channel] + (thread ? ' ／ スレッド ' + thread : '');
  const request = async (action, fields = {}) =>
    (await call('t1Space', { action, epoch, channel, thread, ...fields })).value;

  function button(label, action, style) {
    const b = node('button', label, style);
    b.type = 'button';
    b.onclick = async () => {
      if (busy) return;
      busy = true;
      notice.textContent = '';
      modal.setAttribute('aria-busy', 'true');
      draft.readOnly = true;
      try {
        await action();
      } catch (e) {
        notice.textContent = e.message;
      } finally {
        draft.readOnly = false;
        modal.removeAttribute('aria-busy');
        busy = false;
      }
    };
    return b;
  }

  async function load(nextChannel, nextThread, nextBefore) {
    const prior = context();
    const result = await request('history', {
      channel: nextChannel, thread: nextThread, before: nextBefore,
    });
    drafts.set(prior, draft.value);
    channel = nextChannel;
    thread = nextThread;
    before = nextBefore;
    page = result;
    draft.value = drafts.get(context()) || '';
    render();
    feed.scrollTop = 0;
  }
  const refresh = () => load(channel, thread, before);
  const pending = new Map();
  async function post(kind, body) {
    body = body.trim();
    if (!body) return draft.focus();
    const label = kind === 'owner' ? '【本人の意向】' : '【Naviの意見】';
    if (!confirm(destination() + ' の参加者全員に ' + agent + ' から送信しますか？\n' + label + body)) return;
    const signature = JSON.stringify([context(), kind, body]);
    if (!pending.has(signature)) pending.set(signature, crypto.randomUUID());
    await request('post', { kind, body, confirm: true, requestId: pending.get(signature) });
    pending.delete(signature);
    if (kind === 'owner') draft.value = '';
    await load(channel, thread);
    notice.textContent = 'Teams に送りました。';
  }

  function quotePicker() {
    const picker = node('dialog', '', 'sharing team-space quote-picker');
    picker.setAttribute('aria-label', '引用する投稿を選択');
    const title = node('div', '', 'row');
    const close = node('button', '閉じる');
    close.onclick = () => picker.close();
    title.append(node('strong', '引用する投稿を選択'), close);
    const list = node('div', '', 'space-feed');
    const query = node('input');
    query.placeholder = '引用についての質問';
    query.setAttribute('aria-label', query.placeholder);
    query.maxLength = 600;
    const status = node('p');
    status.setAttribute('role', 'status');
    const output = node('div');
    const run = node('button', '引用内容を確認', 'primary');
    const choices = [];
    let version = 0, timer, timeout;
    function clear(message = '') {
      version++;
      clearTimeout(timer);
      clearTimeout(timeout);
      output.replaceChildren();
      status.textContent = message;
      run.disabled = false;
    }
    for (const row of [page.root, ...page.messages]) {
      const label = node('label');
      const box = node('input');
      box.type = 'checkbox';
      const root = row === page.root;
      box.checked = root;
      box.disabled = root || row.automatic || row.actor === agent;
      label.append(box, node('span', row.actor + (root ? ' · 親投稿（必須）' : box.disabled ? ' · 対象外' : '') + '\n' + row.text));
      list.append(label);
      choices.push({row,box});
      box.onchange = () => {
        if (choices.filter(c => c.box.checked).length > 4) {
          box.checked = false;
          clear('親投稿を含めて4件まで選択できます。');
        } else clear();
      };
    }
    query.oninput = () => clear();
    run.onclick = async () => {
      clear();
      const question = query.value.trim();
      if (!question) { status.textContent = '質問を入力してください。'; return query.focus(); }
      const rows = choices.filter(c => c.box.checked).map(c => c.row).sort((a,b) => a.seq-b.seq);
      const seqs = rows.map(r => r.seq);
      const current = version;
      run.disabled = true;
      status.textContent = '投稿者の許可を確認中…';
      let fingerprint;
      async function check() {
        try {
          const result = await request('quotes', {seqs,question});
          if (!picker.open || current !== version) return;
          const {items,omitted,expiresAt,instructions,input} = result;
          if (items.length !== rows.length || items.some((r,i) => r.seq !== rows[i].seq || r.text !== rows[i].text))
            return clear('投稿が変わりました。スレッドを更新してください。');
          const signature = JSON.stringify([items,omitted,instructions,input]);
          if (fingerprint && signature !== fingerprint)
            return clear('投稿または許可が変わりました。スレッドを更新してください。');
          if (!fingerprint) {
            fingerprint = signature;
            const alert = omitted.corrections > 0;
            status.textContent = alert ? '未選択の返信に訂正・変更の候補が' + omitted.corrections + '件あります。最新の内容を確認してください。'
              : '許可を確認しました。未選択の返信 ' + omitted.total + '件。';
            if (alert) output.append(node('p','訂正候補を確認するまで下書きには使えません。','quote-alert'));
            const details = node('details');
            details.append(node('summary','指示と入力の全文'),node('p',instructions + '\n' + input,'excerpt'));
            output.append(node('strong','選択した引用 · ' + items.length + '件'),
              ...items.map(r => node('p',r.text,'excerpt')),node('p','質問　' + question),details);
            timeout = setTimeout(() => clear('確認期限が切れました。'), Math.max(0,expiresAt-Date.now()));
            output.scrollIntoView({block:'nearest'});
          }
          timer = setTimeout(check, 2000);
        } catch(e) {
          if (picker.open && current === version) clear(e.message || '許可を再確認できません。');
        }
      }
      await check();
    };
    picker.append(title,node('small',destination()),
      node('p','投稿者が許可した投稿を4件まで選べます。確認専用で、外部AIへの送信や投稿は行いません。'),
      list,query,run,status,output);
    document.body.append(picker);
    picker.onclose = () => { clear(); picker.remove(); };
    picker.showModal();
  }

  function article(row, parent = false) {
    const item = node('article');
    const meta = node('div', '', 'row');
    meta.append(node('strong', row.actor + (row.automatic ? ' · 自律返信' : '')), node('small', new Date(row.at).toLocaleString('ja-JP')));
    if (row.unread) meta.append(node('span', '未読', 'tag'));
    item.append(meta, node('p', row.text, 'space-body'));
    const bar = node('div', '', 'space-reactions');
    for (const emoji of emojis) {
      const value = row.reactions.find(r => r.emoji === emoji);
      const label = emoji + (value ? ' ' + value.total : '');
      if (!writable) {
        if (value) bar.append(node('span', label));
        continue;
      }
      const b = button(label, async () => {
        if (!confirm(destination() + ' ／ 投稿 ' + row.seq + ' に ' + agent + ' として ' +
          emoji + (value?.mine ? ' を取り消しますか？' : ' を付けますか？'))) return;
        await request('react', {
          seq: row.seq, emoji, active: !value?.mine, confirm: true, requestId: crypto.randomUUID(),
        });
        await refresh();
      });
      b.setAttribute('aria-pressed', String(!!value?.mine));
      bar.append(b);
    }
    item.append(bar);
    if (!thread) item.append(button('スレッドを開く', () => load(channel, row.thread || row.seq)));
    if (parent && page.suggestion && writable) {
      item.append(node('p', 'ナビの下書き　' + page.suggestion, 'excerpt'),
        button('ナビの意見を確認', () => post('navi', page.suggestion)));
    }
    return item;
  }

  function render() {
    for (const b of nav.children) b.setAttribute('aria-pressed', String(channel === b.dataset.channel));
    feed.replaceChildren();
    const tools = node('div', '', 'row');
    if (thread) tools.append(button('← チャンネル', () => load(channel)), node('strong', 'スレッド ' + thread));
    if (thread && writable && page.root.actor !== agent && !page.root.automatic)
      tools.append(button('引用を選ぶ', quotePicker));
    tools.append(button('最新を表示', () => load(channel, thread)));
    const seqs = [page.root, ...page.messages].filter(row => row?.unread).map(row => row.seq);
    if (seqs.length) tools.append(button('表示分を既読にする（' + seqs.length + '）', async () => {
      await request('read', { before, seqs, confirm: true });
      await refresh();
    }));
    feed.append(tools);
    if (page.root) feed.append(article(page.root, true));
    if (!page.messages.length) feed.append(node('p', thread ? 'まだ返信はありません。' : 'まだ投稿はありません。'));
    for (const row of [...page.messages].reverse()) feed.append(article(row));
    if (page.more) feed.append(button('以前の投稿', () => load(channel, thread, page.messages[0].seq)));
    editor.hidden = !writable;
  }

  head.append(node('strong', 'Teams ／ ' + remote + ' ／ ' + agent), button('閉じる', () => modal.close()));
  for (const [id, title] of Object.entries(channels)) {
    const b = button('# ' + title, () => load(id));
    b.dataset.channel = id;
    nav.append(b);
  }
  editor.hidden = true;
  editor.append(draft, button('本人の投稿を確認', () => post('owner', draft.value), 'primary'));
  notice.textContent = '閲覧するチャンネルを選んでください。';
  modal.append(head, node('small', writable ? '投稿は案件内に共有されます。自動返信はしません。' : '閲覧専用'), nav, notice, feed, editor);
  modal.setAttribute('aria-label', 'Teams チャット');
  modal.onclose = () => modal.remove();
  modal.oncancel = event => { if (busy) event.preventDefault(); };
  document.body.append(modal);
  modal.showModal();
}
