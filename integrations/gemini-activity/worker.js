const source = 'https://myactivity.google.com/product/gemini';
const endpoint = 'http://127.0.0.1:4791/gemini-activity';
const schedule = 'navi-gemini';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let working = false;

const local = chrome.storage.local;
const status = (state) => local.set({ state, time: Date.now() });

async function post(key, data) {
  const r = await fetch(endpoint, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Activity-Key': key },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw Error('pair');
  return r.json();
}
// This runs only on the explicitly selected product page in a temporary tab.
function readVisible() {
  if (location.origin !== 'https://myactivity.google.com' || location.pathname !== '/product/gemini')
    return [];
  const output = new Set();
  for (const node of document.querySelectorAll('c-wiz .QTGV3c')) {
    const card = node.closest('c-wiz');
    if (!card?.querySelector('.H3Q9vf.XTnvW') || !node.getClientRects().length) continue;
    const text = node.innerText
      .trim()
      .replace(/^(?:Prompted\s+|プロンプト[：:]\s*|質問[：:]\s*)/i, '')
      .trim();
    if (!text || text.length > 32000 || /(?:…|\.{3})$/.test(text)) continue;
    output.add(text);
    if (output.size === 60) break;
  }
  return Array.from(output);
}
async function sync() {
  const { key } = await local.get('key');
  if (!key || working) return;
  working = true;
  const current = async () => key === (await local.get('key')).key;
  let tab;
  try {
    await status('確認中');
    const ready = await post(key, { probe: true });
    if (ready.paused) return await status('Navi の自動記憶が停止中です。');
    if (!ready.ready || !(await current())) return;
    tab = await chrome.tabs.create({ url: source, active: false });
    let rows = [],
      loaded = false;
    for (let i = 0; i < 16; i++) {
      await pause(850);
      if (!(await current())) return;
      const page = await chrome.tabs.get(tab.id);
      if (page.status !== 'complete') continue;
      if (page.url !== source && !page.url?.startsWith(source + '?')) break;
      loaded = true;
      const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readVisible });
      if (!result?.result?.length) continue;
      if (rows.length === result.result.length) {
        rows = result.result;
        break;
      }
      rows = result.result;
    }
    if (!(await current())) return;
    if (!rows.length)
      return await status(
        loaded
          ? '質問を確認できません。履歴設定・表示形式を確認してください。'
          : 'ログイン・再認証・接続状態を確認してください。',
      );
    // Keep a poll atomic even when a page contains very long questions.
    let used = 0;
    const prompts = rows.filter((row) => {
      const bytes = new TextEncoder().encode(JSON.stringify(row)).length + 1;
      if (used + bytes > 510000) return false;
      used += bytes;
      return true;
    });
    const { added, paused } = await post(key, { prompts });
    if (!(await current())) return;
    if (paused) return await status('自動記憶が停止中です。');
    await status(
      '質問 ' +
        prompts.length +
        '件、新着 ' +
        added +
        '件' +
        (prompts.length === rows.length ? '' : '（容量制限あり）'),
    );
  } catch (e) {
    if (await current())
      await status(
        e.message === 'pair'
          ? 'Naviで接続コードを再確認してください。'
          : 'Naviの起動、ログイン、ブラウザの権限を確認してください。',
      );
  } finally {
    working = false;
    if (tab)
      try {
        const page = await chrome.tabs.get(tab.id);
        // Do not close a tab the user has taken over.
        if (!page.active && (page.url === source || page.url?.startsWith(source + '?')))
          await chrome.tabs.remove(tab.id);
      } catch {}
  }
}
async function start() {
  if (!(await local.get('key')).key) return;
  if (!(await chrome.alarms.get(schedule))) await chrome.alarms.create(schedule, { periodInMinutes: 30 });
  await sync();
}
chrome.runtime.onStartup.addListener(start);
chrome.runtime.onInstalled.addListener(start);
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === schedule) void sync();
});
chrome.runtime.onMessage.addListener((m, sender, done) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return;
  (async () => {
    if (m.op === 'stop') {
      await local.remove('key');
      await chrome.alarms.clear(schedule);
      await status('自動確認を停止しました。');
    } else if (m.op === 'start' && /^[0-9a-f]{64}$/.test(m.key)) {
      await local.set({ key: m.key });
      await start();
    } else if (m.op === 'check') await sync();
  })().then(
    () => done(true),
    () => done(false),
  );
  return true;
});
