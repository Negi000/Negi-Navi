import { Navi } from './core.ts';
import { explore } from './research.ts';
const p = 'ホーム';
let now = Date.parse('2027-01-01T10:00:00+09:00');
const n = new Navi(':memory:', () => now);
try {
  let calls = 0;
  n.research = {
    project: p,
    request: async (url) => {
      calls++;
      if (String(url).includes('/issues?'))
        return Response.json([
          {
            number: 101,
            state: 'open',
            created_at: '2027-01-01T01:00:00Z',
            title: 'Android display regression',
            html_url: 'https://github.com/maplibre/maplibre-native/issues/101',
          },
        ]);
      return Response.json({
        draft: false,
        prerelease: false,
        tag_name: 'demo-1',
        published_at: '2027-01-01T00:00:00Z',
        body: 'Fix Android rendering',
        html_url: 'https://github.com/maplibre/maplibre-native/releases/tag/demo-1',
      });
    },
  };
  await n.chat(p, 'スマートグラスが気になってる');
  n.command(p, { op: 'memory', kind: '好み', name: '案内', value: '道案内は音声がいい', version: 0 });
  now += 86400000;
  await explore(n);
  console.log('模擬リリース・通信なし', n.view(p).interests[0].research);
  await n.chat(p, '音声認識を実装した');
  now += 31 * 60000;
  n.tick();
  const draft = n.view(p).sparks[0];
  console.log('企画に準備', draft.intro, draft.trial);
  now += 60000;
  await n.chat(p, 'Androidで地図表示を実装した');
  now += 31 * 60000;
  n.tick();
  await explore(n);
  const offer = n.view(p).sparks[0];
  console.log('再検討', offer.decision, offer.research?.trial, '模擬照会', calls);
  n.command(p, { op: 'sparkSave', id: offer.id });
  now += 86400000;
  await explore(n);
  const current = () => n.view(p).sparks[0].research!.comparison.experiment!;
  console.log('模擬Issueとの照合', calls, '回目', current().basis, current().hypothesis, current().plan);
  for (const result of ['lower', 'higher']) {
    const { key, latest } = current();
    n.command(p, { op: 'observeExperiment', id: offer.id, result, key, latest });
    console.log('模擬測定後', current().stance);
    now += 86400000;
  }
} finally {
  n.close();
}
