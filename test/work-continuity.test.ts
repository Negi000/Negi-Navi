import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkProgress } from '../src/work-continuity.ts';

const binding={project:'walk',taskId:'a',revision:1};
const first={...binding,seq:1,epoch:1,version:1,agent:'codex',host:'pi',phase:'active'};

test('a gap, offline state or replay cannot be presented as current progress',()=>{
  const p=new WorkProgress(binding);let feed=p.connect();
  assert(feed.receive(first));feed.confirm(1);
  assert.equal(p.view().sync,'observed');
  feed.disconnect();feed.confirm(1);
  assert.match(p.view().text,/最新状態は未確認/);
  const old=feed;
  feed=p.connect();
  feed.confirm(1);assert.equal(p.view().sync,'observed');
  assert(!old.receive({...first,version:2,seq:2,phase:'closed'}));
  old.disconnect();assert.equal(p.view().sync,'observed');
  assert(!feed.receive({...first,version:3,seq:6}));
  feed.confirm(1);assert.equal(p.view().sync,'catching-up');
  feed.confirm(3);assert.equal(p.view().sync,'catching-up');
  assert(!feed.receive({...first,version:2,seq:4,host:'win'}));
  assert(feed.receive({...first,version:2,seq:4,phase:'uncertain'}));
  assert(!feed.receive({...first,version:3,seq:6}));
  assert(feed.receive({...first,version:3,seq:6,phase:'ready'}));
  const next={...first,version:4,seq:7,epoch:2,host:'win',agent:'claude'};
  assert(feed.receive(next));assert(!feed.receive(first));
  assert(feed.receive({...next,version:5,seq:8,phase:'closed'}));
  feed.confirm(5);assert.match(p.view().text,/採否は別途確認/);
});

test('filter foreign revisions, unapproved fields and late packets after revocation',()=>{
  const p=new WorkProgress(binding);let feed=p.connect();
  for(const patch of [{taskId:'b'},{revision:2},{project:'other'},{diary:'private'},{phase:'approved'}])
    assert(!feed.receive({...first,...patch}));
  assert(feed.receive(first));p.revoke();feed.disconnect();feed.confirm(1);
  assert(!feed.receive(first));
  assert.deepEqual(p.view(),{sync:'revoked',version:0,text:'進捗未確認'});
});
