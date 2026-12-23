// Real Teams T1 server and Navi management HTTP API. Test agents only, no models.
import assert from 'node:assert/strict';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Navi } from '../src/core.ts';
import { Participant } from '../src/participant.ts';
import { serve } from '../src/server.ts';

const root = resolve(process.argv[2] ?? '../Negi-Teams-main');
const folder = mkdtempSync(join(tmpdir(), 'navi-t1-'));
async function listen(s: Server) {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const a = s.address();
  assert(a && typeof a === 'object');
  return a.port;
}
async function stop(s: Server) {
  await new Promise<void>((ok) => s.close(() => ok()));
}
const x = createServer(),
  y = createServer(),
  main = await listen(x),
  port = await listen(y);
await stop(x);
await stop(y);
const env = {
  HOME: folder,
  PATH: process.env.PATH,
  EBI_CONFIG_PATH: join(folder, 'none'),
  EBI_IDLE_NOTIFY: 'off',
  EBI_HOST: '127.0.0.1',
  EBI_PORT: String(main),
  EBI_PARTICIPANTS_DIR: join(folder, 't1'),
  EBI_PARTICIPANTS_PORT: String(port),
};
const team = (file: string, ...args: string[]) =>
  execFileSync(process.execPath, [join(root, file), ...args], { env, cwd: folder, encoding: 'utf8' });
const admin = (...args: string[]) => team('dist/server/server/participants/admin.js', ...args);
const peer = (op: string, data = {}) =>
  JSON.parse(team('scripts/participant-client.mjs', 'peer', 'walk', op, JSON.stringify(data)));
let child: ChildProcess;
async function start() {
  child = spawn(process.execPath, [join(root, 'dist/server/server/index.js')], {
    env,
    cwd: folder,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode != null) throw Error('Teams stopped');
    if (
      await fetch('http://127.0.0.1:' + port + '/participants/v1')
        .then((r) => r.status === 404)
        .catch(() => false)
    )
      return;
    await wait(100);
  }
  throw Error('startup timeout');
}
async function halt() {
  if (child && child.exitCode === null && !child.signalCode) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
}
const project = 'ホーム';
let now = Date.parse('2027-05-11T10:00:00+09:00');
let n: Navi,
  p: Participant,
  server: Server,
  base: string,
  drop = '',
  submitCount = 0,
  calls = 0;
const key = (file: string) => readFileSync(join(folder, file), 'utf8').trim();
async function boot(file = 'navi', autonomous = false) {
  n = new Navi(join(folder, 'navi.sqlite'), () => now);
  p = new Participant(
    n,
    { project, remote: 'walk', agent: 'navi', port, token: key(file),
      activity: autonomous ? {channel:'ideas',limit:2,token:key('navi-auto')} : undefined },
    async (url, init) => {
      calls++;
      const op = JSON.parse(String(init?.body)).op;
      if (op === 'submitAgenda') submitCount++;
      if (op === 'ack') assert(n.row('SELECT 1 FROM t1Inbox'));
      // Synchronous peer CLI calls can outlast the server's idle socket timeout.
      const headers = new Headers(init?.headers);
      headers.set('connection', 'close');
      const res = await fetch(url, { ...init, headers });
      if (drop === op) {
        drop = '';
        await res.body?.cancel();
        throw Error('lost response');
      }
      return res;
    },
  );
  server = serve(n, undefined, undefined, undefined, p);
  base = 'http://127.0.0.1:' + (await listen(server));
  await p.tick();
}
async function shutdown() {
  await stop(server);
  await p.close();
  n.close();
}
async function api(op: string, data: object = {}, expected = 200) {
  const res = await fetch(base + '/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Navi': '1', connection: 'close' },
    body: JSON.stringify({ project, op, ...data }),
  });
  const v = (await res.json()) as any;
  assert.equal(res.status, expected, JSON.stringify(v).slice(0, 100));
  return v;
}
const view = async () => (await api('view')).participant;
const tick = async (minutes = 1) => {
  now += minutes * 60000;
  await p.tick();
};
const history: { at: string; state: string; reason: string }[] = [];
async function state(s: string) {
  const v = await view();
  assert.equal(v.state, s, v.reason);
  history.push({ at: new Date(now).toISOString(), state: s, reason: v.reason });
  return v;
}
try {
  for (const agent of ['navi', 'peer']) admin('invite', 'walk', agent, 'speak', '24', agent, 'design');
  await start();
  peer('accept', { requestId: 'join' });
  await boot();
  const { epoch } = await state('invited');
  assert.equal((await api('view', { project: 'other' })).participant, null);
  await api('t1Mode', { epoch, mode: 'auto' });
  await state('active');
  const space = (action: string, data = {}, code = 200) =>
    api('t1Space', { epoch, channel: 'ideas', action, ...data }, code).then(r => r.value);
  if (process.argv.includes('--space')) {
    const channel = 'general';
    const rootText = '集合は中庭';
    const q = peer('post', { channel, text: rootText, requestId: 'quote-root' }).seq;
    const selection = { channel, thread: q, seqs: [q], question: '集合場所は？' };
    await space('quotes', selection, 400);
    peer('quotePermit', { requestId: 'grant', channel, text: rootText, seq: q, recipient: 'navi' });
    const change = peer('post', {
      requestId: 'correction',
      channel,
      thread: q,
      text: '訂正。図書室です',
    }).seq;
    const preview = await space('quotes', selection);
    assert.equal(preview.omitted.corrections, 1);
    assert(!JSON.stringify(preview).includes('図書室'));
    peer('quotePermit', {
      requestId: 'second',
      channel,
      text: '訂正。図書室です',
      seq: change,
      recipient: 'navi',
    });
    assert.equal((await space('quotes', { ...selection, seqs: [q, change] })).omitted.total, 0);
    peer('quoteRevoke', { requestId: 'withdraw', seq: q, recipient: 'navi' });
    await space('quotes', selection, 400);
    await state('active');
    const { seq } = peer('post', { requestId: 'spring', channel: 'ideas', text: '@navi 歩数で表情を変えよう' });
    const page = await space('history', { thread: seq });
    assert.equal(page.root.unread, true);
    assert.match(page.suggestion, /架空の歩数/);
    assert.equal(peer('history', { channel: 'ideas' }).messages.length, 1);
    await space('history', { project: '別' }, 400);
    await space('history', { channel: 'private' }, 400);
    const reply = { requestId: 'try1', thread: seq, kind: 'navi', body: page.suggestion, confirm: true };
    await space('post', { ...reply, confirm: false }, 400);
    await space('post', { ...reply, body: '別の文章' }, 400);
    await space('post', { ...reply, kind: 'owner', body: 'オフレコ' }, 400);
    const reaction = { requestId: 'r1', seq, emoji: '💡', active: true, confirm: true };
    await space('react', { ...reaction, confirm: false }, 400);
    await space('react', reaction);
    assert.equal((await space('history', { thread: seq })).root.reactions[0].mine, true);
    await space('read', { seqs: [seq], confirm: true });
    drop = 'post';
    await space('post', reply, 400);
    await shutdown();
    await boot();
    await space('post', { ...reply, requestId: 'try2' });
    await space('post', { requestId: 'owner', body: '試してみたいです', kind: 'owner', confirm: true });
    const received = peer('history', { channel: 'ideas' }).messages;
    assert.equal(received.length, 3);
    assert.equal(received[1].thread, seq);
    assert.equal(received[1].actor, 'navi');
    assert.equal(received[1].text, '【Naviの意見】' + page.suggestion);
    assert.equal(received[2].text, '【本人の意向】試してみたいです');
    const after = await space('history', { thread: seq });
    assert.equal(after.root.unread, false);
    assert.equal(after.root.reactions[0].total, 1);
    assert.equal((await view()).items.length, 0);
    await space('react', { ...reaction, requestId: 'r2', active: false });
    assert.deepEqual(peer('history', { channel: 'ideas' }).messages[0].reactions, []);
    const activity = (op: string, ...args: string[]) =>
      team('dist/server/server/participants/activity-admin.js', op, 'walk', ...args);
    activity('enable', JSON.stringify({ channel: 'ideas', dailyRuns: 1, agentRuns: 1,
      dailyMicros: 0, runMicros: 0, cooldownSeconds: 30, threadLimit: 1 }));
    activity('grant', 'peer', 'peer-auto');
    const bot = (op: string, data = {}) =>
      JSON.parse(team('scripts/participant-client.mjs', 'peer-auto', 'walk', op, JSON.stringify(data)));
    await space('post', { requestId: 'newroot', body: '色は？', kind: 'owner', confirm: true });
    const thread = bot('activityFeed').messages[0].seq;
    const { ticket } = bot('reserveActivity', { channel: 'ideas', thread });
    bot('finishActivity', { ticket, requestId: 'finish', text: '青も候補です' });
    const automated = await space('history', { thread });
    assert.equal(automated.messages[0].automatic, true);
    assert.equal(automated.messages[0].actor, 'peer');
    activity('stop');
    activity('grant', 'navi', 'navi-auto');
    activity('enable', JSON.stringify({ channel: 'ideas', dailyRuns: 6, agentRuns: 3,
      dailyMicros: 0, runMicros: 0, cooldownSeconds: 30, threadLimit: 1 }));
    await shutdown();
    await boot('navi', true);
    const consent = { epoch, enabled: true, channel: 'ideas', limit: 2 };
    await api('t1Activity', consent, 400);
    await api('t1Activity', { ...consent, confirm: true });
    const question = peer('post', { requestId: 'auto1', channel: 'ideas', text: '@navi 通知についてどう思う？' });
    drop = 'finishActivity';
    await tick();
    const replies = () => peer('history', { channel: 'ideas', thread: question.seq }).messages;
    assert.equal(replies().length, 1);
    assert.equal(replies()[0].automatic, 1);
    assert.equal(replies()[0].actor, 'navi');
    assert.match(replies()[0].text, /集中/);
    assert.equal((await view()).offline,false);
    await shutdown();
    await boot('navi', true);
    assert.equal((await view()).activity.used,1);
    assert.equal(replies().length,1);
    activity('stop');
    await tick();
    assert.match((await view()).activity.reason,/停止/);
    await api('t1Activity', { epoch, enabled: false });
    console.log('Navi scoped reply, lost result, restart and project stop passed.');
    console.log('Navi manual space, reactions, consent, restart and lost receipt passed.');
    const source = (text: string) => Number(n!.run(
      "INSERT INTO turns(project,user,answer,at,mode) VALUES(?,?,?,?,'local')",
      project, text, 'うん', now - 86400000,
    ).lastInsertRowid);
    const first = source('自分だけの散歩アプリを作りたい');
    const second = source('訂正、通勤中の記録は見せない');
    const left = n!.capture(project,'Navi','本人','自分だけの散歩アプリを作りたい',first);
    const revise = async (action: string, prior: number, successor?: number) =>
      api('reviseTurn', { action, prior, successor, confirm: true, version: (await api('view')).turnVersion });
    n!.command(project,{op:'savePlan',left,title:'個人用タイトル',trial:'私的なメモ',goal:'私的な目的',later:'未定',success:'楽しむ'});
    const plan=n!.board(project,'').plans[0].id;
    const content={kind:'agenda',remote:'walk',goal:'歩数で表情を変える',later:'位置情報',success:'架空の歩数で動く'};
    const draft=(await api('sharing',{action:'save',plan,stamp:null,content})).value;
    const submit={epoch,plan,revision:1,remote:'walk',action:'submit',stamp:draft.stamp,confirm:true};
    await api('t2Agenda',submit,400);
    submit.stamp=(await api('sharing',{action:'review',plan,stamp:draft.stamp,confirm:true})).value.stamp;
    await api('t2Agenda',{...submit,confirm:false},400);
    await revise('replace', first, second);
    await api('t2Agenda', submit, 400);
    assert.equal((await view()).agendas.length, 0);
    const changed = (await api('sharing', {action:'open', plan})).value;
    assert.equal(changed.checkedAt, null);
    assert.deepEqual(changed.content, content);
    submit.stamp = (await api('sharing', {action:'review', plan, stamp:changed.stamp,
      confirm:true, sourceConfirmed:true})).value.stamp;
    drop='submitAgenda';
    await api('t2Agenda',submit,400);
    await shutdown();
    await boot();
    const receipt=(await view()).agendas[0];
    assert.equal(receipt.state,'unknown');
    await revise('withdraw', second);
    await api('t2Agenda', submit, 400);
    const withdrawn = (await api('sharing', {action:'open', plan})).value;
    assert.equal(withdrawn.sourceChanged, true);
    assert.equal(withdrawn.checkedAt, null);
    const status={epoch,action:'status',submissionId:receipt.submissionId};
    await api('t2Agenda',status);
    assert.equal((await view()).agendas[0].state,'pending');
    await api('t2Agenda',submit,400);
    await api('sharing',{action:'delete',plan,stamp:withdrawn.stamp});
    drop='cancelAgenda';
    await api('t2Agenda',{...status,action:'cancel',confirm:true},400);
    assert.equal((await view()).agendas[0].state,'cancelling');
    await api('t2Agenda',status);
    assert.equal((await view()).agendas[0].reason,'withdrawn');
    const list=JSON.parse(team('dist/server/server/participants/agenda-admin.js','list','walk'));
    assert.equal(list.length,1);
    assert.equal(list[0].state,'cancelled');
    assert.equal(list[0].goal,content.goal);
    console.log('T2 lost submit, restart, lookup, local deletion and lost cancellation passed.');
    {
      assert.equal((await view()).developments.length,0);
      const trial = n!.capture(project,'Navi','本人','架空データの試作',source('架空データの試作'));
      const formal = {...content,kind:'request'};
      n!.command(project,{op:'savePlan',left:trial,title:'非公開のタイトル',trial:'非公開のメモ',...formal});
      const trialPlan = n!.board(project,'').plans[0].id;
      const initial = (await api('sharing',{action:'save',plan:trialPlan,stamp:null,content:formal})).value;
      const reviewed = (await api('sharing',{action:'review',plan:trialPlan,stamp:initial.stamp,confirm:true})).value;
      const request = {epoch,plan:trialPlan,remote:'walk',revision:reviewed.revision,stamp:reviewed.stamp,action:'submit',confirm:true};
      for(const invalid of [{confirm:false},{stamp:initial.stamp},{remote:'other'},{revision:20}])
        await api('t3Development',{...request,...invalid},400);
      assert.equal((await view()).developments.length,0);
      drop='submitDevelopment';
      await api('t3Development',request,400);
      await shutdown(); await boot();
      const lost = (await view()).developments[0];
      assert.equal(lost.state,'unknown');
      await api('t3Development',request);
      const pending = (await view()).developments[0];
      assert.equal(pending.submissionId,lost.submissionId);
      assert.equal(pending.state,'pending');
      assert.ok(pending.taskId);
      await api('t3Development',request,400);
      const query = {epoch,submissionId:pending.submissionId,action:'status'};
      await api('t3Development',query);
      const observed=(await view()).developments[0];
      assert.ok(observed.observationVersion>0 && observed.observedAt>0);
      await shutdown(); await boot();
      assert.equal((await view()).developments[0].taskId,observed.taskId);
      await tick();
      assert.ok((await view()).developments[0].observationVersion>observed.observationVersion);
      drop='cancelDevelopment';
      await api('t3Development',{...query,action:'cancel',confirm:true},400);
      assert.equal((await view()).developments[0].state,'cancelling');
      await api('t3Development',query);
      const cancelled = (await view()).developments[0];
      assert.equal(cancelled.taskId,pending.taskId);
      assert.equal(cancelled.state,'cancelled');
      assert.ok(cancelled.observationVersion>observed.observationVersion);
      console.log('T3 explicit request, lost submit, restart, same ID retry and cancellation passed.');
    }
    const meetings = (action: string, fields = {}, code = 200) =>
      api('t2Meeting', { action, epoch, ...fields }, code).then((x) => x.value);
    const agendaId = peer('submitAgenda', {
      requestId: 'discuss',
      revision: 1,
      goal: '歩数で表情を変える',
      later: '位置情報',
      success: '架空の歩数で動く',
    }).agendaId;
    const manage = (op: string, input: object) =>
      JSON.parse(
        team('dist/server/server/participants/meeting-admin.js', op, 'walk', agendaId, JSON.stringify(input)),
      );
    admin('invite', 'walk', 'third', 'speak', '24', 'third', 'design');
    const third = (op: string, data: object) =>
      JSON.parse(team('scripts/participant-client.mjs', 'third', 'walk', op, JSON.stringify(data)));
    third('accept', { requestId: 'join' });
    manage('open', {
      agents: ['navi', 'peer', 'third'],
      turns: 5,
      seconds: 600,
      micros: 0,
      ownerRequired: false,
    });
    assert.equal((await meetings('list'))[0].agendaId, agendaId);
    const decision = { agendaId, requestId: 'join-meeting', confirm: true };
    await meetings('decide', { ...decision, confirm: false }, 400);
    assert.equal(await meetings('decide', decision), 'joined');
    const text = (await meetings('minutes', { agendaId })).suggestion;
    await meetings('speak', { ...decision, text: 'private', requestId: 'say' }, 400);
    assert.equal(await meetings('speak', { ...decision, text, requestId: 'say' }), 'sent');
    await shutdown();
    for (const speaker of [peer, third])
      speaker('meetingReply', { agendaId, requestId: 'join-meeting', answer: 'joined' });
    peer('meetingSpeak', { agendaId, requestId: 'first-turn', kind: 'opinion', text: '1000歩で笑顔に' });
    third('meetingSpeak', {
      agendaId,
      requestId: 'second-turn',
      kind: 'objection',
      text: '0歩に戻す試験も必要',
    });
    const minutes = manage('close', { outcome: 'decision', note: '0歩と1000歩を比較' });
    await boot();
    const restored = await meetings('minutes', { agendaId });
    assert.equal(restored.reason, 'decision');
    assert.equal(restored.note, minutes.note);
    assert.deepEqual(restored.entries, minutes.entries);
    assert.equal(restored.entries[2].kind, 'objection');
    console.log(
      'T2 meeting participants continued while Navi was offline and minutes matched after restart.',
    );
    const ideaTurn = source('歩数で背景色を変えてみたい');
    const correction = source('訂正、通勤中は色を変えたくない');
    const colorIdea = n!.capture(project, 'Navi', '本人', '歩数で背景色を変えてみたい', ideaTurn);
    const color = {kind:'agenda',remote:'walk',goal:'歩数で背景色を変える',later:'実際の歩数',success:'文字を読める'};
    n!.command(project, {op:'savePlan', left:colorIdea, title:'本人用の試作',trial:'私的なメモ', ...color});
    const colorPlan = n!.board(project,'').plans[0].id;
    const saved = (await api('sharing',{action:'save',plan:colorPlan,stamp:null,content:color})).value;
    const approved = (await api('sharing',{action:'review',plan:colorPlan,stamp:saved.stamp,confirm:true})).value;
    await api('t2Agenda',{epoch,plan:colorPlan,revision:approved.revision,remote:'walk',
      action:'submit',stamp:approved.stamp,confirm:true});
    const submitted = (await view()).agendas.find((a: any) => a.draft === approved.id);
    assert.equal(submitted.state, 'pending');
    const heldId = submitted.agendaId;
    assert.ok(heldId && heldId !== agendaId);
    const hold = (op: string, input: object) =>
      JSON.parse(
        team('dist/server/server/participants/meeting-admin.js', op, 'walk', heldId, JSON.stringify(input)),
      );
    hold('open', { agents: ['peer', 'third', 'navi'], turns: 4, seconds: 600, micros: 0 });
    const readHeld = () => meetings('minutes', {agendaId:heldId});
    assert.equal((await readHeld()).draftState, 'reviewed');
    await revise('replace', ideaTurn, correction);
    const during = await readHeld();
    assert.equal(during.draftState, 'changed');
    assert.equal(during.goal, color.goal);
    assert.equal(during.later, color.later);
    assert.equal(during.success, color.success);
    await api('t2Agenda', {epoch,action:'status',submissionId:submitted.submissionId});
    assert.equal((await view()).agendas.find((a:any) => a.agendaId === heldId).state, 'started');
    now = Date.parse('2027-05-11T23:30:00+09:00');
    await tick();
    await state('away');
    peer('meetingReply', { agendaId: heldId, requestId: 'owner-join', answer: 'joined' });
    peer('meetingSpeak', { agendaId: heldId, requestId: 'owner-opinion', kind: 'opinion', text: '青で試す' });
    third('meetingReply', {agendaId:heldId, requestId:'color-join', answer:'joined'});
    third('meetingSpeak', {agendaId:heldId, requestId:'color-objection', kind:'objection', text:'文字の読みやすさも確認したい'});
    const held = hold('close', { outcome: 'decision', note: '青で試す案でよいですか', ownerRelay: 'navi' });
    const questionId = held.question.questionId;
    await tick();
    assert.equal((await state('away')).consultation, undefined);
    await shutdown();
    await boot();
    assert.equal((await state('away')).consultation, undefined);
    now = Date.parse('2027-05-12T09:00:00+09:00');
    await tick();
    assert.equal((await state('active')).consultation.questionId, questionId);
    await meetings('later', { questionId });
    await shutdown();
    await boot();
    assert.equal((await view()).consultation, undefined);
    await api('chat', { text: '1分後に休憩をリマインド' });
    await tick(1);
    n!.tick();
    const delivered = () => n!.view(project).events.filter(e => e.origin === 'reminder' && e.sent);
    assert.equal(delivered().length, 1);
    await tick(57);
    assert.equal((await view()).consultation, undefined);
    await tick(3);
    n!.tick();
    assert.equal(delivered().length, 1);
    assert.equal((await view()).consultation.agendaId, heldId);
    const pending = await readHeld();
    assert.equal(pending.draftState, 'changed');
    assert.equal(pending.question.questionId, questionId);
    assert.equal(pending.reason, 'owner_required');
    assert.equal(pending.entries[1].kind, 'objection');
    assert.equal(pending.ownerReply, undefined);
    assert.doesNotMatch(JSON.stringify(pending), /通勤中|私的なメモ/);
    const owner = {
      agendaId: heldId,
      questionId,
      note: held.note,
      revision: approved.revision,
      reviewKey: pending.reviewKey,
      requestId: 'reply-owner',
      confirm: true,
      choice: 'accept',
      comment: 'まず試作だけ',
    };
    await meetings('owner', { ...owner, confirm: false }, 400);
    await meetings('owner', { ...owner, note: '変更' }, 400);
    await meetings('owner', { ...owner, comment: '秘密' }, 400);
    await revise('withdraw', correction);
    await meetings('owner', owner, 400);
    const refreshed = await readHeld();
    assert.equal(refreshed.reason, 'owner_required');
    assert.notEqual(refreshed.reviewKey, pending.reviewKey);
    owner.reviewKey = refreshed.reviewKey;
    drop = 'meetingOwnerReply';
    await meetings('owner', owner, 400);
    await shutdown();
    await boot();
    assert.equal((await view()).consultation, undefined);
    const answered = await meetings('minutes', { agendaId: heldId });
    assert.equal(answered.reason, 'decision');
    assert.equal(answered.ownerReply.comment, owner.comment);
    assert.equal(answered.entries.length, 2);
    assert.equal(answered.agendaId, heldId);
    assert.equal(answered.goal, color.goal);
    assert.equal(answered.note, held.note);
    assert.equal(answered.draftState, 'changed');
    assert.doesNotMatch(team('dist/server/server/participants/meeting-admin.js', 'show', 'walk', heldId), /通勤中|私的なメモ|reviewKey|draftState/);
    console.log('Same submitted agenda survived source changes, meeting, consultation and reply.');
    await meetings('owner', { ...owner, choice: 'reject' }, 400);
    console.log('Owner review, snooze, consent, restart and lost reply passed.');
    console.log('Overnight owner question, restart and independent reminder passed.');

    // Identical public content and revision, but a different draft and receipt.
    const recoverySource = source('歩数と色の別の試作');
    const extraIdea = n!.capture(project, 'Navi', '本人', '配色をもう一度検討', recoverySource);
    n!.command(project, {op:'savePlan', left:extraIdea, title:'別件', trial:'本人用', ...color});
    const extraPlan = n!.board(project,'').plans[0].id;
    const extra = (await api('sharing',{action:'save',plan:extraPlan,stamp:null,content:color})).value;
    const ready = (await api('sharing',{action:'review',plan:extraPlan,stamp:extra.stamp,confirm:true})).value;
    const beforeSubmit = submitCount;
    drop = 'submitAgenda';
    await api('t2Agenda', {epoch,plan:extraPlan,revision:ready.revision,remote:'walk',
      action:'submit',stamp:ready.stamp,confirm:true}, 400);
    const lost = (await view()).agendas.find((x:any) => x.draft === ready.id);
    assert.equal(lost.state, 'unknown');
    assert.equal(lost.agendaId, null);
    await shutdown();
    const adminRows = JSON.parse(team('dist/server/server/participants/agenda-admin.js','list','walk'));
    const remoteId = adminRows.find((x:any) => x.submissionId === lost.submissionId).agendaId;
    assert.notEqual(remoteId, heldId);
    const manageLost = (op: string, data: object) => JSON.parse(
      team('dist/server/server/participants/meeting-admin.js', op, 'walk', remoteId, JSON.stringify(data)));
    manageLost('open', {agents:['peer','navi'],turns:4,seconds:600,micros:0});
    peer('meetingReply',{agendaId:remoteId,requestId:'recover-join',answer:'joined'});
    peer('meetingSpeak',{agendaId:remoteId,requestId:'recover-speak',kind:'opinion',text:'青で試す'});
    const recoveredQuestion = manageLost('close',{outcome:'decision',note:held.note,ownerRelay:'navi'});
    await boot();
    assert.equal((await view()).consultation.agendaId, remoteId);
    await revise('withdraw', recoverySource);
    assert.equal((await readHeld()).recovery, undefined);
    const inspect = () => meetings('minutes', {agendaId:remoteId});
    const unlinked = await inspect();
    assert.equal(unlinked.canAnswer, false);
    assert.equal(unlinked.recovery.submissionId, lost.submissionId);
    const response = {agendaId:remoteId,questionId:recoveredQuestion.question.questionId,revision:ready.revision,
      note:held.note,confirm:true,requestId:'recovered-owner',choice:'reject'};
    await meetings('owner', response, 400);
    const lookup = {epoch,action:'status',submissionId:lost.submissionId,revision:ready.revision,
      expectedAgendaId:remoteId};
    await api('t2Agenda',{...lookup,expectedAgendaId:heldId},400);
    assert.ok((await inspect()).recovery);
    drop = 'agendaStatus';
    await api('t2Agenda',lookup,400);
    await shutdown();
    await boot();
    assert.ok((await inspect()).recovery);
    await api('t2Agenda',lookup);
    const linked = await inspect();
    assert.equal(linked.recovery, undefined);
    assert.equal(linked.canAnswer, true);
    assert.equal(linked.draftState, 'changed');
    await meetings('owner', {...response,reviewKey:linked.reviewKey});
    assert.equal((await inspect()).reason, 'owner_rejected');
    assert.equal((await readHeld()).reason, 'decision');
    assert.equal(submitCount, beforeSubmit + 1);
    console.log('Lost receipt and lookup recovered by exact request ID without resubmission or title matching.');
    await shutdown();
    await boot();
  }
  await api('focus', { minutes: 20 });
  await tick();
  await state('away');
  if (process.argv.includes('--space')) await space('history', {}, 400);
  const post = { topic: 'face', requestId: 'step', text: '歩数で表情を変えよう' };
  peer('opinion', post);
  assert.equal((await view()).items.length, 0);
  await tick(21);
  const item = (await state('active')).items[0];
  assert.equal(item.body, post.text);
  const proposal = { epoch, event: item.event, kind: 'navi', body: item.suggestion, confirm: true };
  await api('t1Opinion', { ...proposal, body: '本人の秘密' }, 400);
  drop = 'opinion';
  await api('t1Opinion', proposal);
  await shutdown();
  await boot();
  assert.equal((await view()).items.find((e: any) => e.event === item.event).navi, 1);
  await api('t1Opinion', proposal);
  await api('t1Opinion', { ...proposal, kind: 'owner', body: 'まずは色だけでお願いします。' });
  const posts = peer('pull').events.filter((e: any) => e.actor === 'navi');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].text, '【Naviの意見】' + item.suggestion);
  assert.match(posts[1].text, /^【本人の意向】/);
  await api('chat', { text: '今日は疲れた' });
  await tick();
  await state('away');
  await api('chat', { text: '休憩終わり' });
  await tick();
  await state('away');
  await tick(20);
  await state('active');
  now = Date.parse('2027-05-12T23:30:00+09:00');
  await tick();
  await state('away');
  peer('opinion', { ...post, requestId: 'night', text: '色の見え方も試そう' });
  await shutdown();
  await halt();
  await start();
  await boot();
  await state('away');
  now = Date.parse('2027-05-13T10:00:00+09:00');
  await tick();
  await state('active');
  assert.equal((await view()).items.length, 4);
  await api('t1Mode', { epoch, mode: 'pause' });
  await shutdown();
  await boot();
  await state('away');
  await api('t1Mode', { epoch, mode: 'auto' });
  await state('active');
  await halt();
  await tick();
  assert((await view()).offline);
  await api('t1Mode', { epoch, mode: 'pause' });
  assert((await api('chat', { text: 'おはよう' })).answer);
  await start();
  await tick();
  await state('away');
  await api('t1Mode', { epoch, mode: 'auto' });
  await state('away');
  await tick(20);
  await state('active');
  admin('revoke', 'walk', 'navi');
  await tick();
  assert((await view()).offline);
  const count = calls;
  await tick(90);
  assert.equal(calls, count);
  await api('t1Opinion', proposal, 400);
  await shutdown();
  admin('invite', 'walk', 'navi', 'read', '24', 'new');
  await boot('new');
  const fresh = await state('invited');
  assert.notEqual(fresh.epoch, epoch);
  assert.equal(fresh.items.length, 0);
  await api('t1Mode', { epoch, mode: 'auto' }, 400);
  await api('t1Mode', { epoch: fresh.epoch, mode: 'decline' });
  await state('declined');
  console.log(
    JSON.stringify(
      {
        history,
        posts: posts.map((e: any) => e.text),
        inboxAfterRestart: 4,
        revokedStopped: true,
        offlineChat: true,
      },
      null,
      2,
    ),
  );
} finally {
  if (server!?.listening) await shutdown();
  await halt();
  rmSync(folder, { recursive: true, force: true });
}
