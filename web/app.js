import { openMeetings } from './team-meeting.js';
import { openSpace } from './team-space.js';
import qrcode from './vendor/qrcode.js';
const $ = (id) => document.getElementById(id);
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const date = (t) =>
  new Date(t).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
let project = 'ホーム',
  tab = 0,
  v,
  query = '',
  stamp = '',
  seq = 0,
  projectList = ['ホーム'],
  sending = false;
const names = ['会話', '記憶', '成長', '依頼', '通知', '人格', '日誌', '企画'];
const icons = [
  'M3 4h18v13H9l-6 4Z',
  'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-5-2-10 1v14',
  'M4 21 19 6M11 14Q2 17 3 4q10 0 8 10ZM12 13Q9 2 22 2q0 12-10 11Z',
  'M3 5h5v5H3ZM12 7h9M3 14h5v5H3ZM12 16h9',
  'M5 10a7 7 0 0 1 14 0v5l2 3H3l2-3ZM9 21h6',
  'M7 7a5 5 0 1 1 10 0 5 5 0 1 1-10 0ZM3 22a9 8 0 0 1 18 0Z',
  'M5 3h14v18H5zM8 8h8M8 12h8M8 16h4',
  'M9 17h6M10 21h4M9 14C0 4 12 0 16 4Q22 8 15 14Z',
];
const badge = (s) => '<span class="tag">' + esc(s) + '</span>';
const btn = (text, op, id = '', kind = '') =>
  `<button type="button" class="${kind}" data-op="${op}" data-id="${esc(id)}">${esc(text)}</button>`;
const options = (o, val) =>
  Object.entries(o)
    .map(([k, s]) => `<option value="${esc(k)}" ${k === val ? 'selected' : ''}>${esc(s)}</option>`)
    .join('');
const card = (t) => '<article class="card">' + t + '</article>';
const empty = (s) => '<p class="dim spacer">' + esc(s) + '</p>';
const input = (k, label, val = '', max = 200) =>
  `<label>${label}<input name="${k}" maxlength="${max}" value="${esc(val)}" required></label>`;
const send = (s) => `<button class="primary">${s}</button>`;
const tip = (t) => ($('notice').textContent = t || '');
async function call(op, params = {}) {
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Navi': '1' },
    body: JSON.stringify({ ...params, op, project }),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error);
  return data;
}
function opinionPanel(o) {
  if (!o) return '';
  const { current: c, original: b, history: h, clue } = o;
  const old = h.at(-1)?.then === c.label ? h.at(-2)?.then : h.at(-1)?.then;
  return `<section class="opinion"><h4>${esc(v.effective.name)}の今の見立て</h4>
 <div>${old && old !== c.label ? esc(old) + ' → ' : ''}${badge(c.label)}</div>
 <p>${esc(c.why)}</p>
 ${clue ? '<p><small>' + esc(clue.source) + ' · ' + date(clue.at) + '</small><br>' + esc(clue.body) + '</p>' : ''}
 <p><strong>次に試すこと</strong><br>${esc(c.next)}</p>
 ${o.extra ? '<details><summary>夜間AIの別案（未検証）</summary><p>' + esc(o.extra.hypothesis) + '</p><p>' + esc(o.extra.trial) + '</p><p>見直す条件　' + esc(o.extra.success) + '</p></details>' : ''}
 <details><summary>元の仮説と考えの変化</summary>
 ${b ? '<p>保存時の仮説　' + esc(b.goal) + '</p><p>試し方　' + esc(b.trial) + '</p><p>成功の目安　' + esc(b.success) + '</p>' : empty('保存時の仮説は記録されていません。')}
 ${h.map((f) => '<p><small>' + date(f.at) + ' · ' + esc(f.source) + (f.expired ? ' · 参考のみ' : '') + '</small><br>' + esc(f.detail) + ' ／ ' + esc(f.name) + ' → ' + esc(f.then) + '</p>' + (f.id ? btn('試行を取り消す', 'removeTrial', o.id + ':' + o.latest + ':' + f.id) : '')).join('')}
 <p>別の可能性　${esc(c.alternative)}</p></details>
 <details><summary>試した条件と結果を追加</summary>
 <form data-op="recordTrial" data-event="${o.id}" data-latest="${o.latest}">
 <label>条件・観察メモ<input required maxlength="120" name="detail" placeholder="例　屋外で片手操作"></label>
 <label>結果<select name="result">${options({ helpful: '役立った', miss: '合わなかった', cost: '手間が大きかった', unclear: '差が分からなかった' }, 'unclear')}</select></label>
 ${send('試行を記録')}</form></details></section>`;
}
function scoreRow(record) {
  const value = record.result || 'none';
  const labels = v.partner.results;
  return (
    opinionPanel(record.opinion) +
    `<details class="score"><summary>${value === 'none' ? 'この提案、試してみた？' : '結果　' + esc(labels[value])}</summary>
 <p class="dim">提案全体の評価です。変更しても個別の試行記録は残ります。</p>
 <div class="row tiny">${Object.entries(labels)
   .filter(([key]) => key !== value)
   .map(([key, label]) => btn(label, 'evaluate', record.id + ':' + (record.version || 0) + ':' + key))
   .join('')}</div></details>`
  );
}
function wishCard(w) {
  const quiet = ['done', 'retire', 'pause'].includes(w.state);
  const actions = w.actions.map((a) => btn(a.label, 'setWish', [w.id, w.key, a.value].join(':'))).join('');
  const details =
    '<p>' +
    esc(w.goal) +
    (w.priority ? '<br><small>この目標で大切にすること　' + esc(w.priority) + '</small>' : '') +
    '</p><small>' +
    esc(w.why) +
    '</small>' +
    (w.clue ? '<p>最近の手がかり　' + esc(w.clue) + '</p>' : '') +
    '<p>まずは　' +
    esc(w.step) +
    '</p><p>確かめたいこと　' +
    esc(w.success) +
    '</p>' +
    (w.task
      ? '<p>依頼 #' + w.task + '（' + esc(w.taskLabel) + '）。ここでの変更は依頼先には届きません。</p>'
      : w.state === 'together'
        ? '<p>' + esc(w.roles) + '。スマホの「いつもの会話」で下書きを確認できます。</p>'
        : '') +
    '<div class="row tiny">' +
    actions +
    (w.event ? btn('既読にする', 'read', w.event) : '') +
    '</div>';
  const title = badge(w.label) + ' ' + esc(w.title);
  return card(quiet ? '<details><summary>' + title + '</summary>' + details + '</details>' : title + details);
}
function wishPanel() {
  const value = v.values;
  const outlook = value
    ? card(
        '<h3>' +
          esc(v.effective.name) +
          'が今、大切にしたいこと</h3>' +
          (value.previous ? '<small>以前は　' + esc(value.previous) + '</small>' : '') +
          '<p>' +
          esc(value.value) +
          '</p><small>' +
          esc(value.reason) +
          '</small>',
      )
    : '';
  return v.wishes.length
    ? outlook +
        '<h2>いつか一緒にやりたいこと</h2><small>ナビ自身の希望です。「一緒に進める」を選んでも依頼は送信されません。</small>' +
        v.wishes.map(wishCard).join('')
    : '';
}
function continuityPanel() {
  if (!v.continuity.length) return '';
  return (
    '<h2>心に残っていること</h2>' +
    v.continuity
      .map((x) =>
        card(
          badge(x.keepsake ? '思い入れのある話' : x.source) +
            ' <small>' +
            x.days +
            '日分の記録</small><h3>' +
            esc(x.title) +
            '</h3>' +
            (x.then ? '<p class="dim">以前　' + esc(x.then) + '</p>' : '') +
            '<p>今　' +
            esc(x.now) +
            '</p><small>' +
            esc(x.why) +
            '</small>',
        ),
      )
      .join('')
  );
}
function partnerPanel() {
  const h = v.partner;
  if (!h) return empty('自動記憶を停止中のため、案件ごとの学習も停止しています。');
  return `<div class="journal-head"><small>${esc(v.project)} · この案件だけ</small><h2>一緒に試してわかったこと</h2>
 <p>${esc(h.shared || '企画に残した案は、試したときに結果を教えてください。')}</p></div>
 ${h.topics.map((x) => card(badge(x.topic) + '<p>' + esc(x.stance || 'まだ判断を保留しています。') + '</p><small>' + esc('役立った ' + x.helpful + ' ／ 採用 ' + x.adopted + ' ／ 試した ' + x.tried + ' ／ 手間 ' + x.cost + ' ／ 合わなかった ' + x.miss + ' ／ 見送り ' + x.passed) + '</small><p>次の提案の優先度　' + (x.delta > 0 ? '+' : '') + x.delta + '</p>')).join('')}
 ${empty('直近180日の最大100件を集計。保存だけでは加点しません。見送りは一時的に優先度を下げます。')}
 ${h.records.length ? '<details><summary>提案の結果を記録・訂正する</summary>' + h.records.map((r) => card('<small>' + esc(r.topic) + '</small><p>' + esc(r.body) + '</p>' + scoreRow(r))).join('') + '</details>' : ''}`;
}
function goalControl(m) {
  const g = v.commitments.find((c) => c.id === m.id);
  if (!g) return '';
  const action = (label, key) => btn(label, 'goalState', g.id + ':' + g.version + ':' + key);
  return (
    '<div class="row tiny">' +
    (g.state === 'active'
      ? action('達成した', 'done') + action('声かけを終了', 'retired')
      : badge(g.state === 'done' ? '達成済み' : '声かけ終了') + action('再開する', 'active')) +
    '</div>'
  );
}

function sourceCard(r, savedId) {
  if (!r) return '';
  const c = r.comparison,
    e = c.experiment;
  const link = (url, title) =>
    '<a target="_blank" rel="noreferrer" href="' + esc(url) + '">' + esc(title) + '</a>';
  const actions =
    e && savedId
      ? '<div class="row tiny">' +
        [
          ['lower', '減った'],
          ['same', '同じ'],
          ['higher', '増えた'],
          ...(e.latest ? [['undo', '直近を取り消す']] : []),
        ]
          .map(([value, label]) =>
            btn(label, 'observeExperiment', [savedId, e.key, e.latest, value].join(':')),
          )
          .join('') +
        '</div>'
      : '';
  const detail = e
    ? '<h4>検証する仮説</h4><p>' +
      esc(e.hypothesis) +
      ' ' +
      esc(e.alternative) +
      '</p><small>' +
      esc(e.basis) +
      '</small><p>' +
      esc(e.plan) +
      ' ' +
      esc(e.reject) +
      '</p><strong>' +
      esc(e.stance) +
      '</strong>' +
      (e.extra
        ? '<p>夜間AIの別案（未検証）　' +
          esc([e.extra.hypothesis, e.extra.trial, e.extra.success].join(' ')) +
          '</p>'
        : '') +
      (savedId
        ? '<p>候補版の中央値（同日は上書き）　減少 ' +
          e.support +
          '日 ／ 同じ ' +
          e.flat +
          '日 ／ 増加 ' +
          e.against +
          '日</p>'
        : '') +
      actions
    : '<p>試すなら（未検証）　' + esc(r.trial) + '</p>';
  return (
    '<aside class="trial"><strong>調べたこと</strong><p><a rel="noreferrer" target="_blank" href="' +
    esc(r.url) +
    '">' +
    esc(r.repo + ' · ' + r.tag) +
    '</a>　公開 ' +
    date(r.published) +
    ' ／ 確認 ' +
    date(r.checked) +
    '</p>' +
    (r.labels ? '<p>リリース文に登場する語　' + esc(r.labels) + '</p>' : '') +
    (c.previous ? '<p>' + link(c.previous.url, '前回の版') + '　' + esc(c.change) + '</p>' : '') +
    '<p>' +
    esc(c.evidence) +
    ' ' +
    c.issues.map((i) => link(i.url, 'Issue #' + i.id)).join('　') +
    '</p>' +
    detail +
    '</aside>'
  );
}
function sparkCard(s) {
  const open = s.state === 'open';
  const record = v.partner?.records.find((r) => r.id === s.id);
  return `<article class="card spark">
 <div class="row">${badge(s.prepared ? '通知せず企画に用意' : open ? v.effective.name + 'からの提案' : '残した提案')}<small>${s.revived ? '夜の振り返り · ' : ''}${esc(s.source)} · ${date(s.received)}</small></div>
 ${open && s.decision ? '<small>判断の理由　' + esc(s.decision) + '</small>' : ''}
 ${s.question ? '<p>' + esc(s.question) + '</p>' : ''}
 <h3>${esc(s.title)}</h3><p>${esc(s.intro)}</p>${sourceCard(s.research, open ? undefined : s.id)}
 ${s.measurements.length ? '<details><summary>手元の比較記録（直近10件）</summary>' + s.measurements.map((x) => '<p>' + esc(x) + '</p>').join('') + '</details>' : ''}
 ${s.revived || s.question ? '<p><strong>' + (s.thought ? 'AIの仮説' : '確かめたいこと') + '</strong>　' + esc(s.goal) + '</p>' : ''}
 ${s.stance && open ? empty(s.stance) : ''}
 ${record ? scoreRow(record) : ''}
 <div class="trial"><strong>最初の一歩</strong><p>${esc(s.trial)}</p></div>
 <details><summary>この案を思いついた理由と試し方</summary>
 <p><small>${esc(s.source)}の着想</small><br>${esc(s.body)}</p>
 ${s.reason.map((r) => '<p><small>' + esc(r.label) + ' · ' + date(r.at) + ' · ' + esc(r.why) + '</small><br>' + esc(r.body) + '</p>').join('')}
 ${s.revived ? '' : '<p>確かめたいこと　' + esc(s.goal) + '</p>'}<p>成功の目安　${esc(s.success)}</p><p>今回は見送ること　${esc(s.later)}</p></details>
 ${v.decisions.recent
   .filter((e) => e.id === s.id)
   .map((e) => '<details><summary>声かけのタイミング</summary>' + timingButtons(e) + '</details>')
   .join('')}
 <div class="row tiny">${open ? btn('企画に残す', 'sparkSave', s.id, 'primary') + (s.retry ? '' : btn('3日後に', 'sparkLater', s.id)) + btn('この話題を30日休む', 'sparkPass', s.id) : btn('試作案を練る', 'sparkDraft', s.id, 'primary') + btn('提案を閉じる', 'sparkDrop', s.id)}</div></article>`;
}
const revisionScope = (t) => t.mode.replace(/^extended-/, '');
const canRevise = (t) => !t.archived && !/^前の会話[：:]/.test(t.user) &&
  ['local', 'reflection', 'api', 'auto-api', 'gemini', 'auto-gemini'].includes(revisionScope(t));
function revisionLink(t) {
  if (!canRevise(t)) return '';
  const status = t.revised ? (t.successor ? '訂正済み' : '撤回済み') : t.predecessor ? '訂正後' : '';
  const next = v.turns.find(x => x.id === t.successor);
  const canOpen = v.learning && (!t.revised || (next && canRevise(next) && !next.revised));
  return (status ? badge(status) : '') +
    (canOpen ? btn(t.revised ? '関連付けを確認' : '訂正・撤回', 'revision', t.id, 'journal-link') : '');
}
const turnLabel = t => {
  const modes = {
    local: 'ローカル', reflection: '振り返り', api: 'OpenAI 手動', 'auto-api': 'OpenAI おまかせ',
    gemini: 'Gemini 手動', 'auto-gemini': 'Gemini おまかせ',
  };
  return '#' + t.id + '　' + new Date(t.at).toLocaleString('ja-JP') + '　' + modes[revisionScope(t)];
};
async function chooseRevision(lookupId, page = 0) {
  const target = project;
  const { query, items, total, more, version } = await call('revisionResults', { lookupId, page });
  if (target !== project) return;
  const modal = document.createElement('dialog');
  modal.className = 'sharing';
  modal.setAttribute('aria-label', '訂正する発言を選択');
  modal.innerHTML = `<h2>訂正する発言を選択</h2>
    <p>${esc(target)} ／ 「${esc(query)}」の現在の候補　${total}件</p>
    <p>直近500件からPCで編集できる発言を表示します。訂正済みの場合は最新の内容を表示します。</p>
    <button type="button">閉じる</button>
    ${items.length ? '' : '<p>このページに候補はありません。</p>'}
    ${items.map((t, i) => `<section>
      <p><small>${esc(turnLabel(t))}</small> ${t.predecessor ? badge('訂正後') : ''}</p>
      <p class="excerpt">${esc(t.user)}</p>
      <div class="row"><button type="button" data-choice="${i}">訂正・撤回</button>
      ${t.previous ? `<button type="button" data-undo="${i}">関連付けを確認</button>` : ''}</div>
    </section>`).join('')}
    <div class="row">
      ${page ? '<button type="button" data-step="-1">前のページ</button>' : ''}
      ${more ? '<button type="button" data-step="1">次のページ</button>' : ''}
    </div>`;
  document.body.append(modal);
  modal.onclose = () => modal.remove();
  modal.onclick = (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    modal.close();
    if (target !== project) return;
    const { step, choice, undo } = button.dataset;
    if (step) return chooseRevision(lookupId, page + Number(step)).catch(failure);
    const hit = items[choice ?? undo];
    if (!hit) return;
    const prior = undo !== undefined ? hit.previous : hit;
    openRevision(prior, { lookupId, page, hit, version });
  };
  modal.showModal();
}
function openRevision(prior, result) {
  if (!prior || !canRevise(prior)) return;
  const id = prior.id, target = project, version = result?.version ?? v.turnVersion;
  const candidates = result && prior.revised ? [result.hit] : v.turns.filter(t => t.id > id && canRevise(t) && !t.revised &&
    revisionScope(t) === revisionScope(prior) && (prior.revised ? t.id === prior.successor : !t.predecessor));
  const dialog = document.createElement('dialog');
  dialog.className = 'sharing';
  dialog.setAttribute('aria-label', '会話検索の訂正・撤回');
  dialog.innerHTML = `<h2>会話検索の訂正・撤回</h2>
    <p>${esc(target)} ／ 元の発言　${esc(turnLabel(prior))}</p>
    <p class="excerpt">${esc(prior.user)}</p>
    ${prior.revised ? '<strong>訂正後の発言</strong>' : candidates.length ?
      `<label>訂正に使う後の発言（直近50件）<select style="width:100%;min-width:0">
        <option value="">発言を選んでください</option>
        ${candidates.map(t => `<option value="${t.id}">#${t.id}　${esc(t.user.slice(0, 36))}　${date(t.at)}</option>`).join('')}
      </select></label>` :
      '<p>訂正するには、同じ会話先で新しい内容を話してから元の発言を開いてください。</p>'}
    <p class="excerpt" hidden></p>
    <p>「前の会話：キーワード」で検索できます。訂正で結んだ発言と撤回した発言はAPI用の会話履歴から外れます。会話の表示、日誌、記憶、予約はそのままです。</p>
    <div class="row"><button type="button">戻る</button>
      ${!prior.revised ? '<button type="button" class="danger">検索から撤回</button>' : ''}
      ${candidates.length ? `<button type="button" class="primary">${prior.revised ? '関連付けを解除' : '訂正を確定'}</button>` : ''}
    </div>`;
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.querySelector('button').onclick = () => {
    dialog.close();
    if (result && project === target) chooseRevision(result.lookupId, result.page).catch(failure);
  };
  const apply = async (action, successor) => {
    if (project !== target) return dialog.close();
    dialog.close();
    try {
      const seen = ({ id, at, user, mode }) => ({ id, at, user, mode });
      const search = result && {
        lookupId: result.lookupId, page: result.page, hit: result.hit.id,
        original: seen(prior), next: successor ? seen(candidates.find(t => t.id === successor)) : undefined,
      };
      await act('reviseTurn', { action, prior: id, successor, version, search, confirm: true });
    } catch (err) { failure(err); }
  };
  if (!prior.revised) dialog.querySelector('.danger').onclick = () => {
    if (confirm('この発言と、そこにつながる過去の発言を会話検索から撤回します。撤回は元に戻せません。続けますか？'))
      apply('withdraw');
  };
  if (candidates.length) {
    const select = dialog.querySelector('select');
    const excerpt = dialog.querySelectorAll('.excerpt')[1];
    const save = dialog.querySelector('.primary');
    const update = () => {
      const next = candidates.find(t => t.id === (select ? +select.value : prior.successor));
      save.disabled = excerpt.hidden = !next;
      excerpt.textContent = next ? turnLabel(next) + '\n' + next.user : '';
      save.onclick = () => {
        if (!next) return;
        if (prior.revised && !confirm('解除すると、独立した発言は再び会話検索とAPI用の履歴の対象になります。解除しますか？')) return;
        apply(prior.revised ? 'unlink' : 'replace', next.id);
      };
    };
    if (select) select.onchange = update;
    update();
  }
  dialog.showModal();
}

function chat() {
  const p = v.effective;
  return (
    (!v.turns.length
      ? `<div class="intro"><svg><use href="#avatar"/></svg><div><h2>${esc(p.owner ? p.owner + '、' : '')}${esc(p.first)}は${esc(p.name)}${p.tone === 'polite' ? 'です。' : 'だよ。'}</h2><p>${esc(p.character)}</p></div></div>
 <p class="dim">会話から好みや環境を拾います。「記憶」で確認・停止できます。例文は編集できます。</p>
 <div class="row">${['私のことはネギって呼んで', 'こんにちは', 'SSDは250GBです', 'SSDの容量は？', 'セーブ機能で詰まった', '今日の振り返り', '散歩しながら育成ゲームを遊べるようにしたい', '依頼：README の確認', '5分後に休憩をリマインド'].map((s) => btn(s, 'example', s)).join('')}</div>
 ${empty('ローカルでは記憶の検索・登録、通知予約、依頼の保管、話し方の調整ができます。自由な会話にはAPI設定が必要です。')}`
      : '') +
    v.turns
      .map(
        (t) => `<div class="msg me"><p>${esc(t.user)}</p>${revisionLink(t)}</div>
 <div class="msg"><strong>${esc(p.name)}</strong> <small>${date(t.at)} · ${t.mode.endsWith('api') ? 'OpenAI API' : t.mode.endsWith('gemini') ? 'Gemini API' : 'ローカル'}${t.archived ? ' · 文脈から除外' : ''}</small><p>${esc(t.answer)}</p>${v.learning && !t.archived && t.mode === 'local' && /^前の会話[：:]/.test(t.user)
   ? btn('検索結果から訂正・撤回', 'revisionResults', t.id, 'journal-link') : ''}${v.workshop.list.some((i) => i.turn === t.id) ? '<button type="button" data-tab="7" class="journal-link">企画に追加しました　›</button>' : ''}${v.journal.entries.some((e) => e.turn === t.id) ? '<button type="button" data-tab="6" class="journal-link">日誌に記録しました　›</button>' : ''}
 ${
   t.lesson
     ? badge(v.lessons[t.lesson])
     : `<details><summary>話し方の希望を伝える</summary><div class="row tiny">${Object.entries(v.lessons)
         .map(([k, s]) => btn(s, 'feedback', t.id + ':' + k))
         .join('')}</div></details>`
 }</div>`,
      )
      .join('') +
    v.wishes
      .filter((w) => w.event)
      .map(wishCard)
      .join('') +
    v.sparks
      .filter((s) => s.state === 'open' && !s.prepared)
      .map(sparkCard)
      .join('') +
    (v.participant?.consultation ? card(`<strong>${esc(p.name)}からの相談</strong>
      <p>Teams の「${esc(v.participant.remote)}」で、会議の案についてあなたの考えを聞きたいです。</p>
      <div class="row">${btn('提案と異論を読む','ownerReview')}${btn('1時間後にする','ownerLater')}</div>`) : '') +
    (v.turns.length ? btn('このプロジェクトの会話履歴を消す', 'clear', '', 'danger') : '')
  );
}
let draft = null,
  base = null;
const fields = {
  title: '企画名',
  goal: '誰のどんな困りごとを解く？',
  trial: '最初の試作',
  success: '成功の判定',
  later: '今回は見送ること',
};
function dotSummary(d) {
  if (!d) return '';
  const labels = {
    pending: '初回確認中',
    read: '文書の取得に失敗。rcloneの設定・権限・パスを確認してください。',
    format: '形式または内容に問題があります。件数、ID、機密情報を確認してください。',
    unfinished: '完了行待ち。書き込み途中の文書は取り込みません。',
    save: 'Naviの保存に失敗しました。',
    legacy: '旧形式の文書を読み取りました。日別の確認には新形式が必要です。',
  };
  if (d.state !== 'done') return empty('Dot　' + labels[d.state]);
  const late = Date.now() + 9 * 3600000 - Date.parse(d.day) > 48 * 3600000;
  return empty(
    'Dot 最終報告 ' +
      d.day +
      '（日本時間）　' +
      (late ? '昨日までの報告がありません。定期実行と承認待ちを確認してください。 ' : '') +
      '申告 ' +
      d.total +
      '件（通常チャット由来 ' +
      d.chat +
      ' ／ 直接 ' +
      d.direct +
      ' ／ 不明 ' +
      d.unknown +
      '）　今回の新規受信 ' +
      d.added +
      '件',
  );
}
const by = (i) => esc(i.source) + ' · ' + esc(i.speaker);
const ideaBody = (i) =>
  badge(by(i)) + ' <small>#' + i.id + '</small><p class="excerpt">' + esc(i.body) + '</p>';
// Keep the editor outside #content so background refreshes cannot erase unsaved edits.
function sharing(planId) {
  const dialog = document.createElement('dialog');
  dialog.className = 'sharing';
  dialog.setAttribute('aria-label', 'Teamsへの共有準備');
  document.body.append(dialog);
  let current, plan = planId, busy = false;
  const plans = v.workshop.plans;
  const labels = { goal: '目的', later: '対象外', success: '受入条件' };
  const kinds = { agenda: '議題 · 相談したい', request: '開発依頼 · 作ってほしい' };
  const button = (action, label, primary = false) =>
    `<button type="button" data-action="${action}" class="${primary ? 'primary' : ''}">${label}</button>`;
  const heading = (d) => `試作案 #${d.plan} ／ 第${d.revision}版 ／ ${d.sourceChanged ? '元の会話に変更あり・要再確認' : d.checkedAt == null ? '未確認' : '内容確認済み'}`;
  function paint(body) {
    dialog.innerHTML = `<div class="row">${badge('共有の下書き')}${button('close', '閉じる')}</div>
      ${body}<p role="alert"></p>`;
    dialog.scrollTop = 0;
  }
  function edit() {
    const source = plans.find((p) => p.id === plan);
    const c = current?.content ?? {};
    paint(`<h2>試作案 #${plan} から共有する内容</h2>
      <p>元の発言・企画名・日誌は含めません。個人名や秘密は取り除いてください。</p>
      <form>
      <label>用途<select name="kind">${options(kinds, c.kind || 'agenda')}</select></label>
      <label>Teamsの案件ID（後で入力可）<input name="remote" maxlength="64" value="${esc(c.remote)}" placeholder="例 walk-demo"></label>
      ${Object.entries(labels).map(([key, label]) => `
        <label>${label}<textarea name="${key}" rows="2" maxlength="600">${esc(c[key])}</textarea></label>
        ${source ? `<details><summary>試作案の「${fields[key]}」を見る</summary>
        <p>${esc(source[key])}</p>${button(key, 'この項目にコピー')}</details>` : ''}`).join('')}
      <p>変更して保存すると新しい版になり、内容の確認が外れます。</p>
      <div class="row">${send('保存して見直す')}${current ? button('back', '変更を破棄') : ''}</div></form>`);
  }
  const decisions = {keep:'次も活かす',change:'見直す',drop:'見送る'};
  function reflection() {
    const {own,recall}=current;
    const note=own || recall;
    const title=own?'今回の振り返り':'前の相談から';
    const prompt=recall && ({
      keep:'今回も同じよさを残せそうですか？',
      change:'今回は何を変えれば、同じ不便を避けられそうですか？',
      drop:'前に見送った理由は、今も当てはまりますか？',
    })[recall.decision];
    if (!note) return '';
    return card(`<small>本人専用 · 共有内容には含みません</small><h3>${title}</h3>
      ${recall ? '<p>「'+esc(recall.topic)+'」で思い出したことがあります。試作案 #'+recall.plan+' 第'+recall.revision+'版</p>' : ''}
      ${badge(decisions[note.decision])} <small>${date(note.at)}</small>
      <p>${esc(note.result)}</p><p>理由　${esc(note.reason)}</p>
      ${own ? (current.sourceChanged ? '' : button('note','訂正する'))+button('forgetOutcome','忘れる') :
        '<p>'+esc(prompt)+'</p>'+button('open-'+recall.plan,'元の振り返りを開く')}`);
  }
  function noteForm() {
    const note=current.own;
    paint(`<h2>今回の経験を次に活かす</h2><small>${heading(current)}</small>
      <p>${esc(current.content.goal)}</p>
      <p>自分で試して分かったことだけを書いてください。報告の全文やNaviの見立ては転記しません。Teamsの採否には影響しません。</p>
      <form data-note="1">
      ${input('result','実際にどうだった？', note?.result,300)}
      <label>次はどうしたい？<select required name="decision"><option value="">選んでください</option>${options(decisions,note?.decision)}</select></label>
      ${input('reason','そう思った理由',note?.reason,300)}
      <label><input type="checkbox" name="permission" required> この内容をNavi内に保存し、同じ案件の次の相談で参照してよい</label>
      <p>保存はこの版だけです。下書きの変更・確認の取り消し・削除で振り返りも消えます。</p>
      <div class="row">${send(note?'訂正して保存':'本人用に保存')}${button('back','戻る')}</div></form>`);
  }
  let destination;
  function review() {
    destination = v.participant;
    const c = current.content, done = current.checkedAt != null;
    const formal = c.kind === 'request';
    const receipt = (formal ? destination?.developments : destination?.agendas)?.find(r => r.draft === current.id && r.revision === current.revision);
    const canSubmit = done && (formal ? destination?.developmentVersion : destination?.agendaVersion) === 1 &&
      destination.remote === c.remote && destination.state === 'active' && destination.mode === 'auto' &&
      !destination.offline && destination.access === 'speak' && (!receipt || receipt.state === 'unknown');
    const complete = c.remote && c.goal && c.later && c.success;
    paint(`<h2>${kinds[c.kind]}</h2><small>${heading(current)}</small>
      ${current.sourceChanged ? '<p><strong>元の会話に訂正・撤回などの変更があります。</strong>下書きの本文は変えていません。必要な箇所を編集してから再確認してください。提出済みの議題は「依頼」の提出履歴で確認できます。</p>' : ''}
      <p>提出先　Negi-Teams ／ ${esc(c.remote || '未指定')}</p>
      ${Object.entries(labels).map(([key,label]) => `<strong>${label}</strong><p class="excerpt">${esc(c[key] || '未入力')}</p>`).join('')}
      <p>${formal ? (receipt ? '正式依頼　' + developmentLabels[receipt.state] + '。Teams 欄で履歴を確認できます。' :
        destination?.developmentVersion !== 1 ? '接続先の正式依頼受付を確認できません。' :
        '計画作成のみを依頼します。受付期限は最長24時間です。コード実行と支出は許可されません。') :
        receipt ? '提出履歴　' + agendaLabels[receipt.state] + '。Teams 欄で照会・取消できます。' :
        destination?.epoch && destination.agendaVersion !== 1 ? '接続先は議題受付に未対応です。' :
        '内容確認だけでは送信されません。提出には同じ案件への参加と発言権限が必要です。'}</p>
      ${canSubmit ? button(formal ? 'submitDevelopment' : 'submitAgenda', receipt ? '同じ要求IDで再送' : formal ? '正式な開発依頼へ' : '議題の提出へ',true) : ''}
      ${receipt ? '<p>下書きの編集・削除や確認の撤回では提出は取り消されません。</p>' : ''}
      ${complete ? '' : empty('案件IDと3項目を入力すると確認できます。')}
      <div class="row">${done ? button('revoke', '内容確認を取り消す') : complete ? button('review', current.sourceChanged ? '変更を踏まえて再確認する' : 'この版の内容を確認した', true) : ''}
      ${done && c.kind === 'request' ? button('compareForm','成果と照合',true) : ''}
      ${button('edit','編集')}${button('delete','下書きを削除')}${button('list','下書き一覧')}</div>
      ${reflection()}
      ${done && c.kind==='request' && !current.own ? button('note','本人用に振り返る') : ''}`);
  }
  function compareForm() {
    const reports = v.tasks.filter(t => {
      const r = t.reports[0];
      return r && !r.status && ['review','done','blocked'].includes(r.stage);
    });
    paint(`<h2>成果と希望を照らし合わせる</h2>
      <small>${heading(current)} ／ ${esc(current.content.remote)}</small>
      <p>${esc(current.content.goal)}</p>
      <p>この下書きは未提出です。同じ案件内の報告を選び、比較したい依頼か確認してください。対応関係は保存しません。</p>
      ${reports.map(t => {
        const r=t.reports[0];
        return card(`<small>依頼 #${t.id} ／ ${esc(r.label)} ／ ${date(r.at)}</small>
          <p>${esc(t.body)}</p><p class="excerpt">${esc(r.body)}</p>
          ${button('report-'+t.id+'-'+r.id,'この報告と比較')}`);
      }).join('')}
      <form data-compare="1"><label>手元の報告文（保存なし）
        <textarea name="body" required rows="5" maxlength="3000" placeholder="例　1000歩で笑顔になった。0歩で元の表情に戻らない。"></textarea>
      </label>${send('この文章と比較')}</form>
      ${button('back','下書きに戻る')}`);
  }
  function result(x) {
    const states={limit:'数値が範囲外',problem:'問題の可能性',scope:'範囲を要確認',missing:'根拠不足',mention:'言及あり',reported:'結果の記述あり',conflict:'記述が混在'};
    paint(`<h2>${esc(v.effective.name)}の見立て</h2>
      <small>${heading(current)} ／ ${esc(current.content.remote)}</small>
      <p>${esc(x.source)} · 独立検証は未確認</p>
      <p class="excerpt">${esc(x.summary)}</p>
      <strong>次に聞くなら</strong><p>${esc(x.question)}</p>
      <details><summary>照合した報告の全文</summary><p class="excerpt">${esc(x.body)}</p></details>
      <p>言葉や数値から関連箇所を探した結果です。成果物の動作や採否は判定していません。</p>
      ${x.rows.map(r => card(`<small>${r.label}</small> ${badge(states[r.state])}
        <p><strong>${esc(r.text)}</strong></p>${r.quotes.map(q=>'<p class="excerpt">「'+esc(q)+'」</p>').join('')}
        <p>${esc(r.reason)}</p>`)).join('')}
      <div class="row">${button('note','本人用に振り返る')}${button('compareForm','別の報告と比較')}${button('back','下書きに戻る')}</div>`);
  }
  async function run(action, extra = {}) {
    if (busy) return;
    busy = true;
    try {
      if (action === 'submitAgenda' || action === 'submitDevelopment') {
        const formal = action === 'submitDevelopment';
        const {remote,epoch,agent} = destination;
        const {goal,later,success} = current.content;
        if (!confirm(`Teams の ${remote} に ${agent} の発言権限で第${current.revision}版を提出しますか？
目的　${goal}
対象外　${later}
受入条件　${success}
${formal ? '正式な開発依頼です。登録済みの担当による計画作成のみ、実行予算は0です。受付は最長24時間、担当への引き渡し前まで取消できます。' : '受付は無料です。会議開始前まで取消できます。提出だけで会議や開発は始まりません。'}`)) return;
        try {
          await act(formal ? 't3Development' : 't2Agenda',{action:'submit',plan,remote,epoch,stamp:current.stamp,revision:current.revision,confirm:true});
          dialog.close();
        } finally { await show(); }
        return;
      }
      const { value } = await call('sharing', { action, plan, stamp: current?.stamp ?? null, ...extra });
      if (action === 'compare') return result(value);
      if (action === 'list') {
        paint('<h2>共有の下書き</h2>' + (value.map((d) => card(
          '<small>' + heading(d) + '</small><p>' + kinds[d.content.kind] + ' ／ ' + esc(d.content.remote || '未指定') +
          '</p><p>' + esc(d.content.goal.slice(0, 80)) + '</p>' + button('open-' + d.plan, '内容を見る')
        )).join('') || empty('保存した試作案から共有の準備を始められます。')) +
          (value.length === 20 ? button('older-' + value.at(-1).id, '以前の下書き') : '') +
          (extra.before ? button('list', '最新に戻る') : ''));
      } else if (action === 'delete') {
        tip('Navi内の下書きを削除しました。');
        dialog.close();
      } else {
        current = value;
        if (current) review();
        else edit();
      }
    } catch (err) {
      dialog.querySelector('[role=alert]').textContent = err.message;
      dialog.scrollTop = dialog.scrollHeight;
    } finally {
      busy = false;
    }
  }
  dialog.onclick = (e) => {
    e.stopPropagation();
    const a = e.target.dataset.action;
    if (!a || busy) return;
    if (a === 'review' && current?.sourceChanged) {
      if (confirm('元の会話の変更を踏まえ、表示された提出先と3項目を確認しましたか？ この操作では送信しません。'))
        return run(a, { confirm: true, sourceConfirmed: true });
      return;
    }
    if (a === 'submitAgenda' || a === 'submitDevelopment') return run(a);
    if (a === 'close') return dialog.close();
    if (a === 'compareForm') return compareForm();
    if (a.startsWith('report-')) {
      const [,task,report]=a.split('-');
      return run('compare',{source:'report',task:+task,report:+report});
    }
    if (a === 'note') return noteForm();
    if (current?.own && ['revoke','delete','forgetOutcome'].includes(a) &&
        !confirm('この版の振り返りも削除されます。続けますか？')) return;
    if (a === 'edit') return edit();
    if (a === 'back') return run('open');
    if (Object.hasOwn(labels, a)) {
      const field = dialog.querySelector('form').elements[a];
      if (!field.value || confirm('入力済みの内容を置き換えますか？')) field.value = plans.find((p) => p.id === plan)[a];
      return;
    }
    if (a.startsWith('older-')) return run('list', { before: +a.slice(6) });
    if (a.startsWith('open-')) {
      plan = +a.slice(5);
      return run('open');
    }
    if (a === 'delete' && !confirm('この下書きだけを削除しますか？')) return;
    return run(a, { confirm: true });
  };
  dialog.onsubmit = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.target.dataset.note) {
      const f = e.target.elements;
      return run('rememberOutcome',{result:f.result.value,reason:f.reason.value,decision:f.decision.value,
        confirm:true,personalOnly:f.permission.checked});
    }
    if (!e.target.dataset.compare && current?.own && !confirm('変更を保存すると振り返りも削除されます。続けますか？')) return;
    if (e.target.dataset.compare) return run('compare',{source:'manual',body:e.target.elements.body.value});
    run('save', { content: Object.fromEntries(new FormData(e.target)) });
  };
  dialog.onclose = () => dialog.remove();
  paint('読み込み中…');
  dialog.showModal();
  run(plan ? 'open' : 'list');
}

function workshop() {
  const w = v.workshop,
    latest = w.anchor;
  const renderDraft = (d) => `<form class="draft" data-op="savePlan"><h2>試作案を練る</h2>
 ${d.items.map(ideaBody).join('')}${empty(d.why.length ? 'つながり　' + d.why.join(' ／ ') : '組み合わせ方は仮説です。')}
 ${Object.entries(fields)
   .map(
     ([k, s]) =>
       '<label>' +
       s +
       '<textarea name="' +
       k +
       '" rows="2" required maxlength="600">' +
       esc(d[k]) +
       '</textarea></label>',
   )
   .join('')}
 <div class="row">${send('試作案を保存')}${v.online ? btn('この素材だけでAIに再提案を頼む', 'refine') : ''}${btn('閉じる', 'closeDraft')}</div></form>`;
  return (
    (draft ? renderDraft(draft) : '') +
    `<div class="journal-head"><small>${esc(project)} · 本人用</small><h2>アイデアをつなぐ</h2>
 <p>気になった案を一つ選び、過去の案と組み合わせて試作を考えます。本人の希望とAIの提案は別々に残ります。</p>
 <small>${v.watch ? (v.watch.drive ? 'Drive 連携　' : 'フォルダ監視中　') + (v.watch.checked ? date(v.watch.checked) + '　新着 ' + v.watch.added + '件 ／ 読込エラー ' + v.watch.errors + '件' : '初回確認中') : '履歴フォルダ未設定'} · ${v.learning ? '自動記憶オン' : '収集停止中'}</small></div>
 <small>${v.research.enabled ? '公開リリースの確認　直近7日で ' + v.research.week + ' / ' + v.research.limit + ' 回（全体）' : '端末内で調査・外部照会オフ'}</small>
 ${!query && !draft ? v.sparks.map(sparkCard).join('') : ''}
 ${!query && !draft && v.interests.length ? card('<h3>' + esc(v.effective.name) + 'が気に留めていること</h3><small>関連する進展があれば試し方を考えます。問いを閉じても元の記録は残ります。</small>' + v.interests.map((x) => '<p>' + badge(x.closed ? '休止中' : x.source) + ' <small>' + date(x.at) + '</small><br>' + esc(x.question) + '</p>' + sourceCard(x.research) + btn(x.closed ? 'また気に留める' : 'この問いを閉じる', x.closed ? 'resumeInterest' : 'closeInterest', x.id)).join('')) : ''}
 ${dotSummary(v.watch?.dot)}
 <details><summary>Gemini マイ アクティビティ連携（試験版）</summary>
 ${empty('専用ブラウザで初回ログインし、同じ端末の拡張機能に接続コードを登録します。表示された質問文をこの端末のNaviで確認し、該当する着想だけをこの案件に保存します。Geminiの回答や画面外の履歴は対象外です。')}
 ${v.activity ? empty(v.activity.checked ? '最終受信 ' + date(v.activity.checked) + '　質問 ' + v.activity.seen + '件 ／ 新着 ' + v.activity.added + '件' : 'コード発行済み・受信待ち') : ''}
 ${btn(v.activity ? 'コードを再発行' : '接続コードを発行', 'pairActivity')}${v.activity ? btn('連携を解除', 'unlinkActivity', '', 'danger') : ''}</details>
 <form data-op="search"><label>企画の素材を検索<input name="query" maxlength="120" value="${esc(query)}" placeholder="例　散歩"></label>${send('検索')}${btn('すべて', 'reset')}</form>
 ${w.hint && !base ? card(badge('試作のヒント') + '<h3>' + esc(w.hint[0]) + '</h3><p class="excerpt">' + esc(w.hint[2]) + '</p><small>' + esc(w.links[0].why.join(' ／ ')) + ' · #' + latest.id + ' と #' + w.links[0].id + '</small><div>' + btn('2案の出典と試し方を見る', 'pair', latest.id + ':' + w.links[0].id) + '</div>') : ''}
 <details><summary>＋ 発言を直接追加</summary><form data-op="collect"><div class="grid"><label>出典<select name="source">${['メモ', 'ChatGPT', 'Gemini'].map((s) => '<option>' + s + '</option>').join('')}</select></label><label>話者<select name="speaker"><option>不明</option><option>本人</option><option>AI</option></select></label></div><label>一つの案<textarea rows="3" required name="body" maxlength="360"></textarea></label>${send('案に加える')}</form></details>
 <details><summary>取り込んだ発言を見る（最新20件）</summary>${w.inbox.map((i) => card(ideaBody(i) + btn('抜粋を案にする', 'promote', i.id) + btn('発言を削除', 'removeInbox', i.id, 'danger'))).join('') || empty('該当する発言はありません。')}${w.inbox.length ? btn('この案件の取込履歴を全削除', 'clearInbox', '', 'danger') : ''}</details>
 ${base ? card('<h3>組み合わせる元の案</h3>' + ideaBody(base) + btn('選び直す', 'unpin')) : ''}
 ${!base && latest && w.links.length ? '<h3>「' + esc(latest.body.slice(0, 22)) + '」とつながる案</h3>' + w.links.map((l) => card(ideaBody(l) + empty('共通点・組み合わせ　' + l.why.join(' ／ ')) + btn('この2案を組み合わせる', 'pair', latest.id + ':' + l.id))).join('') : ''}
 ${btn('Teams共有の下書き一覧', 'sharing')}
 <details ${w.plans.length ? 'open' : ''}><summary>保存した試作案（最新30件）</summary>
 ${
   w.plans
     .map((p) =>
       card(
         '<h3>' +
           esc(p.title) +
           '</h3>' +
           Object.keys(fields)
             .slice(1)
             .map((k) => '<small>' + fields[k] + '</small><p class="excerpt">' + esc(p[k]) + '</p>')
             .join('') +
           '<details><summary>元の発言を見る</summary>' +
           ideaBody({ id: p.leftId, body: p.first, speaker: p.authorA, source: p.sourceA }) +
           (p.second
             ? ideaBody({ id: p.rightId, body: p.second, speaker: p.authorB, source: p.sourceB })
             : '') +
           '</details>' +
           btn('Teamsへの共有を準備', 'sharing', p.id) +
           btn('試作案を削除', 'dropPlan', p.id, 'danger'),
       ),
     )
     .join('') || empty('試作案を保存するとここで確認できます。')
 }</details>
 <h3>アイデア（最新50件）</h3>${w.list.map((i) => card(ideaBody(i) + '<div class="row tiny">' + (base ? (i.id === base.id ? badge('選択中') : btn('この案と組み合わせる', 'pair', base.id + ':' + i.id)) : btn('別の案と組み合わせる', 'pin', i.id) + btn('単独で試作案にする', 'pair', i.id)) + btn('案を削除', 'dropIdea', i.id, 'danger') + '</div>')).join('') || empty('「散歩しながら遊べるゲームを作りたい」のような着想を会話すると、ここに並びます。')}`
  );
}
async function workshopClick(op, id, b) {
  const w = v.workshop;
  if (op === 'pin') base = w.list.find((i) => i.id === +id);
  if (op === 'unpin') base = null;
  if (op === 'closeDraft') draft = null;
  if (op === 'pair' || op === 'refine') {
    if (
      op === 'refine' &&
      !confirm(
        '元の発言だけをOpenAIに送信して試作案を作り直します。API料金が発生し、未保存の編集は置き換わります。続けますか？',
      )
    )
      return;
    const [left, right] = op === 'refine' ? draft.items.map((i) => i.id) : id.split(':').map(Number);
    const current = project;
    b.disabled = true;
    try {
      const r = await call(op === 'pair' ? 'brief' : 'refine', { left, right, confirm: op === 'refine' });
      if (current !== project || tab !== 7) return;
      draft = r.value;
      base = null;
    } finally {
      b.disabled = false;
    }
  }
  if (op === 'promote') {
    const body = prompt(
      '発言からそのまま抜き出してください（360文字以内）',
      w.inbox.find((i) => i.id === +id).body.slice(0, 360),
    );
    if (body) return act(op, { id: +id, body });
    return;
  }
  if (['dropIdea', 'removeInbox', 'dropPlan'].includes(op)) {
    if (
      !confirm(
        'この項目と、これを元に作った案・試作案・共有の下書きを削除します。取り込み元のファイルや元の会話には影響しません。',
      )
    )
      return;
    draft = null;
    base = null;
    return act(op, { id: +id });
  }
  return show();
}

function nightly() {
  if (!v.nights.length || query) return '';
  const render = (r) => `<div class="night">
 <small>${esc(r.day.slice(0, 4))}年${esc(r.day.slice(4, 6))}月${esc(r.day.slice(6))}日 午前3時までの記録</small>
 ${r.continuity ? '<p class="thread">' + esc(r.continuity) + '</p>' : ''}
 ${r.trend ? '<p>' + esc(r.trend) + '</p>' : ''}
 ${r.stories.map((s) => '<p>' + badge(s.kind) + ' ' + esc(s.body) + '</p>').join('')}
 ${[
   ['着想', r.ideas],
   ['記憶', r.memories],
 ]
   .map(([k, items]) =>
     items.length
       ? '<details><summary>' +
         k +
         ' ' +
         items.length +
         '件</summary>' +
         items.map((x) => '<p>' + esc(x) + '</p>').join('') +
         '</details>'
       : '',
   )
   .join('')}
 </div>`;
  return card(
    '<h3>夜の振り返り</h3>' +
      render(v.nights[0]) +
      (v.nights.length > 1
        ? '<details><summary>前の振り返り</summary>' + v.nights.slice(1).map(render).join('') + '</details>'
        : ''),
  );
}
function workDraft() {
  const work = v.dailyWork;
  if (!work || query) return '';
  return card(`<h3>今日の開発</h3><p>達成 ${work.done}件　試行 ${work.tried}件　発見 ${work.found}件　確認できたコミット ${work.commits}件</p>
 <details><summary>Xの投稿案を編集</summary>
 <label>今日の下書き<textarea id="postDraft" rows="6">${esc(work.draft)}</textarea></label>
 ${empty('日誌と取得済みのGit履歴の集計だけを使用します。ここでの編集は画面を離れると消えます。自動投稿はしません。')}
 ${btn('コピーする', 'copyDraft')}</details>`);
}
function journal() {
  const j = v.journal,
    rel = j.relationship;
  const day = (d) => d.slice(0, 4) + '年' + Number(d.slice(4, 6)) + '月' + Number(d.slice(6)) + '日';
  const votes = Object.fromEntries(rel.days.map((d) => [d.day, d.style]));
  let previous = '';
  return `<div class="journal-head">
 <small>${esc(v.project)}　·　本人用</small>
 <h2>${rel.style ? esc(j.approaches[rel.style]) : '一緒に過ごした日の記録'}</h2>
 <p>${rel.style ? '行き詰まったときに大切にすることです。' : 'どう接してほしいか、出来事ごとに教えてください。'}${j.stats.days ? '　' + day(j.stats.first) + 'から ' + j.stats.days + '日分・' + j.stats.total + '件' : ''}</p>
 <details><summary>接し方の根拠を見る</summary>
 <p>直近90日で希望を伝えた5日分を見ます。同じ日は最後の希望を使い、2日以上かつ過半数で定着します。その日の希望を優先します。</p>
 ${rel.days.map((d) => '<p>' + day(d.day) + '　' + esc(j.approaches[d.style]) + '</p>').join('')}
 ${rel.days.length ? btn('接し方の学習をリセット', 'resetSupport') : ''}</details></div>
 ${workDraft()}
 ${nightly()}
 <form data-op="search"><label>日誌を検索<input name="query" type="search" maxlength="120" placeholder="例　セーブ機能" value="${esc(query)}"></label>${send('検索')} ${btn('すべて', 'reset')}</form>
 ${empty('本人の発言から拾った記録です。新しい順に最大60件を表示します。' + (v.learning ? '' : '自動記憶は停止中です。'))}
 ${
   j.entries
     .map((e) => {
       const title =
         previous === e.day
           ? ''
           : '<h3 class="day">' + (e.day === j.today ? '今日　' : '') + day(e.day) + '</h3>';
       previous = e.day;
       const active = rel.days.some((d) => d.turn === e.turn);
       return (
         title +
         card(`${badge(j.stages[e.stage])} <small>発言 #${e.turn} · ${e.version === 1 ? '自動記録' : '訂正済み'}</small>
 <p class="excerpt">${esc(e.body)}</p>
 ${active ? badge('この日の希望　' + j.approaches[votes[e.day]]) : ''}
 ${
   v.learning
     ? `<details><summary>こんなときはどう接してほしい？</summary><div class="row tiny">${Object.entries(
         j.approaches,
       )
         .map(([key, s]) => btn(s, 'support', e.turn + ':' + key))
         .join('')}</div></details>`
     : ''
 }
 <details><summary>日誌を訂正・削除</summary><form data-op="editEntry"><input type="hidden" name="id" value="${e.turn}"><input type="hidden" name="version" value="${e.version}"><label>分類<select name="stage">${options(j.stages, e.stage)}</select></label>${input('body', '記録', e.body, 160)}
 ${send('日誌を訂正')} ${btn('日誌から削除', 'removeEntry', e.turn, 'danger')}</form>
 <small>元の会話は表示用に残り、この記録への接し方の評価は消えます。</small></details>`)
       );
     })
     .join('') ||
   empty(
     query
       ? '一致する記録がありません。'
       : '「セーブ機能で詰まった」「セーブ機能の原因が分かった」など、出来事を話すとここに残ります。',
   )
 }`;
}

function memory() {
  return `<div class="row"><h2>会話からの自動記憶 · ${v.learning ? 'オン' : 'オフ'}</h2>${v.learning ? btn('停止する', 'pauseLearning') : btn('再開する', 'resumeLearning')}</div>
 ${empty('このプロジェクトだけに反映します。はっきりした好みはすぐに、控えめな反応は30日以内に2回で反映します。AIの抜粋と手入力との相違は確認待ちです。停止後も会話履歴と保存済みの記憶は残ります。')}
 ${v.traits.length ? card('<h3>会話から学んだ接し方</h3>' + v.traits.map((t) => '<p>' + esc(t.name) + '　' + esc(t.value) + '</p>').join('') + '<small>この案件の希望は全体の習慣より優先します。今日だけの指定があれば、そちらを使います。</small>') : ''}
 ${v.candidates.map((c) => card(badge('候補・' + c.origin) + ' <small>' + date(c.at) + '</small><h3>' + esc(c.name) + '</h3><p>' + esc(c.value) + '</p><div class="row">' + btn('記憶に反映', 'keep', c.id) + btn('見送る', 'dismiss', c.id) + '</div>')).join('')}
 <form data-op="search" ><label>日本語で検索<input type="search" name="query" maxlength="120" value="${esc(query)}" placeholder="例　月灯台の担当者"></label>${send('検索')} ${btn('すべて', 'reset')}</form>
 <details><summary>＋ 記憶を追加</summary><form data-op="memory"><label>分類<select name="kind">${['好み', '事実', '思い出', '目標', '約束'].map((s) => '<option>' + s + '</option>').join('')}</select></label>${input('name', '項目', '', 80)}${input('value', '内容', '', 800)}${send('覚える')}</form></details>
 ${empty('プロジェクトごとに保存します。訂正前の会話はAPIの文脈と履歴検索から除外します。「好み」はAPIを有効にすると直近3件、「目標」は最新1件が毎回送信されます。')}
 ${v.memories.map((m) => card(`${badge(m.kind)} <small>v${m.version} · ${esc(m.source)} · ${date(m.at)}</small><h3>${esc(m.name)}</h3><p>${esc(m.value)}</p>${goalControl(m)}<div class="row tiny">${btn('訂正', 'edit', m.id)}${m.version > 1 ? btn('前の値に戻す', 'restore', m.id) : ''}${btn('忘れる', 'forget', m.id, 'danger')}</div>`)).join('') || empty('該当する記憶はありません。')}`;
}
const status = {
  pending: '承認待ち',
  active: '適用中',
  replaced: '旧版',
  undone: '取消済み',
  rejected: '見送り',
  collecting: '経験を記録中',
};
function timingButtons(e) {
  const d = v.decisions;
  return (
    '<div class="row tiny">' +
    Object.entries(d.ratings)
      .map(([k, label]) =>
        btn((e.rating === k ? '✓ ' : '') + label, 'timing', e.id + ':' + k, e.rating === k ? 'primary' : ''),
      )
      .join('') +
    (e.rating ? btn('評価を戻す', 'timing', e.id + ':undo') : '') +
    '</div>'
  );
}
function timingPanel() {
  const d = v.decisions;
  const t = d.thinking;
  const idea = v.sparks.find((s) => s.state === 'open');
  return card(
    '<h3>この案件の先回り</h3>' +
      badge(d.attention.label) +
      '<p>' +
      esc(d.attention.reason) +
      '</p>' +
      '<small>声かけの条件　' +
      esc(d.reason) +
      '</small>' +
      (idea
        ? '<p>' +
          (idea.prepared ? '企画に用意しました' : '提案を届けました') +
          (idea.decision ? '　' + esc(idea.decision) : '') +
          '</p>'
        : '') +
      '<p>会話の設定　' +
      esc(d.mind.persona) +
      '</p>' +
      '<h4>考える対象と深さ</h4><p>' +
      badge(d.mind.title) +
      '　' +
      esc(d.mind.reason) +
      '</p>' +
      '<small>' +
      esc(d.mind.usage) +
      '（全案件共通）</small>' +
      (d.mind.last ? '<p>今夜の対象　' + esc(d.mind.last.label) + '</p>' : '') +
      '<h4>夜間のアイデア整理</h4><p>' +
      esc(t.status) +
      '<br><small>' +
      (t.enabled
        ? t.judge
          ? '必要時にOpenAIで判定・生成モデルで深掘り'
          : '必要時に生成モデルで深掘り'
        : '外部AIはオフ') +
      '<br>今日の外部処理　判定 ' +
      t.judged +
      ' 回 ／ 生成 ' +
      t.generated +
      ' 回</small></p>' +
      (d.today.length ? '<p>今日だけ　' + d.today.map((k) => esc(v.lessons[k])).join(' / ') + '</p>' : '') +
      d.policies
        .map(
          (a) =>
            '<p>' +
            esc(d.kinds[a.kind]) +
            '　' +
            badge(a.label) +
            '<br><small>直近の評価 ' +
            a.count +
            ' 件　早め・適切 ' +
            a.positive +
            ' ／ 控えめ希望 ' +
            a.adverse +
            '</small></p>',
        )
        .join('') +
      empty('直近30日の各6件までを参考にします。返事がないときは評価しません。提案内容の評価とは別です。') +
      (v.learning
        ? d.recent
            .map(
              (e) =>
                '<details><summary>' +
                esc(d.kinds[e.kind]) +
                '　' +
                date(e.sent ?? e.due) +
                (e.sent ? '' : ' · 準備のみ') +
                (e.rating ? '　' + esc(d.ratings[e.rating]) : '') +
                '</summary>' +
                timingButtons(e) +
                '</details>',
            )
            .join('')
        : empty('自動記憶を停止中です。')) +
      (d.policies.some((a) => a.count) ? btn('この案件のタイミング学習をリセット', 'resetTiming') : ''),
  );
}
function growth() {
  return `${timingPanel()}${wishPanel()}${continuityPanel()}${partnerPanel()}<h2>話し方と声かけ</h2>${empty('全プロジェクト共通です。30日以内に別の発言で同じ希望を2回伝えると、ここに提案が届きます。')}
 ${v.signals.map((x) => card(esc(v.lessons[x.lesson]) + '　' + badge(x.n + ' / 2'))).join('')}
 ${v.growth.map((g) => card(`${badge(status[g.status])} <small>希望 ${g.n}件 · ${date(g.at)}</small><p>${esc(v.lessons[g.lesson])}</p>${g.status === 'pending' ? btn('承認', 'approve', g.id, 'primary') + ' ' + btn('見送り', 'reject', g.id) : g.status === 'active' ? btn('取り消す', 'undo', g.id) : ''}`)).join('')}
 <h2>作業から学んだ手順</h2>${empty('このプロジェクトの別々の依頼で同じキーワードと手順を記録すると、承認後に関連する依頼で手順を表示します。自動実行はしません。')}
 ${v.practices.map((r) => card(`${badge(status[r.status])} <small>${r.n}件の依頼</small><h3>${esc(r.label)}</h3><p>${esc(r.body)}</p>${r.status === 'pending' ? btn('承認', 'acceptRule', r.id, 'primary') + ' ' + btn('見送り', 'rejectRule', r.id) : r.status === 'active' ? btn('取り消す', 'revertRule', r.id) : ''}`)).join('')}`;
}
const teamProvider = {openai:'OpenAI',gemini:'Google Gemini',anthropic:'Anthropic Claude'};
const developmentLabels = {unknown:'受付未確認',pending:'担当選択待ち',cancelling:'取消未確認',cancelled:'取消済み',expired:'期限切れ',planning:'計画担当へ引き渡し中',closed:'計画受付終了'};
const executionLabels = {'awaiting-receipt':'引き継ぎ先の受領待ち（元の端末での再開は停止中）',
  transferred:'引き継ぎ済み（次の工程は開始前）',redirected:'再指名済み（再転送待ち）',
  reconciling:'移行先の工程を照合中（再実行保留）','pending-review':'移行先の工程終了（検証・受入待ち）',waiting:'開始待ち',running:'隔離実行中',pausing:'一時停止を予約済み',resumable:'未実行の工程から再開可能',
  stopping:'停止を確認中',interrupted:'中断・再計画が必要',failed:'実行失敗','awaiting-verification':'固定検証待ち',
  verifying:'検証中',review:'確認待ち',accepted:'レビュー受入済み','verification-failed':'検証不合格',check:'Teams で要確認'};
const planningLabels = {received:'受付済み',starting:'準備中',running:'計画作成中',completed:'計画作成完了',failed:'失敗',interrupted:'中断','not-sent':'未送信','needs-reconciliation':'要照合'};
const agendaLabels = {unknown:'受付未確認',pending:'受付済み',cancelling:'取消未確認',cancelled:'取消済み',started:'会議開始済み・取消不可'};
function participantPanel() {
  const x = v.participant;
  if (!x) return '';
  const labels = { invited: '招待が届いています', active: '参加中', away: '離席中', declined: '辞退済み' };
  const writable = !x.offline && x.state === 'active' && x.access === 'speak' && x.mode === 'auto';
  let controls = x.offline && x.epoch && x.mode === 'auto' ? btn('復旧後も離席する', 't1Mode', 'pause') : '';
  if (!x.offline && x.state && x.state !== 'declined') {
    controls =
      x.mode === 'auto'
        ? btn('自動参加を休止', 't1Mode', 'pause')
        : btn('生活リズムに合わせて参加', 't1Mode', 'auto');
    if (x.state === 'invited') controls += btn('今回は辞退', 't1Mode', 'decline');
  }
  if (!x.offline && x.state === 'active' && x.mode === 'auto')
    controls += btn('チャットスペースを開く', 't1Space');
  if (writable && x.meetingVersion === 1)
    controls += btn('会議と議事録' + (x.meetingInvites ? '（招待 ' + Number(x.meetingInvites) + '件）' : ''), 't2Meeting');
  if (x.developments?.length) controls += `<details><summary>正式な開発依頼（${x.developments.length}）</summary>
    ${x.developments.map(r => card(`試作案 #${r.plan} ／ 第${r.revision}版　${developmentLabels[r.state]}
    <p>依頼ID　${esc(r.taskId || '未確認')}<br>要求ID　${esc(r.submissionId)}</p>
    ${r.expiresAt ? '<p>受付期限　' + new Date(r.expiresAt).toLocaleString() + '</p>' : ''}
    ${r.observedAt ? '<p>Teams 確認時点　' + esc(new Date(r.observedAt).toLocaleString()) + ' ／ 記録 #' + Number(r.observationVersion) + '</p>' : ''}
    <p>${r.phase ? planningLabels[r.phase] + ' ／ ' : ''}${r.progress ? '前回照会時　' + executionLabels[r.progress] :
      r.phase === 'completed' ? '実行状況は未確認です。' : '実行には別途承認が必要です。'}</p>
    ${writable && x.developmentVersion === 1 ? btn('依頼を照会','developmentStatus',r.submissionId) +
      (['pending','cancelling'].includes(r.state) ? btn('依頼を取り消す','developmentCancel',r.submissionId) : '') : ''}`)).join('')}</details>`;
  if (x.agendas?.length) controls += `<details><summary>議題の提出履歴（${x.agendas.length}）</summary>
    ${x.agendas.map(r => card(`試作案 #${r.plan} ／ 第${r.revision}版　${agendaLabels[r.state]}
    <p>要求ID　${esc(r.submissionId)}</p>
    ${r.agendaId ? '<p>議題ID　' + esc(r.agendaId) + '</p>' : ''}
    ${writable && x.agendaVersion === 1 ? btn('状態を照会','agendaStatus',r.submissionId) +
      (['pending','cancelling'].includes(r.state) ? btn('提出を取り消す','agendaCancel',r.submissionId) : '') : ''}`)).join('')}</details>`;
  const a = x.activity;
  if (a && x.epoch && x.access === 'speak') {
    controls += `<p>自律返信　${a.enabled ? '許可中' : '停止中'} ／ ${esc(a.channel)} ／ 直近24時間で ${a.used} / ${a.limit} 枠</p>`;
    if (a.pricing) {
      const { name, daily, run } = a.pricing;
      const { reserved, estimated, unknown, input, output } = a.spending;
      controls += `<p>${esc(teamProvider[a.pricing.provider])} ／ ${esc(name)}${a.pricing.effort ? ' ／ 推論量 ' + esc(a.pricing.effort) : ''}　本文上限 ${a.pricing.inputChars ?? 600}文字 ／ 推論込み出力上限 ${a.pricing.outputTokens ?? 384}トークン　1回 ${run} µUSD<br>24時間の予約 ${reserved} / ${daily} µUSD<br>報告分の概算 ${estimated} µUSD　利用量未確認 ${unknown} 件<br>入力 ${input} ・ 出力 ${output} トークン</p>
      <p class="dim">「@${esc(x.agent)} #AI 」で始まる親投稿の本文を外部に送信します。100万 µUSD = 1 米ドル。単価は設定値です。</p>`;
    }
    if (a.enabled) {
      controls += btn('自律返信を停止', 't1Activity', 'off');
      controls += `<p class="dim">${esc(writable ? a.reason : '参加中のみ返信します。')}</p>`;
    } else if (writable) controls += btn('自律返信を許可', 't1Activity', 'on');
  }
  return card(`<small>Negi-Teams　${esc(x.remote)} ／ ${esc(x.agent)}</small>
 <h3>${esc(x.offline ? '接続を確認' : labels[x.state] || '接続中')}　${x.access ? badge(x.access === 'speak' ? '発言可' : '閲覧のみ') : ''}</h3>
 <p>${esc(x.reason)}</p>${controls}
 <p class="dim">参加するとチームに在席状況が伝わります。手動の発言は送信前に確認します。</p>
 ${x.items
   .map((e) => {
     const mine = e.actor === x.agent;
     const reply = writable && !mine;
     return `<details><summary>${esc(e.topic)} ／ ${esc(e.actor)}　${date(e.at)}</summary>
 <p>${esc(e.body)}</p>
 ${e.suggestion ? `<p>ナビの下書き　${esc(e.suggestion)}</p>${e.navi === 1 ? badge('送信済み') : reply ? btn(e.navi === 0 ? '同じ内容で確認' : 'ナビの意見を確認', 't1Draft', e.event) : ''}` : ''}
 ${e.owner === 1 ? badge('本人の意向を送信済み') : reply ? `<form data-op="t1Owner" data-id="${esc(e.event)}">${input('body', '本人の意向として伝える内容', '', 1500)}${send('送信内容を確認')}</form>` : ''}
 </details>`;
   })
   .join('')}`);
}
async function replyToTeam(event, kind, body) {
  const x = v.participant;
  const e = x.items.find((i) => i.event === event);
  if (
    !e ||
    !confirm(
      x.remote +
        ' ／ ' +
        e.topic +
        ' の参加者に次の内容を送りますか？\n' +
        (kind === 'owner' ? '【本人の意向】' : '【Naviの意見】') +
        body.trim(),
    )
  )
    return;
  return act('t1Opinion', { event, kind, body, epoch: x.epoch, confirm: true });
}
function tasks() {
  return `${participantPanel()}<form data-op="queue">${input('body', 'PCが停止中でも保存できる依頼', '', 2000)}${send('受付に保存')}</form>
 ${empty('ここでは依頼の保管だけを行います。24時間未送信なら通知欄で一度お知らせします。')}
 ${v.tasks
   .map((t) =>
     card(`<small>#${t.id} · ${date(t.at)}</small> ${badge(t.label)}<p>${esc(t.body)}</p>
 ${t.reports.map((r) => '<p><small>' + date(r.at) + '　' + esc(r.label) + '</small><br>' + esc(r.body) + (r.answer ? '<br>回答　' + esc(r.answer) : '') + '</p>').join('')}
 ${t.tips.map((x) => '<p>確認手順　' + esc(x) + '</p>').join('')}
 <details><summary>振り返りを記録</summary><form data-op="reflect" data-id="${t.id}">${input('label', 'キーワード（2文字以上）', '', 40)}${input('body', '次回の確認手順', '', 500)}${send('記録')}</form></details>
 <details><summary>Task3の状態を手動で関連付ける</summary><form data-op="snapshot" data-id="${t.id}"><label>この依頼の状態JSONのみ（対応関係は手動確認）<textarea name="data" required></textarea></label>${send('読み取る')}</form></details><br>${btn('一覧から閉じる', 'archive', t.id)}`),
   )
   .join('')}`;
}
let pairing = null;
const delivery = {
  accepted: '通知サービス受付済み',
  sending: '送信中',
  unknown: '到達不明・重複防止のため再送なし',
  retry: '再試行待ち',
  failed: '送信失敗',
};
let phoneQR;
function phonePanel() {
  const f = v.phone;
  if (!f) return '';
  const show = phoneQR?.project === project && phoneQR.expires === f.expires && phoneQR.until > Date.now();
  return card(
    '<h3>スマホで話す</h3>' +
      badge(f.expires ? '接続中 · ' + date(f.expires) + ' まで' : '未接続') +
      '<p>' +
      esc(f.origin) +
      (f.monitor ? '<br>進捗ログ　' + esc(f.monitor) : '') +
      '<br>' +
      esc(f.target ? '開発依頼先　Negi-Teams / ' + f.target : '開発依頼の送信はオフ') +
      '</p>' +
      empty(
        'この案件の提案・会話・依頼にアクセスできます。自分の端末だけで読み取ってください。接続は1台、30日間です。',
      ) +
      (show
        ? '<div class="pairbox"><div id="phoneQR"></div>5分間・1回限り。再接続すると前の端末は無効になります。</div>'
        : btn('会話用QRを作る', 'phonePair')) +
      (show || f.expires ? btn('会話接続を解除', 'phoneRemove', '', 'danger') : ''),
  );
}
function mobilePanel() {
  const m = v.mobile;
  if (!m) return '';
  if (m.mode === 'other')
    return empty('スマホ通知は別の案件に接続しています。変更するには接続した案件で解除してください。');
  const off = m.mode === 'off',
    active = m.mode === 'on';
  const remove = btn('接続解除', 'mobileRemove', '', 'danger');
  if (m.mode === 'changed') return card('通知先のサーバーが変わったため停止しました。' + remove);
  const paused = m.paused;
  const heading = off ? '未設定' : active ? (paused ? '休止中' : '接続中') : '設定中';
  const setup = pairing && pairing.project === project;
  const schedule = (a) =>
    esc(a.time) + '<small>' + (a.learned ? ' 推定・' + a.days + '日分' : ' 設定時刻') + '</small>';
  const field = (name, caption, min, max) =>
    `<label>${caption}<input type="number" name="${name}" min="${min}" max="${max}" required value="${m[name]}"></label>`;
  return `<article class="card mobile">
 <div class="row">${badge('Android · ' + heading)} <small>${esc(m.host)}</small></div>
 <h3>スマホへの声かけ</h3>
 ${!active ? '<p>「' + esc(project) + '」専用です。Androidに <a href="https://ntfy.sh/" target="_blank" rel="noreferrer">ntfy</a> を入れ、通知を許可してください。Naviの画面を閉じても受け取れます。</p>' : ''}
 ${!active ? empty('通知先にはランダムな購読名、定型の日本語メッセージ、送信時刻が伝わります。公開サーバーでは購読名を知る人も読み書きできます。QRコードは共有しないでください。') : ''}
 ${off ? btn('専用QRコードを作る', 'mobileCreate', '', 'primary') : ''}
 ${setup ? '<div class="pairbox"><div id="qr"></div><p>Androidのカメラで読み取り、ntfyで開いてください。</p><details><summary>手動で登録する</summary><p>サーバー　https://' + esc(m.host) + '</p><code>' + esc(pairing.topic) + '</code></details>' + btn('QRを隠す', 'hidePair') + '</div>' : !off ? btn('接続用QRを表示', 'mobilePair') : ''}
 ${!off ? '<div class="row tiny">' + btn('テストを送る', 'mobileTest') + (!active && m.tested ? btn('受信できた・通知を開始', 'mobileEnable', '', 'primary') : '') + '</div>' : ''}
 ${
   active
     ? `<p>${esc(m.hold || '通知できる時間です。作業の区切りを待っています。')}</p>
 <div class="slots"><div>始める頃<strong>${schedule(m.morning)}</strong></div><div>ひと区切り<strong>${schedule(m.evening)}</strong></div></div>
 ${empty((m.weekend ? '週末' : '平日') + ' · ' + v.profile.zone + ' · 自発通知は1日最大' + Math.min(v.profile.daily, m.limitDaily) + '件。通知間隔は最低2時間です。')}
 ${m.state ? empty(date(m.state.at) + '　' + delivery[m.state.state] + (m.state.next ? '　次回 ' + date(m.state.next) : '')) : ''}
 <div class="row tiny">${paused ? btn('今から再開', 'mobileSnooze', 0) + empty(date(m.pausedUntil) + ' まで休止') : btn('24時間休む', 'mobileSnooze', 24)}</div>`
     : ''
 }
 ${
   !off
     ? `<details><summary>生活リズムと上限</summary>
 <form data-op="mobileSettings"><label><input name="adaptive" type="checkbox" ${m.adaptive ? 'checked' : ''}>普段の時刻に合わせる</label>
 ${empty('過去28日の会話と連携したGitの時刻から平日・週末別に推定します。4日未満、ばらつきが大きい時、推定オフの場合は以下を使います。')}
 <div class="grid">${field('startHour', '開始時刻（5〜15時）', 5, 15)}${field('endHour', '終了時刻（16〜23時）', 16, 23)}</div>
 ${field('limitDaily', '1日の自発通知上限（1〜4件）', 1, 4)}${send('ペースを保存')}</form></details>
 ${empty('予約は上限の対象外です。集中中・静かな時間・休止中は自動送信しません。テストはボタンを押した時にだけ即時送信します。')}${remove}`
     : ''
 }
 </article>`;
}
function drawPair() {
  if ($('phoneQR') && phoneQR) {
    const code = qrcode(0, 'M');
    code.addData(phoneQR.url);
    code.make();
    $('phoneQR').innerHTML = code.createSvgTag({ cellSize: 5, margin: 20, scalable: true });
  }
  const el = $('qr');
  if (!el || !pairing) return;
  const code = qrcode(0, 'M');
  code.addData(pairing.url);
  code.make();
  el.innerHTML = code.createSvgTag({ cellSize: 5, margin: 20, scalable: true });
}

function events() {
  return `${phonePanel()}${mobilePanel()}<form data-op="remind">${input('body', 'リマインダー', '', 500)}<label>何分後<input type="number" min="1" max="525600" value="10" name="minutes" required></label>${send('予約')}</form>${empty('集中中と静かな時間は、予約も含めて後でお知らせします。スマホには予約本文を載せず、予定の時刻にお知らせします。')}
 ${v.events.map((e) => (e.origin === 'spark' ? (v.wishes.find((w) => w.event === e.id) ? wishCard(v.wishes.find((w) => w.event === e.id)) : sparkCard(v.sparks.find((s) => s.id === e.id))) : card(badge(e.stale ? '期限切れの記録' : e.sent ? '未読' : e.reason || '予約中') + ' <small>' + date(e.sent ?? e.due) + '</small><p>' + esc(e.body) + '</p>' + btn(e.sent ? '既読にする' : '取り消す', e.sent ? 'read' : 'cancel', e.id)))).join('')}`;
}
function profile() {
  const p = v.profile;
  const n = (k, s, max, min = 0) =>
    `<label>${s}<input type="number" name="${k}" min="${min}" max="${max}" value="${p[k]}" required></label>`;
  return `<form data-op="expression"><h2>この案件での感情表現</h2><select name="level">${options(v.workshop.energy, v.workshop.level)}</select>${send('表現を変更')}</form><form data-op="profile"><h2>基本の人格</h2>${empty('基本設定は全体で共有します。「記憶」で案件ごとの接し方を確認できます。基本設定に、承認済みの全体の習慣、案件の希望、今日だけの指定の順で反映します。通知間隔は長い方を守ります。')}
 <div class="grid">${input('name', 'ナビの名前', p.name, 30)}${input('first', '一人称', p.first, 12)}
 <label>あなたの呼び名<input name="owner" maxlength="30" value="${esc(p.owner)}"></label>
 <label>口調<select name="tone">${options({ casual: '親しみやすく', polite: '丁寧に' }, p.tone)}</select></label></div>
 <label>答え方<select name="style">${options({ normal: '標準', brief: '短く', steps: '手順で' }, p.style)}</select></label>
 <label>大切にすること<textarea name="character" rows="3" maxlength="500" required>${esc(p.character)}</textarea></label>
 <h3>声かけのルール</h3><label><input type="checkbox" name="proactive" ${p.proactive ? 'checked' : ''}> 自発的な声かけを許可（予約は別）</label>
 ${input('zone', 'タイムゾーン', p.zone, 64)}<div class="grid">${n('quietStart', '静かな時間の開始（時）', 23)}${n('quietEnd', '終了（時）', 23)}${n('cooldown', '通知間隔（分）', 1440)}${n('daily', '1日の通知上限', 30, 1)}</div>
 ${send('設定を保存')}</form>`;
}
async function show(poll = false) {
  const ticket = ++seq;
  const state = await call('view', { query: tab === 1 || tab === 6 || tab === 7 ? query : '' });
  if (ticket !== seq) return;
  const unread = state.events.filter((e) => e.sent && !e.stale).length;
  const mark = JSON.stringify([
    state.events,
    state.mobile,
    state.phone,
    state.decisions,
    state.turns[0]?.id,
    state.turnVersion,
    phoneQR && phoneQR.until > Date.now(),
    state.sparks,
    state.interests,
    state.values,
    state.wishes,
    state.continuity,
    state.research,
    state.partner,
    state.commitments,
    state.nights,
    state.activity,
    state.tasks,
    state.participant,
    state.focus > Date.now(),
  ]);
  if (poll && stamp === mark) return;
  if (poll && $('content').contains(document.activeElement)) return;
  stamp = mark;
  v = state;
  const focus = v.focus > Date.now();
  $('focus').textContent = focus ? '集中を解除' : '30分集中';
  $('status').textContent = v.online || v.gemini ? '● API利用可' : '● ローカルで稼働中';
  $('status').textContent += v.learning ? ' · 自動記憶オン' : ' · 自動記憶オフ';
  $('nav').innerHTML = names
    .map(
      (s, i) =>
        `<button data-tab="${i}" class="${tab === i ? 'sel' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${icons[i]}"/></svg>${s}${i === 1 && v.candidates.length ? ' ' + v.candidates.length : ''}${i === 4 && unread ? ' ' + unread : ''}</button>`,
    )
    .join('');
  $('title').textContent = tab ? names[tab] : v.effective.name + ' と話す';
  projectList = [...new Set([...projectList, ...v.projects, project])];
  $('project').innerHTML =
    projectList
      .map((s, i) => `<option value="${i}" ${s === project ? 'selected' : ''}>${esc(s)}</option>`)
      .join('') + '<option value="new">＋ 新規</option>';
  $('aiLabel').hidden = !v.online && !v.gemini;
  $('engineLabel').hidden = !v.online && !v.gemini;
  const engines = {
    ...(v.online ? { api: 'OpenAI API', 'auto-api': 'おまかせ（OpenAI）' } : {}),
    ...(v.gemini ? { gemini: 'Gemini API', 'auto-gemini': 'おまかせ（Gemini）' } : {}),
  };
  const priorEngine = $('engine').value;
  $('engine').innerHTML = options(engines, priorEngine);
  if (priorEngine !== $('engine').value) $('engine').onchange();
  showDialogue();
  $('shareLabel').hidden = !$('ai').checked;
  $('composer').hidden = tab !== 0;
  if (poll && ((tab !== 4 && tab !== 3) || $('content').querySelector('details[open]'))) return;
  $('content').innerHTML = [chat, memory, growth, tasks, events, profile, journal, workshop][tab]();
  drawPair();
  $('content').scrollTop = tab === 0 ? $('content').scrollHeight : 0;
}
const failure = (e) => tip(e.message || '通信を確認してください。');
async function act(op, args = {}) {
  const { value } = await call(op, args);
  tip(typeof value === 'string' ? value : '');
  await show();
}
$('project').onchange = () => {
  const x = $('project').value;
  const name = x === 'new' ? prompt('プロジェクト名（60文字以内）')?.trim() : projectList[Number(x)];
  if (name && name.length <= 60) {
    $('content').replaceChildren();
    pairing = null;
    project = name;
    draft = null;
    base = null;
    stamp = '';
    query = '';
    $('ai').checked = false;
    $('composer').reset();
    tip('');
  }
  show().catch(failure);
};
$('focus').onclick = () => act('focus', { minutes: v.focus > Date.now() ? 0 : 30 }).catch(failure);
const automatic = () => $('engine').value.startsWith('auto-');
function showDialogue() {
  const u = v.dialogue;
  $('extendedLabel').hidden = !$('ai').checked || !v.learning || !['api','auto-api'].includes($('engine').value);
  if ($('extendedLabel').hidden) $('extended').checked = false;
  $('dialogueUsage').hidden = !automatic();
  $('dialogueUsage').textContent =
    u.label + '　報告あり ' + u.reported + ' 件（入力 ' + u.input + ' ・出力 ' + u.output + ' トークン）';
  $('shareText').textContent = automatic()
    ? '関連記憶2件・日誌1件・ナビの希望1件までと学んだ接し方も送る'
    : '関連する日誌1件と学んだ接し方もAPIに送る';
}
$('engine').onchange = () => {
  showDialogue();
  $('ai').checked = false;
  $('shareDiary').checked = false;
  $('shareLabel').hidden = true;
  showDialogue();
};
$('ai').onchange = () => {
  if (
    $('ai').checked &&
    !confirm(
      (automatic()
        ? '必要なときに入力・人格・同じ案件のおまかせ会話（同じAPIの直近2往復まで）を'
        : '入力、人格、同じ案件の直近の好み3件と目標1件・関連する記憶と手順・同じAPIの直近4往復を') +
        ($('engine').value.endsWith('gemini') ? 'Gemini API' : 'OpenAI API') +
        'に送ります。API料金が発生します。自動記憶オンで案も記録します。続けますか？',
    )
  )
    $('ai').checked = false;
  $('shareDiary').checked = false;
  $('shareLabel').hidden = !$('ai').checked;
  showDialogue();
};
async function reviewContext(data) {
  const { token, history, stats, cap } = await call('contextPreview', data);
  const dialog = document.createElement('dialog');
  dialog.className = 'sharing';
  dialog.setAttribute('aria-label', 'OpenAI に送る会話履歴の確認');
  dialog.innerHTML = `<h2>今回の会話履歴を確認</h2>
    <p>${esc(project)} ／ OpenAI ／ ${data.auto ? 'おまかせ' : '手動'}</p>
    <p>直近30分から${stats.recent}件、それ以前から${stats.older}件。過去30日以内の履歴を通常の履歴に代えて送ります。推論を含む出力上限は${cap}トークンです。追加の料金が発生する場合があります。</p>
    ${stats.excluded.capacity || stats.excluded.unsafe ? '<p role="alert">容量または共有範囲のため除外した発言があります。必要な訂正が含まれているか確認してください。</p>' : ''}
    <p>通常の人格・記憶の設定も適用します。日誌の共有は${data.shareDiary ? 'オン' : 'オフ'}です。${data.auto ? '端末内で対応できる場合は送信しません。' : ''}</p>
    ${history.map((h, i) => `<div class="excerpt">#${stats.sources[i]} あなた　${esc(h.user)}${h.answer ? '\nナビ　' + esc(h.answer) : ''}</div>`).join('') || '<p>対象の履歴はありません。</p>'}
    <strong>今回の入力</strong><p class="excerpt">${esc(data.text)}</p>
    <div class="row"><button type="button">戻る</button><button type="button" class="primary">この内容で続ける</button></div>`;
  document.body.append(dialog);
  return new Promise((resolve) => {
    const timer = setTimeout(() => dialog.close(), 120000);
    dialog.onclose = () => {
      clearTimeout(timer);
      dialog.remove();
      resolve(dialog.returnValue === 'send' ? token : null);
    };
    dialog.querySelector('button').onclick = () => dialog.close();
    dialog.querySelector('.primary').onclick = () => dialog.close('send');
    dialog.showModal();
  });
}
$('composer').onkeydown = (e) => {
  if (!e.isComposing && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || !v) return;
  const { tab: i, op, id } = b.dataset;
  try {
    if (op === 'revisionResults') return await chooseRevision(+id);
    if (op === 'revision') return openRevision(v.turns.find(t => t.id === +id));
    if (op === 'sharing') return sharing(+id);
    if (op === 'developmentCancel' || op === 'developmentStatus') {
      const cancel = op === 'developmentCancel';
      if (cancel && !confirm('この正式依頼を取り消しますか？ 担当への引き渡し後は取り消せません。')) return;
      try {
        await act('t3Development',{action:cancel?'cancel':'status',epoch:v.participant.epoch,submissionId:id,confirm:cancel});
      } finally { await show(); }
      return;
    }
    if (op === 'agendaCancel' || op === 'agendaStatus') {
      const cancel = op === 'agendaCancel';
      if (cancel && !confirm('この議題の提出を取り消しますか？ 会議開始後は取り消せません。')) return;
      try {
        await act('t2Agenda',{action:cancel?'cancel':'status',epoch:v.participant.epoch,submissionId:id,confirm:cancel});
      } finally { await show(); }
      return;
    }
    if (op === 'ownerReview') return openMeetings(v.participant,call,v.participant.consultation.agendaId);
    if (op === 'ownerLater') return await act('t2Meeting',{action:'later',epoch:v.participant.epoch,questionId:v.participant.consultation.questionId});
    if (op === 't2Meeting') return openMeetings(v.participant, call);
    if (op === 't1Space') return openSpace(v.participant, call);
    if (op === 't1Activity') {
      const { epoch, remote, agent, activity: { channel, limit, pricing } } = v.participant;
      const enabled = id === 'on';
      const details = pricing
        ? `「@${agent} #AI 」で始まる親投稿の本文（最大${pricing.inputChars ?? 600}文字）とナビの口調・価値観の分類を ${teamProvider[pricing.provider]}（${pricing.name}${pricing.effort ? ' ／ 推論量 ' + pricing.effort : ''}）に送信し、個別確認なしで回答を投稿します。推論込み出力上限は${pricing.outputTokens ?? 384}トークン、入力／出力の設定単価は千トークンあたり ${pricing.inputRate}／${pricing.outputRate} µUSD、1回の予約は ${pricing.run} µUSD、24時間の上限は ${pricing.daily} µUSD です。実際の請求額は異なる場合があります。`
        : '最近の関心に合う投稿やナビ宛ての投稿に、ナビの口調や価値観を反映して個別確認なしで返信します。関心が相手に伝わることがあります。無課金です。';
      if (enabled && !confirm(`${remote} の ${channel} で24時間に最大${limit}回。
${details}
許可しますか？`)) return;
      return await act(op, { epoch, channel, limit, pricing, enabled, confirm: enabled });
    }
    if (op === 't1Mode') {
      if (id === 'decline' && !confirm('辞退後は新しい招待が必要です。辞退しますか？')) return;
      return await act(op, { epoch: v.participant.epoch, mode: id });
    }
    if (op === 't1Draft')
      return await replyToTeam(id, 'navi', v.participant.items.find((i) => i.event === id).suggestion);
    if (i !== undefined) {
      pairing = null;
      tab = Number(i);
      query = '';
      tip('');
      return await show();
    }
    if (!op) return;
    if (op === 'observeExperiment') {
      const [event, key, latest, result] = id.split(':');
      return await act(op, { id: +event, key, latest: +latest, result });
    }
    if (op === 'removeTrial') {
      const [event, latest, trial] = id.split(':').map(Number);
      if (confirm('この試行記録を削除して見立てを更新しますか？'))
        return await act(op, { id: event, latest, trial });
      return;
    }
    if (op === 'copyDraft') {
      await navigator.clipboard.writeText($('postDraft').value);
      return tip('下書きをコピーしました。');
    }
    if (op === 'hidePair') {
      pairing = null;
      return await show();
    }
    if (op === 'phonePair' || op === 'phoneRemove') {
      const p = project;
      const { value } = await call(op);
      phoneQR =
        op === 'phonePair'
          ? { project: p, url: value.url, expires: v.phone?.expires, until: Date.now() + 300000 }
          : null;
      return await show();
    }
    if (op.startsWith('mobile')) {
      if (op === 'mobileRemove' && !confirm('接続を解除して、この購読名への通知を止めますか？')) return;
      const current = project;
      b.disabled = true;
      try {
        const { value } = await call(op, { hours: Number(id) });
        if (current !== project || tab !== 4) return;
        if (op === 'mobilePair' || op === 'mobileCreate') pairing = { ...value, project };
        if (op === 'mobileEnable' || op === 'mobileRemove') pairing = null;
        tip(typeof value === 'string' ? value : '');
        return await show();
      } finally {
        b.disabled = false;
      }
    }
    if (op === 'evaluate' || op === 'goalState') {
      const [item, version, key] = id.split(':');
      return await act(op, {
        id: +item,
        version: +version,
        ...(op === 'evaluate' ? { result: key } : { state: key }),
      });
    }
    if (op === 'setWish') {
      const [root, key, state] = id.split(':');
      return await act(op, { id: Number(root), key, state });
    }
    if (op === 'closeInterest' || op === 'resumeInterest') return await act(op, { id: +id });
    if (op === 'sparkSave') {
      await act(op, { id: +id });
      tab = 7;
      query = '';
      return await show();
    }
    if (op === 'sparkDraft') {
      const s = v.sparks.find((s) => s.id === +id);
      draft = {
        ...s,
        items: [{ id: s.seed, source: s.source, speaker: '本人', body: s.body }],
        why: s.reason.map((r) => r.why),
      };
      return await show();
    }
    if (op === 'pairActivity') {
      if (!confirm('「' + project + '」の取込専用コードを発行します。前のコードは失効します。')) return;
      const r = await call(op);
      prompt('Naviの拡張機能にだけコピーしてください。', r.value);
      return await show();
    }
    if (op === 'clearInbox') {
      if (
        !confirm(
          '検索条件に関係なくこの案件の全取込履歴と紐づく案・試作案・共有の下書きを削除します。元ファイルは残ります。',
        )
      )
        return;
      draft = null;
      base = null;
      return await act(op);
    }
    if (
      [
        'pin',
        'unpin',
        'pair',
        'closeDraft',
        'refine',
        'promote',
        'dropIdea',
        'removeInbox',
        'dropPlan',
      ].includes(op)
    )
      return await workshopClick(op, id, b);
    if (
      op === 'pauseLearning' &&
      v.candidates.length &&
      !confirm('確認待ちの候補を削除し、自動記憶を停止しますか？')
    )
      return;
    if (op === 'example') {
      $('composer').elements.text.value = id;
      $('composer').elements.text.focus();
      return;
    }
    if (op === 'reset') {
      query = '';
      return await show();
    }
    if (op === 'timing') {
      const [event, rating] = id.split(':');
      return await act(op, { id: +event, rating });
    }
    if (op === 'resetTiming') {
      if (confirm('この案件のタイミング評価だけをすべて消しますか？')) return await act(op, {});
      return;
    }
    if (op === 'support') {
      const [turn, style] = id.split(':');
      return await act(op, { id: +turn, style });
    }
    if (op === 'resetSupport' && !confirm('このプロジェクトで学んだ接し方をリセットしますか？')) return;
    if (op === 'removeEntry') {
      if (!confirm('日誌と対応する接し方の評価を削除します。元の会話の表示は残ります。')) return;
      return await act(op, { id: +id, version: v.journal.entries.find((x) => x.turn === +id).version });
    }
    if (op === 'feedback') {
      const [turn, lesson] = id.split(':');
      return await act(op, { id: +turn, lesson });
    }
    if (['edit', 'restore', 'forget'].includes(op)) {
      const m = v.memories.find((x) => x.id === +id);
      if (op === 'edit') {
        const value = prompt(m.name, m.value);
        if (!value || value === m.value) return;
        return await act('memory', { name: m.name, kind: m.kind, version: m.version, value });
      }
      if (
        op === 'forget' &&
        !confirm(
          'この記憶の全版と、このプロジェクトの全会話・会話由来の企画と試作案・日誌・接し方の評価・確認待ちの記憶候補・会話に紐づく評価を削除します。承認済みの習慣、依頼や通知は残ります。',
        )
      )
        return;
      return await act(op, { id: +id, version: m.version });
    }
    if (
      op === 'clear' &&
      !confirm(
        'このプロジェクトの全会話・会話由来の企画と試作案・日誌・接し方の評価・確認待ちの記憶候補・紐づく評価を消します。記憶や承認済みの習慣は残ります。',
      )
    )
      return;
    await act(op, { id: +id });
  } catch (err) {
    failure(err);
  }
});
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target,
    d = Object.fromEntries(new FormData(f)),
    op = f.dataset.op;
  const button = f.querySelector('button.primary');
  if (button.disabled) return;
  button.disabled = true;
  tip('');
  try {
    if (op === 't1Owner') return await replyToTeam(f.dataset.id, 'owner', d.body);
    if (op === 'recordTrial')
      return await act(op, {
        id: +f.dataset.event,
        latest: +f.dataset.latest,
        detail: d.detail,
        result: d.result,
      });
    if (op === 'mobileSettings')
      return await act(op, {
        adaptive: !!d.adaptive,
        startHour: +d.startHour,
        endHour: +d.endHour,
        limitDaily: +d.limitDaily,
      });
    if (f.id === 'composer') {
      if (sending) return;
      sending = true;
      const current = project;
      $('project').disabled = true;
      button.textContent = '応答中…';
      const data = {
        text: d.text,
        ai: $('ai').checked,
        auto: automatic(),
        engine: $('engine').value.replace(/^auto-/, ''),
        shareDiary: $('ai').checked && $('shareDiary').checked,
        extended: $('ai').checked && $('extended').checked,
      };
      $('extended').checked = false;
      let r = await call('chat', data.extended ? { ...data, prepare: true } : data);
      if (r.needsContext) {
        const unchanged = () =>
          current === project && f.elements.text.value === d.text && $('ai').checked &&
          data.auto === automatic() && data.shareDiary === $('shareDiary').checked &&
          $('engine').value.endsWith('api');
        if (!unchanged()) return;
        data.contextToken = await reviewContext(data);
        if (!data.contextToken || !unchanged()) return;
        r = await call('chat', data);
      }
      if (!r.id) tip(r.answer);
      else if (automatic()) tip([r.route || 'ローカル', ...(r.changes || [])].join(' ／ '));
      else if (r.changes?.length) tip('記憶　' + r.changes.join(' ／ '));
      if (project === current && f.elements.text.value === d.text) f.elements.text.value = '';
      return await show();
    }
    if (op === 'collect') {
      query = '';
      return await act(op, { items: [d] });
    }
    if (op === 'savePlan') {
      const [left, right] = draft.items.map((i) => i.id);
      await call(op, { left, right, ...d });
      draft = null;
      tip('試作案を保存しました。');
      return await show();
    }
    if (op === 'search') {
      query = d.query.trim();
      return await show();
    }
    if (op === 'editEntry') return await act(op, { ...d, id: +d.id, version: +d.version });
    if (op === 'profile') {
      for (const k of ['quietStart', 'quietEnd', 'cooldown', 'daily']) d[k] = Number(d[k]);
      d.proactive = !!d.proactive;
      await act(op, { profile: d });
      tip('保存しました。');
      return;
    }
    if (op === 'memory') {
      d.version = 0;
      query = '';
    }
    if (op === 'queue') d.nonce = f.dataset.nonce ??= crypto.randomUUID();
    if (op === 'remind') d.minutes = Number(d.minutes);
    if (op === 'snapshot') d.data = JSON.parse(d.data);
    if (f.dataset.id) d.id = +f.dataset.id;
    await act(op, d);
    if (op === 'reflect') tip('振り返りを記録しました。成長で確認できます。');
  } catch (err) {
    failure(err);
  } finally {
    button.disabled = false;
    if (f.id === 'composer') {
      sending = false;
      $('project').disabled = false;
      button.textContent = '送信 ↑';
    }
  }
});
$('source').hidden = !(
  await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Navi': '1' },
    body: JSON.stringify({ op: 'package', project }),
  }).then((r) => r.json())
).available;
await show().catch(failure);
setInterval(() => {
  if (!document.hidden && !sending) show(true).catch(failure);
}, 7000);
