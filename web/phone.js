import { developmentLabels, planningLabels, executionLabels } from './development-labels.js';
const $ = (id) => document.getElementById(id),
  dialog = document.querySelector('dialog');
let wish;
let progressGeneration = 0;
let progressWarning;
let progressWarningBadge;
document.addEventListener('visibilitychange', () => progressGeneration++);
let reply = 0,
  question = '',
  event = 0,
  ticket = '',
  state,
  busy = false;
const originKeyName = 'navi.phone.originKey';
function browserKey(op) {
  if (!location.port) return;
  try {
    if (op === 'pair') {
      // Check storage before spending a one-time QR or replacing the previous connection.
      localStorage.setItem(originKeyName + '.test', '1');
      localStorage.removeItem(originKeyName + '.test');
      return;
    }
    return localStorage.getItem(originKeyName);
  } catch {
    throw Error('このブラウザでサイトデータの保存を許可してください。');
  }
}
async function api(op, data = {}) {
  const key = browserKey(op);
  const headers = { 'Content-Type': 'application/json', 'X-Navi': '1' };
  if (key) headers['X-Navi-Origin-Key'] = key;
  const response = await fetch('/talk', {
    method: 'POST',
    redirect: 'error',
    headers,
    body: JSON.stringify({ op, event, ...data }),
  });
  if (response.status === 401) {
    setProgressWarning(false);
    dialog.close();
    $('room').hidden = true;
    $('logout').hidden = true;
  }
  const value = await response.json();
  if (!response.ok) throw Error(value.error || '接続を確認してください。');
  if (op === 'pair' && location.port) {
    if (!value.originKey) throw Error('Naviの接続設定を確認してください。');
    localStorage.setItem(originKeyName, value.originKey);
  }
  if (op === 'logout' && location.port) localStorage.removeItem(originKeyName);
  return value;
}
async function act(fn) {
  if (busy) return;
  progressGeneration++;
  busy = true;
  document.querySelectorAll('button,select,textarea').forEach((el) => (el.disabled = true));
  $('status').textContent = '確認中…';
  try {
    await fn();
  } catch (err) {
    const el = dialog.open ? $('warning') : $('status');
    el.textContent = err.message;
    el.scrollIntoView({ block: 'nearest' });
  } finally {
    busy = false;
    document.querySelectorAll('button,select,textarea').forEach((el) => (el.disabled = false));
    if ($('status').textContent === '確認中…') $('status').textContent = '';
    if (state) $('review').disabled = !state.target;
  }
}
function line(id, text, cls = '') {
  const p = document.createElement('p');
  p.className = cls;
  p.textContent = text;
  $(id).append(p);
}
const automatic = () => $('engine').value.startsWith('auto-');
function hint() {
  const engine = $('engine').value;
  const chat = state.openAIChat;
  const learning = state.learning !== false;
  $('autoShare').hidden = !automatic() || !learning;
  if ($('autoShare').hidden) $('shareDiary').checked = false;
  $('draft').hidden = automatic();
  if (automatic()) {
    const model = engine === 'auto-api' ? chat?.model || 'OpenAI' : 'Gemini';
    $('hint').textContent =
      model + ' ・ ' + state.dialogue.label +
      '。必要なときだけAPIを使います（有料）。入力と人格設定' +
      (learning ? '、この相談室で同じAPIと話した直近30分の会話を最大2往復送ります。' : 'を送ります。自動記憶は停止中です。');
    if (learning && chat?.ready && engine === 'auto-api' && $('shareDiary').checked)
      $('hint').textContent += ' 返信時にAIも重要度を判断し、大切な出来事はあなたの言葉で日誌に残します。';
    return;
  }
  if (engine === 'local') {
    $('hint').textContent = !event && chat?.ready
      ? '今は端末内で応答します。自由に話すには「OpenAIで会話」を選んでください。'
      : !event && chat?.model
        ? 'OpenAIは未設定です。Naviを動かしている端末でキーを設定し、この画面を更新してください。'
        : '端末内で応答します。下書きには同じ話題のローカル会話を使います。';
    return;
  }
  $('hint').textContent = '選択したAPIに人物設定・提案の要点・同じ話題とAPIの直近6往復・質問を送ります（有料）。';
}
function sourceNote(parent, r) {
  if (!r) return;
  const a = document.createElement('a');
  a.href = r.url;
  a.rel = 'noreferrer';
  a.target = '_blank';
  a.textContent =
    '調べたリリース　' +
    r.repo +
    ' ' +
    r.tag +
    '（公開 ' +
    new Date(r.published).toLocaleDateString('ja-JP') +
    '）';
  $(parent).append(document.createElement('br'), a);
  const c = r.comparison,
    e = c.experiment;
  line(parent, [r.labels ? '本文の語　' + r.labels : '', c.change, c.evidence].filter(Boolean).join('\n'));
  for (const item of [...(c.previous ? [c.previous] : []), ...c.issues]) {
    const link = document.createElement('a');
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.href = item.url;
    link.textContent = item.tag ? '前回の版 ' + item.tag : 'Issue #' + item.id;
    $(parent).append(link, document.createTextNode('　'));
  }
  if (!e) return line(parent, '試すなら（未検証）　' + r.trial);
  line(parent, [e.basis, '仮説　' + e.hypothesis, e.alternative, e.plan, e.reject, e.stance].join('\n'));
  if (e.extra)
    line(parent, '夜間AIの別案（未検証）　' + [e.extra.hypothesis, e.extra.trial, e.extra.success].join(' '));
  if (parent !== 'lead' || !state.opinion) return;
  line(
    parent,
    '候補版の中央値（同日は上書き）　減少 ' +
      e.support +
      '日 ／ 同じ ' +
      e.flat +
      '日 ／ 増加 ' +
      e.against +
      '日',
  );
  for (const [result, label] of [
    ['lower', '減った'],
    ['same', '同じ'],
    ['higher', '増えた'],
    ...(e.latest ? [['undo', '直近を取り消す']] : []),
  ]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () =>
      act(async () => {
        await api('observeExperiment', { key: e.key, latest: e.latest, result });
        await view();
      });
    $(parent).append(b);
  }
}
async function view(data = {}) {
  progressGeneration++;
  const v = await api('view', data);
  if (state?.id !== v.id) {
    $('condition').value = '';
    $('outcome').value = 'unclear';
    $('opinion').open = false;
  }
  state = v;
  event = v.id;
  $('room').hidden = false;
  $('logout').hidden = false;
  $('project').textContent = v.project;
  $('topic').replaceChildren(
    new Option('いつもの会話', '0'),
    ...v.ideas.map((s) => new Option(s.title, s.id)),
  );
  $('topic').value = event;
  const engine = $('engine').value;
  $('engine').replaceChildren(new Option('ローカル', 'local'));
  if (!event && (v.openAIChat?.ready ?? v.api)) $('engine').add(new Option('OpenAIで会話', 'auto-api'));
  if (v.api) $('engine').add(new Option('OpenAIで相談・下書き', 'api'));
  if (v.gemini) $('engine').add(new Option('Gemini', 'gemini'));
  if (!event && v.gemini) $('engine').add(new Option('おまかせ（Gemini）', 'auto-gemini'));
  $('engine').value = engine;
  if (!$('engine').value) $('engine').value = 'local';
  hint();
  $('lead').textContent = v.idea
    ? v.name +
      '　' +
      v.idea.intro +
      '\n\n' +
      v.idea.body +
      (v.idea.prepared ? '\n\n企画に準備　' + v.idea.trial : '') +
      (v.idea.decision ? '\n判断の理由　' + v.idea.decision : '')
    : v.notice || v.name + 'と話す　今日はどこから始めよう？';
  sourceNote('lead', v.idea?.research);
  if (v.idea?.measurements.length)
    line('lead', '手元の比較記録（直近10件）\n' + v.idea.measurements.join('\n'));
  $('chips').hidden = !event;
  $('thread').replaceChildren();
  for (const t of v.history) {
    line('thread', t.user, 'mine');
    line('thread', t.answer);
  }
  const opinion = v.opinion;
  $('opinion').hidden = !opinion;
  $('thinking').replaceChildren();
  if (opinion) {
    const { current: c, original: base, history, clue, latest } = opinion;
    line('thinking', c.label + '\n' + c.why + '\n' + c.next + '\n別の可能性　' + c.alternative);
    if (opinion.extra)
      line(
        'thinking',
        '夜間AIの別案（未検証）\n' +
          opinion.extra.hypothesis +
          '\n' +
          opinion.extra.trial +
          '\n見直す条件　' +
          opinion.extra.success,
      );
    if (base) line('thinking', '保存時の仮説　' + base.goal + '\n成功の目安　' + base.success);
    if (clue) line('thinking', clue.source + '　' + clue.body);
    for (const f of history) {
      line(
        'thinking',
        new Date(f.at).toLocaleDateString('ja-JP') +
          (f.expired ? ' · 参考のみ' : '') +
          '　' +
          f.detail +
          ' ／ ' +
          f.name +
          ' → ' +
          f.then,
      );
      if (!f.id) continue;
      const button = document.createElement('button');
      button.textContent = '試行を取り消す';
      button.onclick = () =>
        act(async () => {
          if (!confirm('この試行記録を削除しますか？')) return;
          await api('removeTrial', { latest, trial: f.id });
          await view();
        });
      $('thinking').append(button);
    }
    $('trial').onclick = () =>
      act(async () => {
        await api('recordTrial', { latest, detail: $('condition').value, result: $('outcome').value });
        $('condition').value = '';
        $('outcome').value = 'unclear';
        await view();
      });
  }
  $('attention').textContent = v.attention.label + '　' + v.attention.reason;
  $('mind').replaceChildren();
  line('mind', '会話の設定　' + v.mind.persona);
  line('mind', v.mind.title + '　' + v.mind.reason);
  if (v.mind.last) line('mind', '今夜の対象　' + v.mind.last.label + '　' + v.mind.last.reason);
  line('mind', v.mind.usage + '（全案件共通）');
  $('dreams').hidden = !v.wishes.length;
  const list = $('wishList');
  list.replaceChildren();
  if (v.values) {
    line('wishList', v.name + 'が今、大切にしたいこと　' + v.values.value);
    if (v.values.previous) line('wishList', '以前は　' + v.values.previous);
    line('wishList', v.values.reason);
  }
  if (v.wishes.length) line('wishList', '「一緒に進める」を選んでも、依頼はまだ送られません。');
  for (const w of v.wishes) {
    const ref = { id: w.id, key: w.key };
    const button = (label, fn) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => act(fn);
      list.append(b);
    };
    const title = document.createElement('h3');
    title.textContent = w.label + '　' + w.title;
    list.append(title);
    line('wishList', w.goal + '。' + w.why);
    if (w.priority) line('wishList', 'この目標で大切にすること　' + w.priority);
    if (w.clue) line('wishList', '最近の手がかり　' + w.clue);
    line('wishList', 'まずは　' + w.step);
    line('wishList', '確かめたいこと　' + w.success);
    if (w.task)
      line('wishList', '依頼 #' + w.task + '（' + w.taskLabel + '）。ここでの変更は依頼先には届きません。');
    for (const a of w.actions)
      button(a.label, async () => {
        await api('setWish', { ...ref, state: a.value });
        await view();
      });
    if (w.state === 'together' && !w.task && !w.blocked && !event) {
      line('wishList', w.roles);
      button('Negi-Teams用の下書き', async () => {
        const d = await api('wishDraft', ref);
        wish = ref;
        reply = 0;
        question = '';
        ticket = '';
        $('body').value = d.body;
        edit();
        dialog.showModal();
      });
    }
    if (v.focusWish === w.id) {
      $('dreams').open = true;
      title.scrollIntoView();
    }
  }
  $('continuity').hidden = !v.continuity.length;
  $('stories').replaceChildren();
  for (const story of v.continuity) {
    line(
      'stories',
      (story.keepsake ? '思い入れのある話' : story.source) + '　' + story.days + '日分の記録　' + story.title,
    );
    if (story.then) line('stories', '以前　' + story.then);
    line('stories', '今　' + story.now + '　' + story.why);
  }
  $('interests').hidden = !v.interests.length;
  $('questions').replaceChildren();
  for (const item of v.interests) {
    line('questions', item.question);
    sourceNote('questions', item.research);
    const button = document.createElement('button');
    button.textContent = item.closed ? 'また気に留める' : 'この問いを閉じる';
    button.onclick = () =>
      act(async () => {
        await api(item.closed ? 'resumeInterest' : 'closeInterest', { id: item.id });
        await view();
      });
    $('questions').append(button);
  }
  $('votes').replaceChildren();
  const d = v.timing;
  $('timing').hidden = !d.recent.length;
  for (const e of d.recent.slice(0, 6)) {
    line(
      'votes',
      d.kinds[e.kind] +
        '　' +
        new Date(e.sent ?? e.due).toLocaleString('ja-JP') +
        (e.sent ? '' : ' · 準備のみ'),
    );
    for (const [rating, label] of Object.entries({
      ...d.ratings,
      ...(e.rating ? { undo: '評価を戻す' } : {}),
    })) {
      const b = document.createElement('button');
      b.textContent = (e.rating === rating ? '✓ ' : '') + label;
      b.onclick = () =>
        act(async () => {
          await api('timing', { id: e.id, rating });
          await view();
        });
      $('votes').append(b);
    }
  }
  showProgress(v);
}
const progressAdvice = {
  'awaiting-receipt': '元の端末では再開しないでください。引き継ぎ先で受領を確認してください。',
  transferred: 'Teamsで次の工程と、再開に必要な承認を確認してください。',
  redirected: 'Teamsで新しい引き継ぎ先を確認してください。',
  reconciling: '照合が終わるまで、依頼の再送や工程の再実行は控えてください。',
  'pending-review': 'Teamsで固定検証の結果と変更内容を確認してから、受け入れを判断してください。',
  'verification-failed': 'Teamsで検証記録を開き、不合格になった項目を確認してください。',
  accepted: '受け入れ済みです。GitHubへの送信完了とは別です。送信状況はTeamsで別途確認してください。',
};

function setProgressWarning(failed) {
  if (!progressWarningBadge && failed) {
    progressWarningBadge = document.createElement('span');
    $('progress').querySelector('summary').append(progressWarningBadge);
  }
  if (progressWarningBadge) {
    progressWarningBadge.hidden = !failed;
    progressWarningBadge.textContent = failed ? ' · 更新失敗' : '';
  }
  if (!progressWarning && failed) {
    progressWarning = document.createElement('p');
    progressWarning.setAttribute('role', 'status');
    $('developments').before(progressWarning);
  }
  if (progressWarning) {
    progressWarning.hidden = !failed;
    progressWarning.textContent = failed
      ? 'Naviから正式依頼の進捗を取得できませんでした。表示中の進捗とTeams確認時点は前回取得した記録です。「更新」で再確認できます。Teamsとの接続状態はこの結果だけでは判断できません。'
      : '';
  }
}

function showProgress(v) {
  setProgressWarning(false);
  const expanded = new Set([...$('tasks').querySelectorAll('details[open]')].map((el) => el.dataset.task));
  $('formal').hidden = !v.developments?.length;
  $('developments').replaceChildren();
  for (const r of v.developments ?? []) {
    const status = r.progress ? executionLabels[r.progress] :
      r.phase ? planningLabels[r.phase] : developmentLabels[r.state];
    const time = r.observedAt ? new Date(r.observedAt).toLocaleString('ja-JP') : '確認日時不明';
    const item = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = '試作案 #' + r.plan + ' 第' + r.revision + '版';
    const stamp = document.createElement('small');
    stamp.textContent = r.observedAt ? 'Teams確認時点　' + time : time;
    item.append(title, document.createElement('br'), stamp, document.createElement('br'), status || 'Teamsで要確認');
    if (Object.hasOwn(progressAdvice, r.progress)) {
      const advice = document.createElement('p');
      advice.textContent = progressAdvice[r.progress];
      item.append(advice);
    }
    $('developments').append(item);
  }
  $('tasks').replaceChildren();
  $('refresh').textContent = '更新';
  $('monitor').textContent = v.monitor ? '進捗ログ　' + v.monitor : 'チャットの進捗追跡はオフです';
  if (v.focusTask || v.tasks.some((t) => t.canReply)) $('progress').open = true;
  for (const t of v.tasks) {
    const item = document.createElement('details');
    const head = document.createElement('summary');
    head.textContent = '#' + t.id + '　' + t.label + '　' + t.body.split('\n')[0].slice(0, 32);
    item.append(head);
    item.dataset.task = String(t.id);
    item.open = v.focusTask === t.id || t.canReply || expanded.has(String(t.id));
    $('tasks').append(item);
    function note(text) {
      const p = document.createElement('p');
      p.textContent = text;
      item.append(p);
      return p;
    }
    function action(label, fn) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = fn;
      item.append(b);
    }
    if (t.routeMismatch)
      note(
        'チャット以外に届いた送信があります。再送せずTeamsで確認してください。次回は対象のmasterをチャット形式に設定してください。',
      );
    for (const r of t.reports) {
      note(new Date(r.at).toLocaleString('ja-JP') + '　' + r.label + '\n' + r.body);
      if (r.answer)
        note(
          '回答　' +
            r.answer +
            '\n' +
            { accepted: '受付済み', unknown: '到達未確認', rejected: '受付失敗' }[r.status],
        );
      if (t.canReply && r === t.reports[0]) {
        const advice = note('');
        advice.hidden = true;
        action(v.name + 'の意見を聞く', () =>
          act(async () => {
            const value = await api('advice', { reply: r.id });
            advice.textContent = v.name + '　' + value.answer;
            advice.hidden = false;
          }),
        );
        for (const [engine, label] of [
          ['gemini', 'Gemini'],
          ['api', 'OpenAI'],
        ]) {
          if (v[engine])
            action(label + 'で検討', () =>
              act(async () => {
                if (
                  !confirm(
                    '直近の回答（なければ依頼本文）と今回の報告を' +
                      label +
                      ' APIに送って意見を聞きますか？ 料金がかかる場合があります。',
                  )
                )
                  return;
                const result = await api('advice', { reply: r.id, engine });
                advice.textContent = v.name + '（' + label + '）　' + result.answer;
                advice.hidden = false;
              }),
            );
        }
        action('この相談に回答', () => {
          wish = undefined;
          reply = r.id;
          question = '#' + t.id + '　' + r.body;
          $('body').value = '';
          ticket = '';
          edit();
          dialog.showModal();
        });
      }
    }
    note('依頼内容\n' + t.body);
    if (v.focusTask === t.id) requestAnimationFrame(() => item.scrollIntoView({ block: 'start' }));
  }
  if (!v.tasks.length) line('tasks', 'まだ依頼はありません。');
}
async function draft() {
  wish = undefined;
  reply = 0;
  question = '';
  const d = await api('draft', { engine: $('engine').value });
  ticket = '';
  $('body').value = d.body;
  edit();
  dialog.showModal();
}
function edit() {
  $('body').readOnly = false;
  $('title').textContent = reply ? '相談への回答' : '開発依頼の下書き';
  $('to').textContent = state.target ? 'Negi-Teams / ' + state.target : '宛先未設定・下書きのみ';
  if (reply) $('to').textContent = question;
  $('review').hidden = false;
  $('send').hidden = true;
  $('cancel').textContent = '閉じる';
  $('warning').textContent =
    '個人情報や未確定の案を除いてください。進捗追跡中は識別子と報告用の指示が付きます。';
}
$('review').onclick = () =>
  act(async () => {
    const r = await api('preview', { wish, reply, body: $('body').value });
    ticket = r.key;
    $('body').value = r.body;
    $('body').readOnly = true;
    $('title').textContent = 'Negi-Teams / ' + r.target;
    $('to').textContent = (reply ? question + '　' : '') + '送信後、開発が始まる場合があります。';
    $('send').textContent = reply ? 'この回答を送る' : 'この内容で依頼する';
    $('warning').textContent =
      '確認は5分間有効です。' +
      (r.tracking
        ? '本文に識別子と報告用の指示を付けます。進捗ログ　' + r.monitor + '。'
        : '追跡はオフです。返答はTeamsで確認してください。');
    $('review').hidden = true;
    $('send').hidden = false;
    $('cancel').textContent = '編集に戻る';
  });
$('cancel').onclick = () => ($('body').readOnly ? edit() : dialog.close());
$('send').onclick = () =>
  act(async () => {
    dialog.close();
    let message = '到達未確認。再送せず、履歴とTeamsを確認してください。';
    try {
      const r = await api('send', { key: ticket });
      message =
        '#' +
        r.task +
        '　' +
        {
          accepted: reply ? 'Teamsが回答を受け付けました。' : 'Teamsが受け付けました。進捗は未確認です。',
          rejected: '受付に失敗しました。',
          unknown: message,
        }[r.status];
      if (r.via === 'other' && state.monitor)
        message = '#' + r.task + '　受付済み。チャット外のため追跡できません。Teamsで確認してください。';
      $('progress').open = true;
    } catch (e) {
      message += ' ' + e.message;
    }
    ticket = '';
    try {
      await view();
    } finally {
      $('status').textContent = message;
      $('status').scrollIntoView();
    }
  });
function talk(text) {
  act(async () => {
    const reply = await api('talk', {
      text,
      engine: $('engine').value.replace(/^auto-/, ''),
      auto: automatic(),
      shareDiary: automatic() && $('shareDiary').checked,
    });
    if ($('msg').value === text) $('msg').value = '';
    if (reply.suggest) {
      await draft();
      return;
    }
    await view();
    $('route').hidden = !reply.route;
    $('route').textContent = reply.route ? '今回の応答　' + reply.route : '';
    if (state.history.at(-1)?.answer !== reply.answer) line('thread', reply.answer);
    $('msg').scrollIntoView({ block: 'center' });
  });
}
document.querySelector('form').onsubmit = (e) => {
  e.preventDefault();
  talk($('msg').value);
};
$('chips').onclick = (e) => {
  if (e.target.tagName === 'BUTTON') talk(e.target.textContent);
};
$('draft').onclick = () => act(draft);
$('refresh').onclick = () =>
  act(async () => {
    const old = state;
    const pending = view();
    const generation = progressGeneration;
    try {
      await pending;
    } catch (err) {
      if (generation === progressGeneration && state === old &&
        old?.developments?.length && !$('room').hidden &&
        !$('formal').hidden && !dialog.open) setProgressWarning(true);
      throw err;
    }
  });
// Only update the task list while the room is visible. Keep the conversation and draft intact.
let polling = false;
setInterval(async () => {
  if (polling || !state || (!state.monitor && !state.developments?.length) || busy || document.hidden || dialog.open || $('room').hidden) return;
  const old = state;
  const generation = progressGeneration;
  const isCurrent = () => generation === progressGeneration && !busy && state === old &&
    !dialog.open && !document.hidden && !$('room').hidden;
  polling = true;
  try {
    const next = await api('progress');
    if (!isCurrent()) return;
    setProgressWarning(false);
    const chatChanged = JSON.stringify(next.tasks) !== JSON.stringify(state.tasks) || next.monitor !== state.monitor;
    if (chatChanged || JSON.stringify(next.developments) !== JSON.stringify(state.developments)) {
      if (chatChanged) $('progress').open = true;
      const updated = next.tasks.find(
        (t) => t.reports[0] && t.reports[0].id !== state.tasks.find((old) => old.id === t.id)?.reports[0]?.id,
      );
      Object.assign(state, next);
      showProgress({ ...state, focusTask: undefined });
      if (updated) {
        const card = $('tasks').querySelector('details[data-task="' + updated.id + '"]');
        if (card) card.open = true;
        $('monitor').textContent += '　#' + updated.id + ' に返答が届きました。';
      }
    }
  } catch {
    if (isCurrent() && state.developments?.length) setProgressWarning(true);
  } finally {
    polling = false;
  }
}, 20000);
$('shareDiary').onchange = hint;
$('engine').onchange = () => {
  $('route').hidden = true;
  $('shareDiary').checked = false;
  hint();
};
$('topic').onchange = () =>
  act(async () => {
    setProgressWarning(false);
    try {
      await view({ event: Number($('topic').value) });
      $('msg').value = '';
      $('engine').value = 'local';
      $('engine').onchange();
    } catch (e) {
      $('topic').value = event;
      throw e;
    }
  });
$('logout').onclick = () => {
  if (confirm('会話接続を解除しますか？'))
    act(async () => {
      await api('logout');
      setProgressWarning(false);
      location.replace('/');
    });
};
function open() {
  setProgressWarning(false);
  $('engine').value = 'local';
  $('shareDiary').checked = false;
  $('route').hidden = true;
  const hash = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', '/');
  act(async () => {
    if (hash.has('pair')) await api('pair', { key: hash.get('pair') });
    await view({ notice: hash.get('notice'), event: 0 });
  });
}
window.onhashchange = open;
window.onpageshow = (e) => {
  if (e.persisted) location.reload();
};
open();
