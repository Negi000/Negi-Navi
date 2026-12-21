import { Navi } from './core.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let now = Date.parse('2026-01-05T00:00:00Z');
const path = mkdtempSync(join(tmpdir(), 'negi-demo-'));
const open = () => new Navi(join(path, 'demo.sqlite'), () => now);
const project = '月灯台';
let n = open();
const chat = async (s: string) =>
  console.log('あなた　' + s + '\nナギ　' + (await n.chat(project, s)).answer);
try {
  console.log('▼ 過去の案と組み合わせる');
  await chat('毎日の散歩が楽しくなるアプリを作りたい');
  await chat('小さな相棒を育てるゲームを作りたい');
  const workshop = n.view(project).workshop;
  console.log(workshop.links[0].why, workshop.hint);
  console.log('▼ 記録と接し方の変化');
  await chat('今日はセーブ機能で詰まった');
  await chat('聞いてくれてありがとう');
  now += 86400000;
  await chat('おはよう');
  await chat('セーブ機能の原因が分かった');
  await chat('聞いてくれて助かった');
  now += 86400000;
  await chat('描画処理が動かない');
  await chat('セーブ機能は保存先を変えたら直った');
  await chat('前にセーブ機能のこと覚えてる？');
  await chat('私のことはネギって呼んで。敬語で話してほしい');
  await chat('SSDは500GBです');
  await chat('確認したらSSDは250GBだったのですが支障ありますか？');
  await chat('通知は少なめがいい');
  console.log('声かけの最短間隔（分）', n.effective(project).cooldown);
  await chat('覚えて：月灯台の担当＝ユズ');
  await chat('覚えて：月灯台の担当＝ヒナ');
  n.close();
  n = open();
  console.log('\n▼ Core を再起動');
  await chat('こんにちは');
  await chat('SSDの容量は？');
  await chat('月灯台の担当は？');
  await chat('短く答えて');
  await chat('短く答えて');
  n.command(project, { op: 'approve', id: n.view(project).growth[0].id });
  console.log('\n▼ 短い答え方を承認');
  await chat('月灯台の担当は？');
  for (const nonce of ['a', 'b']) {
    const id = n.command(project, { op: 'queue', body: '画像を確認 ' + nonce, nonce });
    n.command(project, { op: 'reflect', id, label: '画像', body: '透過PNGの縁を黒背景でも確認' });
    n.command(project, { op: 'archive', id });
  }
  n.command(project, { op: 'acceptRule', id: n.practices(project)[0].id });
  await chat('画像の作業手順は？');
  await chat('依頼：画像を追加する');
  now += 86400000;
  n.tick();
  n.tick();
  console.log(
    '\n▼ 翌朝の通知',
    n.view(project).events.map((e) => e.body),
  );
} finally {
  n.close();
  rmSync(path, { recursive: true, force: true });
}
