// Read-only projection for one already authorized T3 submission. Transport,
// origin checks and permission renewal belong to the authenticated client.
type Binding = {project:string;taskId:string;revision:number};
type Phase = 'active'|'uncertain'|'ready'|'closed';
type Update = Binding & {seq:number;version:number;epoch:number;phase:Phase;host:string;agent:string};
const phases:Record<Phase,string>={
  active:'作業担当を割当済み', uncertain:'担当の終了を確認中', ready:'引き継ぎ先の受領待ち',
  closed:'担当作業終了（検証・採否は別途確認）',
};
function positive(n:number) {return Number.isSafeInteger(n)&&n>0;}
function identifier(s:string) {return typeof s==='string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(s);}

export class WorkProgress {
  readonly #scope:Binding;
  #last?:Update;
  #highest=0;
  #connection=0;
  #sync:'offline'|'catching-up'|'observed'|'revoked'='offline';

  constructor(scope:Binding) {
    if(!identifier(scope.project)||!identifier(scope.taskId)||!positive(scope.revision)) throw Error('Invalid submission');
    this.#scope={...scope};
  }

  connect() {
    if(this.#sync==='revoked')throw Error('Revoked subscription');
    const id=++this.#connection;
    this.#sync='catching-up';
    return {
      receive:(raw:unknown)=>id===this.#connection && this.#receive(raw),
      confirm:(version:number)=>{if(id===this.#connection)this.#confirm(version);},
      disconnect:()=>{if(id===this.#connection){this.#connection++;this.#sync='offline';}},
    };
  }
  revoke() {this.#connection++;this.#highest=0;this.#last=undefined;this.#sync='revoked';}

  // Project sequence numbers may skip unrelated tasks. Per-task versions may not.
  #receive(raw:unknown) {
    if(this.#sync==='revoked')return false;
    const x=raw as Update, scope=this.#scope, last=this.#last;
    if(!x||Object.keys(x).sort().join()!=='agent,epoch,host,phase,project,revision,seq,taskId,version'||
      x.project!==scope.project||x.taskId!==scope.taskId||x.revision!==scope.revision||
      !positive(x.seq)||!positive(x.epoch)||!positive(x.version)||!identifier(x.agent)||!identifier(x.host)||
      typeof x.phase!=='string'||!Object.hasOwn(phases,x.phase))return false;
    if(last && x.version<=last.version)return false;
    this.#highest=Math.max(this.#highest,x.version);
    this.#sync='catching-up';
    if(x.version!==(last?.version??0)+1 || x.seq<=(last?.seq??0))return false;
    if(!last) {
      if(x.phase!=='active'||x.epoch!==1)return false;
    } else if(last.phase==='ready') {
      if(x.phase!=='active'||x.epoch!==last.epoch+1)return false;
    } else if(last.phase==='closed'||last.host!==x.host||last.agent!==x.agent||last.epoch!==x.epoch||
        (last.phase==='uncertain' && x.phase!=='ready' && x.phase!=='closed'))return false;
    this.#last={...x};
    return true;
  }

  // Called only with a fresh per-task watermark from the same subscription.
  #confirm(version:number) {
    if(this.#sync==='revoked'||this.#sync==='offline')return;
    if(positive(version))this.#highest=Math.max(this.#highest,version);
    this.#sync=this.#last && this.#last.version===version && version===this.#highest?'observed':'catching-up';
  }

  view() {
    const x=this.#last;
    return {sync:this.#sync,version:x?.version??0,
      text:x ? (this.#sync==='observed'?'確認時点':'前回確認・最新状態は未確認')+' ／ '+phases[x.phase] : '進捗未確認'};
  }
}

// A full, scoped query result can skip intermediate observations. Unlike a
// worker delta this is never an assignment, execution token or approval.
export function taskObservation(raw:unknown, taskId:string, revision:number, previous:number) {
  if(raw===undefined && !previous)return null; // T1 servers predating T3.5.
  const x=raw as {schema:string;taskId:string;revision:number;version:number;observedAt:number};
  if(!x || Object.keys(x).sort().join()!=='observedAt,revision,schema,taskId,version' ||
     x.schema!=='negi-t3-observation/1'||x.taskId!==taskId||x.revision!==revision||
     !positive(x.version)||x.version<=previous||!positive(x.observedAt)||x.observedAt>8640000000000000)
    throw new Error('Unconfirmed T3 observation');
  return {version:x.version,observedAt:x.observedAt};
}
