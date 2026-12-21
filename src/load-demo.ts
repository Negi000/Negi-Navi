// Synthetic disk-backed workload for the deployment machine. No user database or model.
import { Navi } from './core.ts';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir, cpus } from 'node:os';
import { join } from 'node:path';
import { localTime } from './domain.ts';
const day = 86400000;
const round = (v: number) => Math.round(v * 100) / 100;
// Linux process accounting, not physical SSD writes. Keep missing counters distinct from zero.
function writes() {
  try {
    const io = readFileSync('/proc/self/io', 'utf8');
    const value = io.match(/^write_bytes:\s*(\d+)$/m);
    return value ? Number(value[1]) : null;
  } catch {
    return null;
  }
}
function measure(count: number, fn: () => unknown) {
  const times: number[] = [];
  const before = writes();
  const start = process.cpuUsage();
  for (let i = 0; i < count; i++) {
    const t = performance.now();
    fn();
    times.push(performance.now() - t);
  }
  const cpu = process.cpuUsage(start);
  const after = writes();
  times.sort((a, b) => a - b);
  return {
    count,
    processWriteBytes: before === null || after === null ? null : after - before,
    p50Ms: round(times[Math.ceil(count * 0.5) - 1]),
    p95Ms: round(times[Math.ceil(count * 0.95) - 1]),
    meanCpuMs: round((cpu.user + cpu.system) / 1000 / count),
  };
}
function sample(days: number) {
  const tmp = mkdtempSync(join(process.env.NAVI_BENCH_DIR || tmpdir(), 'navi-load-')),
    file = join(tmp, 'bench.sqlite');
  let now = Date.parse('2029-01-01T11:00+09:00');
  const n = new Navi(file, () => now),
    p = 'テスト';
  try {
    n.tx(() => {
      for (let d = days; d > 0; d--) {
        const at = now - d * day;
        const date = localTime(at, 'Asia/Tokyo').day;
        for (let i = 0; i < 8; i++) {
          const index = (days - d) * 2 + i;
          const topic = '画面' + (index % 32);
          const stage = ['stuck', 'tried', 'done'][Math.floor(index / 32) % 3];
          const body =
            i >= 2
              ? '今日はここまで'
              : topic + ['が動かない', 'を試した', 'が直った'][Math.floor(index / 32) % 3];
          const id = n.run(
            "INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,'お疲れさま。',?,'local')",
            p,
            body,
            at,
          ).lastInsertRowid;
          if (i < 2)
            n.run(
              'INSERT INTO diary(turn,project,day,at,stage,body,search,topic) VALUES(?,?,?,?,?,?,?,?)',
              Number(id),
              p,
              date,
              at,
              stage,
              body,
              body,
              topic,
            );
        }
      }
    });
    n.tick();
    const roots = n.view(p).wishes.length;
    n.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const size = statSync(file).size;
    const poll = measure(55, () => {
      now += 5000;
      n.tick();
    });
    const review = measure(20, () => {
      now += 60000;
      n.tick();
    });
    const screen = measure(20, () => JSON.stringify(n.view(p)));
    const changed = measure(10, () => {
      now += 60000;
      const body = '画面0を検証した';
      const id = n.run(
        "INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,'了解。',?,'local')",
        p,
        body,
        now,
      ).lastInsertRowid;
      n.run(
        "INSERT INTO diary(turn,project,day,at,stage,body,search,topic) VALUES(?,?,?,?,'tried',?,?,'画面0')",
        Number(id),
        p,
        localTime(now, 'Asia/Tokyo').day,
        now,
        body,
        body,
      );
      n.tick();
      n.view(p);
    });
    return {
      days,
      turns: days * 8,
      diary: days * 2,
      roots,
      dbMiB: round(size / 1048576),
      poll,
      review,
      screen,
      changed,
      peakRssMiB: round(process.resourceUsage().maxRSS / 1024),
    };
  } finally {
    n.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}
if (import.meta.main)
  console.log(
    JSON.stringify(
      {
        arch: process.arch,
        cpu: cpus()[0]?.model,
        node: process.version,
        results: [sample(180), sample(1096)],
      },
      null,
      2,
    ),
  );
