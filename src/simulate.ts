// Deterministic acceptance scenarios. No access to the production DB, network or real timers.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Navi } from './core.ts';
import { resting, pace } from './policy.ts';
import { pairActivity, receiveActivity } from './activity.ts';
import { review } from './opinions.ts';
import { localTime } from './domain.ts';
import { sparkView } from './sparks.ts';
const yearStart = Date.parse('2027-01-01T00:00:00+09:00'),
  minute = 60000,
  day = 1440 * minute;
const p = '散歩',
  other = '日誌',
  zone = 'Asia/Tokyo';
const path = mkdtempSync(join(tmpdir(), 'negi-simulation-'));
const file = join(path, 'sim.sqlite');
let now = yearStart,
  index = 0,
  checks = 0,
  restarts = 0,
  ticks = 0,
  nightCalls = 0;
const clock = () => now;
let n = new Navi(file, clock);
const errors: Record<string, { count: number; firstDay: number }> = {};
function expect(ok: unknown, name: string) {
  checks++;
  if (!ok) (errors[name] ??= { count: 0, firstDay: index + 1 }).count++;
}
function tick() {
  ticks++;
  n.tick();
}
function restart() {
  n.close();
  n = new Navi(file, clock);
  restarts++;
}
function command(op: string, data = {}) {
  return n.command(p, { op, ...data });
}
function signal(key: string) {
  const id = n.enqueue(p, '確認 ' + key, key);
  n.snapshot(p, id, {
    schema: 'negi-navi-status/1',
    key: 'review',
    observedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 2 * minute).toISOString(),
  });
  return () => n.row('SELECT sent FROM events WHERE origin=?', 'task-' + id)?.sent;
}
const size = process.argv.includes('--short') ? 37 : 1096;
try {
  await n.chat(p, '敬語で');
  await n.chat(p, '敬語で');
  command('approve', { id: n.row("SELECT id FROM proposals WHERE lesson='polite'").id });
  await n.chat(p, 'この案件ではタメ口で');
  await n.chat(p, 'この案件では番号付きで');
  await n.chat(p, '覚えて：端末=ラズパイ4');
  const token = pairActivity(n, p);
  let saved = 0,
    prepared = 0,
    offers = 0,
    oldest = 0,
    collisionDays = 0;
  for (index = 0; index < size; index++) {
    const start = yearStart + index * day,
      phase = index % 36;
    now = start + 3 * 60 * minute;
    if (index && index % 29 === 0) restart();
    n.nightEngine = {
      project: p,
      ask: async () => {
        nightCalls++;
        return JSON.stringify({
          hypothesis: '比較できるか',
          trial: '二つ並べて確認する',
          success: '差が見つかる',
        });
      },
    };
    const before = nightCalls;
    tick();
    await Promise.all([n.think(), n.think()]);
    expect(nightCalls - before <= 1, 'night_limit');
    expect(n.effective(p).tone === 'casual' && n.effective(other).tone === 'polite', 'persona_scope');
    expect(n.effective(p).style === 'steps', 'explicit_style');
    expect(
      n.row("SELECT value FROM memories WHERE project=? AND name='端末'", p)?.value === 'ラズパイ4',
      'memory',
    );
    expect(!n.row("SELECT 1 FROM events WHERE sent=? AND origin!='reminder'", now), 'night_quiet');
    if (index === 181 && oldest) expect(review(n, p, oldest).current.key === 'pending', 'trial_decay');
    now = start + 10 * 60 * minute;
    if (phase === 0) {
      await n.chat(p, 'この案件では番号付きで');
      await n.chat(p, '今日は敬語で');
      expect(n.effective(p).tone === 'polite', 'day_override');
      n.capture(p, 'メモ', '本人', '育成ゲームが好き');
      now += minute;
      receiveActivity(n, token, { prompts: ['散歩に合わせて相棒の色が変わったら面白い、試作' + index] });
      now += 31 * minute;
      tick();
      const s = sparkView(n, p).find((x) => x.state === 'open');
      expect(!!s, 'supported_offer');
      if (s) {
        offers++;
        if (s.prepared) prepared++;
        command('sparkSave', { id: s.id });
        saved++;
        if (!oldest) oldest = s.id;
        command('recordTrial', { id: s.id, latest: 0, result: 'helpful', detail: '公園' });
        command('recordTrial', {
          id: s.id,
          latest: review(n, p, s.id).latest,
          result: 'miss',
          detail: '駅前',
        });
        expect(review(n, p, s.id).current.key === 'mixed', 'mixed_results');
      }
    }
    if (phase === 1 || phase === 2) await n.chat(p, '短めの回答だと助かる');
    if (phase === 3) {
      await n.chat(p, 'お疲れさま');
      expect(!resting(n, p), 'greeting');
      const sent = signal('hello' + index);
      tick();
      expect(sent() === now, 'greeting_delivery');
    }
    if (phase === 4) {
      await n.chat(p, '今日は疲れた');
      for (let i = 0; i < 51; i++) await n.chat(p, 'うん');
      now += 21 * minute;
      expect(resting(n, p), 'busy_rest');
      const sent = signal('busy' + index);
      tick();
      expect(!sent(), 'busy_delivery');
      await n.chat(p, 'もう大丈夫');
      expect(!resting(n, p), 'resume');
    }
    if (phase === 5) {
      await n.chat(p, '今日は静かにして');
      command('remind', { minutes: 1, body: '休憩' });
      now += minute;
      const sent = signal('quiet' + index);
      tick();
      expect(
        !sent() && n.row("SELECT 1 FROM events WHERE origin='reminder' AND sent=?", now),
        'quiet_exception',
      );
    }
    if (phase === 6) {
      command('focus', { minutes: 30 });
      const sent = signal('focus' + index);
      tick();
      expect(!sent(), 'focus');
      now += 31 * minute;
      tick();
      expect(!sent(), 'ttl');
    }
    if (phase === 7 || phase === 8) {
      const sent = signal('rating' + index);
      tick();
      expect(sent() === now, 'rating_delivery');
      if (sent())
        command('timing', { id: n.row('SELECT id FROM events WHERE sent=?', now).id, rating: 'later' });
      if (phase === 8)
        expect(
          pace(n, p, 'report').mode === 'gentle' && pace(n, other, 'report').mode === 'normal',
          'pace_scope',
        );
    }
    if (phase === 9) expect(pace(n, p, 'report').mode === 'gentle', 'pace_active');
    if (phase === 10) {
      command('pauseLearning');
      await n.chat(p, '音声認識が動かない');
      expect(!n.row('SELECT 1 FROM diary WHERE project=? AND at=?', p, now), 'pause');
      command('resumeLearning');
    }
    if (phase === 11) await n.chat(other, '音声認識が動かない');
    if (phase === 12) await n.chat(other, '音声認識が直った');
    if (phase === 13) {
      collisionDays++;
      command('remind', { minutes: 1, body: '予定' });
      now += minute;
      const sent = signal('collision' + index);
      tick();
      expect(!sent(), 'reservation_first');
      now += 5000;
      tick();
      expect(sent() === now, 'followup');
    }
    if (phase === 14) await n.chat(p, '今日は短く答えて');
    if (phase === 15) expect(n.effective(p).style === 'steps', 'style_after_midnight');
    if (phase === 2 && index >= 36) expect(pace(n, p, 'report').mode === 'normal', 'pace_expiry');
    now = start + 12 * 60 * minute;
    tick();
    now = start + 21 * 60 * minute;
    tick();
    const key = localTime(now, zone).day;
    const count = n.row(
      "SELECT count(*) n FROM events WHERE day=? AND sent IS NOT NULL AND origin!='reminder'",
      key,
    ).n;
    expect(count <= n.profile().daily, 'daily_limit');
    if (phase >= 16) expect(!count && before === nightCalls, 'idle');
  }
  expect(
    n.row('PRAGMA integrity_check').integrity_check === 'ok' && !n.rows('PRAGMA foreign_key_check').length,
    'integrity',
  );
  console.log(
    JSON.stringify(
      {
        days: size,
        ticks,
        checks,
        restarts,
        offers,
        saved,
        prepared,
        collisionDays,
        nightCalls,
        turns: n.row('SELECT count(*) n FROM turns').n,
        errors,
      },
      null,
      2,
    ),
  );
  if (Object.keys(errors).length) process.exitCode = 1;
} finally {
  n.close();
  rmSync(path, { recursive: true, force: true });
}
