const el = (id) => document.getElementById(id);
async function update() {
  const { key, state, time } = await chrome.storage.local.get(['key', 'state', 'time']);
  el('state').textContent =
    (key ? '有効　' : '停止中　') +
    (state || '') +
    (time ? '　' + new Date(time).toLocaleString('ja-JP') : '');
  el('check').disabled = !key;
  el('stop').disabled = !key;
}
chrome.storage.onChanged.addListener(update);
for (const op of ['start', 'check', 'stop'])
  el(op).onclick = async () => {
    const key = el('key').value.trim();
    if (op === 'start' && !/^[0-9a-f]{64}$/.test(key)) {
      el('state').textContent = '接続コードを確認してください。';
      return;
    }
    el('key').value = '';
    await chrome.runtime.sendMessage({ op, key });
    await update();
  };
update();
