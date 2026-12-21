import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from '../src/core.ts';
import { Mobile, relay } from '../src/mobile.ts';
import { rhythm } from '../src/rhythm.ts';
import { receiveActivity, pairActivity } from '../src/activity.ts';

const p = '非公開の開発案件',
  minute = 60000,
  h = 60 * minute,
  day = 24 * h;
const monday = Date.parse('2026-05-11T09:00:00+09:00');
function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'navi-mobile-')),
    file = join(dir, 'db.sqlite');
  let time = monday - day;
  const clock = () => time,
    n = new Navi(file, clock);
  t.after(() => {
    n.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const set = (v: number) => (time = v);
  const sent: { topic: string; body: string; seq: string }[] = [];
  const codes: number[] = [];
  const target = {
    host: 'mock.invalid',
    send: async (topic: string, body: string, seq: string) => {
      sent.push({ topic, body, seq });
      const code = codes.shift() ?? 200;
      if (!code) throw Error('timeout');
      return code;
    },
  };
  const mobile = new Mobile(n, target);
  const cmd = (op: string, data = {}) => mobile.command(p, { op, ...data });
  const start = async () => {
    await cmd('mobileCreate');
    await cmd('mobileTest');
    await cmd('mobileEnable');
    sent.length = 0;
  };
  const at = async (t: number) => {
    set(t);
    n.tick();
    await mobile.pump();
  };
  return { n, file, clock, mobile, target, sent, cmd, start, set, at, codes };
}
test('pairing requires an acknowledged test, protects topic and changes it on disconnect', async (t) => {
  const { mobile, cmd, sent } = setup(t);
  const key = await cmd('mobileCreate');
  assert.ok(key && typeof key !== 'string');
  assert.match(key.url, /^ntfy:\/\/mock.invalid\/navi-[\w-]{32}\?display=Negi-Navi$/);
  assert.equal(sent.length, 0);
  await assert.rejects(cmd('mobileEnable'));
  await assert.rejects(mobile.command('別', { op: 'mobilePair' }));
  assert.ok(!JSON.stringify(mobile.status(p)).includes(key.topic));
  await cmd('mobileTest');
  await cmd('mobileEnable');
  await cmd('mobileRemove');
  const newKey: any = await cmd('mobileCreate');
  assert.notEqual(newKey.topic, key.topic);
});
test('no tab, dev work yesterday leads to one gentle message, no duplicate after database restart', async (t) => {
  const { n, file, clock, target, start, at, sent } = setup(t);
  await start();
  await n.chat(p, '非公開の地図表示で詰まった');
  await at(monday);
  await at(monday + minute);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /つまずい/);
  assert.doesNotMatch(JSON.stringify(sent), /地図|非公開/);
  const next = new Navi(file, clock);
  try {
    next.tick();
    await new Mobile(next, target).pump();
    assert.equal(sent.length, 1);
  } finally {
    next.close();
  }
});
test('no filler or off-project notifications; evening requires recent work and an idle break', async (t) => {
  const { n, set, start, at, sent } = setup(t);
  await start();
  await n.chat('別', '地図を実装した');
  await at(monday);
  assert.equal(sent.length, 0);
  set(monday + 10.5 * h);
  await n.chat(p, '地図を実装した');
  await at(monday + 11 * h);
  assert.equal(sent.length, 0);
  await at(monday + 11.5 * h);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /形になった/);
  assert.doesNotMatch(sent[0].body, /地図/);
});
test('weekday/weekend median, erratic history and manual override', async (t) => {
  const { n, set, start, mobile, cmd } = setup(t);
  await start();
  for (const i of [3, 4, 5, 6, 7]) {
    set(monday - i * day + (i === 3 ? 4 : 1) * h);
    await n.chat(p, 'こんにちは');
    set(monday - i * day + 9 * h);
    await n.chat(p, '今日の振り返り');
  }
  set(monday);
  let r = rhythm(n, mobile.link()!);
  assert.equal(r.morning.time, '10:00');
  assert.equal(r.evening.time, '18:45');
  set(monday + 5 * day);
  assert.equal(rhythm(n, mobile.link()!).morning.learned, false);
  set(monday);
  await cmd('mobileSettings', { adaptive: false, startHour: 11, endHour: 21, limitDaily: 1 });
  assert.equal(rhythm(n, mobile.link()!).morning.time, '11:00');
  await assert.rejects(cmd('mobileSettings', { adaptive: true, startHour: 25, endHour: 19, limitDaily: 2 }));
});
test('rest, quiet, focus, learning and notification preferences suppress unsolicited pushes', async (t) => {
  const { n, set, start, at, sent } = setup(t);
  await start();
  set(monday - 12 * h);
  await n.chat(p, '歩数表示を実装した');
  set(monday - h);
  await n.chat(p, '疲れた');
  await at(monday);
  assert.equal(sent.length, 0);
  set(monday + 9 * h);
  await n.chat(p, '音声案内を実装した');
  set(monday + 11 * h);
  n.command(p, { op: 'focus', minutes: 30 });
  await at(monday + 11 * h);
  n.command(p, { op: 'pauseLearning' });
  await at(monday + 12 * h);
  n.command(p, { op: 'resumeLearning' });
  n.command(p, { op: 'profile', profile: { ...n.profile(), proactive: false } });
  await at(monday + 12 * h + minute);
  assert.equal(sent.length, 0);
});
test('push queue respects retries, rate limit, same sequence, concurrent pumps, read status and snooze', async (t) => {
  const { n, set, start, at, sent, codes, cmd, mobile } = setup(t);
  await start();
  const remind = () => n.command(p, { op: 'remind', minutes: 1, body: '秘密の依頼' });
  remind();
  codes.push(429, 200);
  set(monday - day + minute);
  n.tick();
  await Promise.all([mobile.pump(), mobile.pump()]);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].body, /秘密/);
  await at(monday - day + 2 * minute);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].seq, sent[1].seq);
  remind();
  codes.push(500);
  await at(monday - day + 3 * minute);
  n.command(p, { op: 'read', id: n.view(p).events[0].id });
  await at(monday - day + 4 * minute);
  assert.equal(sent.length, 3);
  await cmd('mobileSnooze', { hours: 24 });
  remind();
  await at(monday - day + 6 * minute);
  await at(monday + 10 * minute);
  assert.equal(sent.length, 3);
});
test('old notifications and ambiguous delivery are never replayed', async (t) => {
  const { n, set, start, at, sent, codes } = setup(t);
  n.command(p, { op: 'remind', minutes: 1, body: 'old' });
  set(monday);
  n.tick();
  await start();
  await at(monday);
  assert.equal(sent.length, 0);
  n.command(p, { op: 'remind', minutes: 1, body: 'new' });
  codes.push(0);
  await at(monday + minute);
  await at(monday + 10 * minute);
  assert.equal(sent.length, 1);
});
test('morning idea delivery with no raw text; disabled phone does not send', async (t) => {
  const { n, set, start, at, sent, cmd } = setup(t);
  await start();
  n.capture(p, 'メモ', '本人', '相棒の育成ゲーム');
  set(monday - day + h);
  receiveActivity(n, pairActivity(n, p), { prompts: ['散歩でポイントを集められたら便利'] });
  await at(monday - day + 2 * h);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /アイデア/);
  assert.doesNotMatch(sent[0].body, /散歩|育成|ポイント/);
  await cmd('mobileRemove');
  n.command(p, { op: 'remind', minutes: 1, body: '休憩' });
  await at(monday - day + 3 * h);
  assert.equal(sent.length, 1);
});
test('HTTPS relay uses a fixed origin, no redirects and no account token in the URL', async () => {
  assert.throws(() => relay('http://example.com'));
  assert.throws(() => relay('https://example.com/fake'));
  const mock: typeof fetch = async (url, init) => {
    assert.equal(String(url), 'https://push.invalid/navi-' + 'a'.repeat(32));
    assert.equal(init?.redirect, 'error');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer example');
    assert.equal(headers.get('x-sequence-id'), 'abc');
    return new Response('{}');
  };
  assert.equal(
    await relay('https://push.invalid', 'example', mock).send('navi-' + 'a'.repeat(32), '通知', 'abc'),
    200,
  );
});
test('mobile cap includes earlier start but allows scheduled reminders created before pairing', async (t) => {
  const { n, start, set, cmd, sent, at } = setup(t);
  n.command(p, { op: 'remind', body: '薬の時間', minutes: 24 * 60 + 5 });
  await n.chat(p, '地図を試した');
  await start();
  await cmd('mobileSettings', { startHour: 9, endHour: 20, adaptive: false, limitDaily: 1 });
  await at(monday);
  await at(monday + 5 * minute);
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent[1].body, /薬/);
  set(monday + 9 * h);
  await n.chat(p, '歩数表示を実装した');
  await at(monday + 11 * h);
  assert.equal(sent.length, 2);
});
test('quiet hours, focus, stale evidence, suspension and old tokens cannot leak alerts', async (t) => {
  const { n, start, set, sent, at, mobile, target } = setup(t);
  await start();
  set(monday - 10 * h);
  n.command(p, { op: 'remind', body: '秘密', minutes: 1 });
  await at(monday - 10 * h + minute);
  assert.equal(sent.length, 0);
  set(monday);
  n.command(p, { op: 'focus', minutes: 30 });
  await at(monday);
  assert.equal(sent.length, 0);
  set(monday + h);
  n.tick();
  const moved = new Mobile(n, { ...target, host: 'other.invalid' });
  assert.equal(moved.status(p).mode, 'changed');
  await moved.pump();
  assert.equal(sent.length, 0);
  await mobile.pump();
  assert.equal(sent.length, 1);
});
test('daily progress is local and the X draft contains counts only', async (t) => {
  const { n } = setup(t);
  await n.chat(p, '月灯台の試作を実装した');
  const work = n.view(p).dailyWork!;
  assert.equal(work.done, 1);
  assert.match(work.draft, /#個人開発/);
  assert.doesNotMatch(work.draft, /月灯台|非公開/);
  n.command(p, { op: 'clear' });
  assert.equal(n.view(p).dailyWork, undefined);
});
test('erratic weekdays fall back and live Git work prevents interruption', async (t) => {
  const { n, start, mobile, set, at, sent } = setup(t);
  await start();
  for (const [i, offset] of [
    [3, -3],
    [4, -3],
    [5, 5],
    [6, 5],
    [7, 1],
  ]) {
    set(monday - i * day + offset * h);
    await n.chat(p, 'こんにちは');
  }
  set(monday - 9 * h);
  await n.chat(p, '音声を実装した');
  set(monday);
  assert.equal(rhythm(n, mobile.link()!).morning.learned, false);
  n.gitContext = {
    project: p,
    checked: monday,
    items: [{ id: 'local', kind: 'git', body: '開発作業', label: 'Git', at: monday - minute, version: 1 }],
  };
  await at(monday);
  assert.equal(sent.length, 0);
});
test('an aspiration uses the normal push budget and never exposes the underlying episode', async (t) => {
  const { n, set, start, at, sent } = setup(t);
  await start();
  for (const [i, line] of [
    '同期処理が動かない',
    '同期処理を試した',
    '同期処理が直った',
    '同期処理を検証した',
  ].entries()) {
    set(monday + i * day);
    await n.chat(p, line);
  }
  await at(monday + 3 * day + h);
  assert.equal(sent.length, 0);
  await at(monday + 4 * day + h);
  assert.equal(sent.length, 1);
  assert.match(sent[0].body, /いつか/);
  assert.doesNotMatch(sent[0].body, /同期|開発案件|再開/);
  await at(monday + 4 * day + 2 * h);
  assert.equal(sent.length, 1);
});
