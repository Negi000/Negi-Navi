import { DatabaseSync } from 'node:sqlite';
import { defaults, type Profile } from './domain.ts';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Store {
  db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),profile TEXT,focus INTEGER DEFAULT 0,revision INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS practices(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,label TEXT,trigger TEXT,body TEXT,status TEXT,previous INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS active_practice ON practices(project,trigger) WHERE status='active';
      CREATE TABLE IF NOT EXISTS experiences(practice INTEGER REFERENCES practices,task INTEGER REFERENCES tasks,at INTEGER,PRIMARY KEY(practice,task));
      CREATE TABLE IF NOT EXISTS dialogueCalls(id INTEGER PRIMARY KEY AUTOINCREMENT,at INTEGER NOT NULL,engine TEXT NOT NULL,cap INTEGER NOT NULL,input INTEGER,output INTEGER);
      CREATE INDEX IF NOT EXISTS dialogue_time ON dialogueCalls(at);
      CREATE TABLE IF NOT EXISTS turns(id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, user TEXT, answer TEXT, at INTEGER, mode TEXT, archived INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS turnRevisions(
        prior INTEGER PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
        successor INTEGER UNIQUE REFERENCES turns(id) ON DELETE SET NULL CHECK(successor>prior));
      CREATE TRIGGER IF NOT EXISTS archiveDetachedCorrection BEFORE DELETE ON turns
        BEGIN
          UPDATE turns SET archived=1 WHERE id=(SELECT successor FROM turnRevisions WHERE prior=OLD.id);
        END;
      CREATE VIEW IF NOT EXISTS revisionTurns AS
        SELECT t.*,r.prior IS NOT NULL AS revised,r.successor,b.prior AS predecessor
        FROM turns t LEFT JOIN turnRevisions r ON r.prior=t.id
        LEFT JOIN turnRevisions b ON b.successor=t.id;
      CREATE VIEW IF NOT EXISTS modelTurns AS
        SELECT * FROM revisionTurns WHERE revised=0 AND predecessor IS NULL;
      CREATE TABLE IF NOT EXISTS memories(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,kind TEXT,name TEXT,norm TEXT,value TEXT,source TEXT,at INTEGER,version INTEGER,UNIQUE(project,norm));
      CREATE TABLE IF NOT EXISTS diary(turn INTEGER PRIMARY KEY REFERENCES turns ON DELETE CASCADE,project TEXT,day TEXT,at INTEGER,stage TEXT,body TEXT,search TEXT,topic TEXT,version INTEGER DEFAULT 1);
      CREATE INDEX IF NOT EXISTS diary_subject ON diary(project,topic,turn);
      CREATE INDEX IF NOT EXISTS diary_recent ON diary(project,turn);
      CREATE TABLE IF NOT EXISTS support(project TEXT,day TEXT,turn INTEGER REFERENCES diary ON DELETE CASCADE,style TEXT,at INTEGER,PRIMARY KEY(project,day));
      CREATE TABLE IF NOT EXISTS ordinaryTurns(
        turn INTEGER PRIMARY KEY REFERENCES turns ON DELETE CASCADE,
        call INTEGER UNIQUE NOT NULL REFERENCES dialogueCalls ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS quietMemories(project TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS proposalSources(turn INTEGER PRIMARY KEY REFERENCES diary(turn) ON DELETE CASCADE,version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS echoes(turn INTEGER PRIMARY KEY REFERENCES turns ON DELETE CASCADE,
        project TEXT NOT NULL,day TEXT NOT NULL,at INTEGER NOT NULL,
        root INTEGER REFERENCES diary(turn) ON DELETE SET NULL,source INTEGER NOT NULL,revision TEXT);
      CREATE INDEX IF NOT EXISTS echoes_time ON echoes(project,at);
      CREATE INDEX IF NOT EXISTS echoes_root ON echoes(root);
      CREATE TABLE IF NOT EXISTS greetings(project TEXT PRIMARY KEY,day TEXT);
      CREATE TABLE IF NOT EXISTS activityLink(project TEXT PRIMARY KEY,digest TEXT UNIQUE,checked INTEGER,seen INTEGER,added INTEGER);
      CREATE TABLE IF NOT EXISTS expression(project TEXT PRIMARY KEY,level TEXT);
      CREATE TABLE IF NOT EXISTS inbox(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,source TEXT,speaker TEXT,body TEXT,fingerprint TEXT,at INTEGER,UNIQUE(project,fingerprint));
      CREATE TABLE IF NOT EXISTS ideas(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,source TEXT,speaker TEXT,body TEXT,key TEXT,turn INTEGER REFERENCES turns ON DELETE CASCADE,at INTEGER,origin INTEGER REFERENCES inbox ON DELETE CASCADE,UNIQUE(project,source,speaker,key));
      CREATE TABLE IF NOT EXISTS plans(id INTEGER PRIMARY KEY AUTOINCREMENT,leftId INTEGER REFERENCES ideas ON DELETE CASCADE,rightId INTEGER REFERENCES ideas ON DELETE CASCADE,title TEXT,goal TEXT,trial TEXT,success TEXT,later TEXT,at INTEGER);
      CREATE TABLE IF NOT EXISTS shareDrafts(
        id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL,
        plan INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        content TEXT NOT NULL, revision INTEGER NOT NULL, stamp TEXT NOT NULL,
        checkedAt INTEGER, UNIQUE(project,plan));
      CREATE INDEX IF NOT EXISTS share_recent ON shareDrafts(project,id);
      CREATE TABLE IF NOT EXISTS personalOutcomes(
        draft INTEGER PRIMARY KEY REFERENCES shareDrafts(id) ON DELETE CASCADE,
        project TEXT NOT NULL, remote TEXT NOT NULL, decision TEXT NOT NULL,
        result TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS personal_recent ON personalOutcomes(project,remote,at DESC,draft DESC);
      CREATE TRIGGER IF NOT EXISTS clear_personal_outcome AFTER UPDATE ON shareDrafts
        WHEN NEW.checkedAt IS NULL OR NEW.revision<>OLD.revision
        BEGIN DELETE FROM personalOutcomes WHERE draft=OLD.id; END;
      CREATE TABLE IF NOT EXISTS cycle(id INTEGER PRIMARY KEY CHECK(id=1),token TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS nightUsage(day TEXT PRIMARY KEY, task TEXT NOT NULL, judged INTEGER, generated INTEGER);
      CREATE TABLE IF NOT EXISTS reasoning(project TEXT,day TEXT,judged INTEGER,generated INTEGER,result TEXT,PRIMARY KEY(project,day));
      CREATE TABLE IF NOT EXISTS receipts(project TEXT,hash TEXT,PRIMARY KEY(project,hash));
      CREATE INDEX IF NOT EXISTS receipt_hash ON receipts(hash);
      CREATE INDEX IF NOT EXISTS idea_recent ON ideas(project,id);
      CREATE INDEX IF NOT EXISTS inbox_recent ON inbox(project,id);
      CREATE TABLE IF NOT EXISTS paused(project TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS traits(memory INTEGER PRIMARY KEY REFERENCES memories ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS candidates(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,name TEXT,norm TEXT,value TEXT,kind TEXT,origin TEXT,at INTEGER,UNIQUE(project,norm));
      CREATE TABLE IF NOT EXISTS versions(memory INTEGER REFERENCES memories ON DELETE CASCADE,version INTEGER,value TEXT,source TEXT,at INTEGER,PRIMARY KEY(memory,version));
      CREATE TABLE IF NOT EXISTS evidence(id INTEGER PRIMARY KEY,turn INTEGER REFERENCES turns ON DELETE CASCADE UNIQUE,lesson TEXT,at INTEGER,proposal INTEGER);
      CREATE TABLE IF NOT EXISTS proposals(id INTEGER PRIMARY KEY AUTOINCREMENT,lesson TEXT,axis TEXT,status TEXT,at INTEGER,previous INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS one_rule ON proposals(axis) WHERE status='active';
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,origin TEXT,body TEXT,due INTEGER,expires INTEGER,status TEXT DEFAULT 'pending',sent INTEGER,reason TEXT,day TEXT);
      CREATE TABLE IF NOT EXISTS timing(event INTEGER PRIMARY KEY REFERENCES events ON DELETE CASCADE,project TEXT,kind TEXT,rating TEXT,at INTEGER);
      CREATE INDEX IF NOT EXISTS timing_project ON timing(project,kind,at);
      CREATE TABLE IF NOT EXISTS dayQuiet(project TEXT PRIMARY KEY,day TEXT);
      CREATE TABLE IF NOT EXISTS dayStyle(project TEXT,axis TEXT,lesson TEXT,day TEXT,PRIMARY KEY(project,axis));
      CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT,body TEXT,nonce TEXT UNIQUE,at INTEGER,closed INTEGER DEFAULT 0,state TEXT DEFAULT 'unknown',observed INTEGER DEFAULT 0,expires INTEGER DEFAULT 0,lastPrompt TEXT DEFAULT '');
      CREATE TABLE IF NOT EXISTS wishes(
        root INTEGER PRIMARY KEY REFERENCES diary(turn) ON DELETE CASCADE,
        state TEXT NOT NULL DEFAULT 'wish', version INTEGER DEFAULT 0,
        event INTEGER REFERENCES events(id) ON DELETE SET NULL, offered TEXT, proposed INTEGER,
        task INTEGER REFERENCES tasks(id) ON DELETE SET NULL);
      CREATE INDEX IF NOT EXISTS diary_progress_time ON diary(at,project);
      CREATE TABLE IF NOT EXISTS wishPriority(
        root INTEGER PRIMARY KEY REFERENCES wishes(root) ON DELETE CASCADE, kind TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS wish_event ON wishes(event);
      CREATE TRIGGER IF NOT EXISTS wish_deleted AFTER DELETE ON wishes BEGIN
        UPDATE events SET status='cancelled' WHERE id=OLD.event AND status='unread';
      END;
      CREATE TRIGGER IF NOT EXISTS wish_changed AFTER UPDATE OF topic,stage ON diary
        WHEN NEW.topic!=OLD.topic OR NEW.stage!=OLD.stage BEGIN
        DELETE FROM wishes WHERE root=OLD.turn;
      END;
      CREATE TABLE IF NOT EXISTS sparks(
        seed INTEGER PRIMARY KEY REFERENCES ideas ON DELETE CASCADE, event INTEGER UNIQUE REFERENCES events ON DELETE CASCADE,
        refs TEXT, topic TEXT, state TEXT, at INTEGER, retry INTEGER DEFAULT 0);
      CREATE TRIGGER IF NOT EXISTS spark_removed AFTER DELETE ON sparks BEGIN
        DELETE FROM events WHERE id=OLD.event;
      END;
      CREATE TABLE IF NOT EXISTS indirectDrafts(event INTEGER PRIMARY KEY REFERENCES events ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS shortTrials(event INTEGER PRIMARY KEY REFERENCES events ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS outcomes(seed INTEGER PRIMARY KEY REFERENCES sparks(seed) ON DELETE CASCADE,result TEXT,at INTEGER,version INTEGER);
      CREATE TABLE IF NOT EXISTS observations(id INTEGER PRIMARY KEY AUTOINCREMENT, seed INTEGER REFERENCES sparks ON DELETE CASCADE,fingerprint TEXT,repo TEXT,tag TEXT,topic TEXT,day TEXT,at INTEGER,result TEXT,UNIQUE(seed,fingerprint,day));
      CREATE TABLE IF NOT EXISTS hypotheses(seed INTEGER PRIMARY KEY REFERENCES sparks ON DELETE CASCADE,goal TEXT,trial TEXT,success TEXT);
      CREATE TABLE IF NOT EXISTS trials(id INTEGER PRIMARY KEY AUTOINCREMENT,seed INTEGER REFERENCES sparks ON DELETE CASCADE,at INTEGER,result TEXT,detail TEXT);
      CREATE INDEX IF NOT EXISTS trial_history ON trials(seed,id DESC);
      CREATE TABLE IF NOT EXISTS commitments(memory INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,version INTEGER,state TEXT,last INTEGER);
      CREATE TABLE IF NOT EXISTS nights(
        project TEXT,day TEXT,at INTEGER,cutoff INTEGER,entries TEXT,PRIMARY KEY(project,day));
      CREATE TABLE IF NOT EXISTS discoveries(
        project TEXT,day TEXT,seed INTEGER REFERENCES ideas ON DELETE CASCADE,refs TEXT,score INTEGER,
        PRIMARY KEY(project,day),FOREIGN KEY(project,day) REFERENCES nights ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS night_sources ON ideas(project,speaker,at);
      CREATE INDEX IF NOT EXISTS night_diary ON diary(project,at);
      CREATE TABLE IF NOT EXISTS mobile(
        id INTEGER PRIMARY KEY CHECK(id=1), project TEXT, host TEXT, topic TEXT, active INTEGER DEFAULT 0,
        tested INTEGER DEFAULT 0,sinceId INTEGER DEFAULT 0,limitDaily INTEGER DEFAULT 2,
        startHour INTEGER DEFAULT 9,endHour INTEGER DEFAULT 20,adaptive INTEGER DEFAULT 1,
        pausedUntil INTEGER DEFAULT 0,updated INTEGER);
      CREATE TABLE IF NOT EXISTS deliveries(
        event INTEGER PRIMARY KEY REFERENCES events ON DELETE CASCADE,
        seq TEXT, state TEXT, attempts INTEGER, next INTEGER, at INTEGER, day TEXT);
      CREATE TABLE IF NOT EXISTS phone(id INTEGER PRIMARY KEY CHECK(id=1),project TEXT,origin TEXT,digest TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS tracking(task INTEGER PRIMARY KEY REFERENCES tasks ON DELETE CASCADE,code TEXT UNIQUE,source TEXT,digest TEXT,seq INTEGER DEFAULT 0,stamp INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY AUTOINCREMENT,task INTEGER REFERENCES tracking ON DELETE CASCADE,stage TEXT,body TEXT,at INTEGER,seq INTEGER,UNIQUE(task,seq));
      CREATE TABLE IF NOT EXISTS replies(report INTEGER PRIMARY KEY REFERENCES reports ON DELETE CASCADE,body TEXT,status TEXT);
      CREATE TABLE IF NOT EXISTS untracked(task INTEGER PRIMARY KEY REFERENCES tasks ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS dispatch(task INTEGER PRIMARY KEY REFERENCES tasks ON DELETE CASCADE, destination TEXT,status TEXT);
      CREATE INDEX IF NOT EXISTS turns_time ON turns(project,at,id);
      CREATE INDEX IF NOT EXISTS events_sent ON events(sent);
      -- Retain no project, text or IDs when a source vanishes. Notification limits
      -- still account for the interruption, including a push already in flight.
      CREATE TABLE IF NOT EXISTS retiredUsage(channel TEXT,day TEXT,sent INTEGER,spark INTEGER);
      CREATE TRIGGER IF NOT EXISTS account_removed_notice BEFORE DELETE ON events
      WHEN OLD.sent IS NOT NULL AND OLD.origin!='reminder' BEGIN
        INSERT INTO retiredUsage VALUES('local',OLD.day,OLD.sent,OLD.origin='spark');
        INSERT INTO retiredUsage SELECT 'phone',day,at,OLD.origin='spark' FROM deliveries
         WHERE event=OLD.id AND state IN ('sending','accepted','unknown');
      END;
      CREATE VIEW IF NOT EXISTS noticeUsage AS
        SELECT 'local' channel,day,sent,origin='spark' spark FROM events WHERE sent IS NOT NULL AND origin!='reminder'
        UNION ALL SELECT 'phone',d.day,d.at,e.origin='spark' FROM deliveries d JOIN events e ON e.id=d.event
        WHERE d.state IN ('sending','accepted','unknown') AND e.origin!='reminder'
        UNION ALL SELECT channel,day,sent,spark FROM retiredUsage;
      CREATE INDEX IF NOT EXISTS delivered_at ON deliveries(at);
      CREATE INDEX IF NOT EXISTS pending ON events(status,due);
      CREATE INDEX IF NOT EXISTS recent ON turns(project,id);
    `);
    // Materialized hypotheses can quote a source. Never retain that excerpt after an edit.
    for (const [table, kind, key] of [
      ['diary', 'journal', 'turn'],
      ['memories', 'memory', 'id'],
      ['ideas', 'idea', 'id'],
    ]) {
      for (const op of ['DELETE', 'UPDATE OF ' + (table === 'memories' ? 'value' : 'body')]) {
        this.db
          .exec(`CREATE TRIGGER IF NOT EXISTS retract_${table}_${op.split(' ')[0]} BEFORE ${op} ON ${table} BEGIN
        DELETE FROM hypotheses WHERE seed IN (SELECT s.seed FROM sparks s,json_each(s.refs) r
          WHERE json_extract(r.value,'$.kind')='${kind}' AND json_extract(r.value,'$.id')=OLD.${key});
        END;`);
      }
    }
    this.tx(() => {
      // Keep the original review and personal reflection intact until the owner
      // edits the draft. Only shareReady exposes an effective approval.
      const firstSourceCheck = !this.row("SELECT 1 FROM sqlite_master WHERE name='shareRechecks'");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS shareRechecks(
          draft INTEGER PRIMARY KEY REFERENCES shareDrafts(id) ON DELETE CASCADE);
        CREATE VIEW IF NOT EXISTS shareReady AS
          SELECT d.id,d.project,d.plan,d.revision,d.content,d.stamp,
            r.draft IS NOT NULL AS sourceChanged,
            CASE WHEN r.draft IS NULL THEN d.checkedAt END AS checkedAt
          FROM shareDrafts d LEFT JOIN shareRechecks r ON r.draft=d.id;
        CREATE VIEW IF NOT EXISTS revisedPlans AS
          SELECT p.id FROM plans p JOIN ideas i ON i.id IN (p.leftId,p.rightId)
          JOIN revisionTurns t ON t.id=i.turn WHERE t.revised OR t.predecessor IS NOT NULL;
        CREATE TRIGGER IF NOT EXISTS check_draft_origin AFTER INSERT ON shareDrafts
          WHEN EXISTS(SELECT 1 FROM revisedPlans WHERE id=NEW.plan)
          BEGIN INSERT OR IGNORE INTO shareRechecks VALUES(NEW.id); END;
      `);
      if (firstSourceCheck)
        this.run('INSERT INTO shareRechecks SELECT id FROM shareDrafts WHERE plan IN (SELECT id FROM revisedPlans)');
      const migrate = !this.row("SELECT 1 FROM sqlite_master WHERE type='table' AND name='interests'");
      const oldQuestions =
        !migrate && !this.row("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mutedQuestions'");
      this.db.exec(`
CREATE TABLE IF NOT EXISTS publicSignals(probe INTEGER PRIMARY KEY REFERENCES probes(at) ON DELETE CASCADE,signals TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS probes(at INTEGER PRIMARY KEY,repo TEXT NOT NULL,status TEXT NOT NULL,tag TEXT,published INTEGER,labels TEXT);
CREATE TABLE IF NOT EXISTS interests(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, at INTEGER NOT NULL,
 idea INTEGER UNIQUE REFERENCES ideas ON DELETE CASCADE,
 entry INTEGER UNIQUE REFERENCES diary(turn) ON DELETE CASCADE,
 closed INTEGER DEFAULT 0, CHECK(idea IS NOT NULL OR entry IS NOT NULL));
CREATE TABLE IF NOT EXISTS mutedQuestions(id INTEGER PRIMARY KEY REFERENCES interests ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS watch_recent ON interests(project,closed,at DESC);
CREATE TRIGGER IF NOT EXISTS watch_idea AFTER INSERT ON ideas
 WHEN NEW.speaker='本人' AND NEW.source!='日誌の問い' BEGIN
 INSERT INTO interests(project,at,idea) VALUES(NEW.project,NEW.at,NEW.id); END;
CREATE TRIGGER IF NOT EXISTS watch_entry AFTER INSERT ON diary
 WHEN NEW.stage IN ('stuck','next','tried') AND NEW.topic!='' BEGIN
 INSERT INTO interests(project,at,entry) VALUES(NEW.project,NEW.at,NEW.turn); END;
CREATE TRIGGER IF NOT EXISTS watch_edit AFTER UPDATE OF body,stage ON diary BEGIN
 DELETE FROM interests WHERE entry=NEW.turn;
 INSERT INTO interests(project,at,entry) SELECT NEW.project,NEW.at,NEW.turn WHERE NEW.stage IN ('stuck','next','tried') AND NEW.topic!=''; END;
CREATE TRIGGER IF NOT EXISTS watch_cleanup AFTER DELETE ON interests
 WHEN OLD.entry IS NOT NULL BEGIN
 DELETE FROM ideas WHERE id=OLD.idea AND source='日誌の問い'; END;

 CREATE TABLE IF NOT EXISTS connections(event INTEGER PRIMARY KEY REFERENCES events ON DELETE CASCADE,interest INTEGER REFERENCES interests ON DELETE CASCADE);
 `);
      // v0.22 used the same flag for user dismissal and automatic completion.
      if (oldQuestions)
        this.run(`INSERT OR IGNORE INTO mutedQuestions
        SELECT w.id FROM interests w JOIN diary d ON w.entry=d.turn WHERE w.closed=1
        AND NOT EXISTS(SELECT 1 FROM diary z WHERE z.project=d.project AND z.topic=d.topic
          AND z.stage='done' AND z.turn>d.turn)`);
      for (const [suffix, op] of [
        ['new', 'INSERT'],
        ['edit', 'UPDATE OF body,stage'],
      ]) {
        this.db
          .exec(` CREATE TRIGGER IF NOT EXISTS finish_question_${suffix} AFTER ${op} ON diary WHEN NEW.stage='done' BEGIN
 UPDATE interests SET closed=1 WHERE project=NEW.project AND entry IN
 (SELECT turn FROM diary WHERE project=NEW.project AND topic=NEW.topic AND turn<NEW.turn);
 UPDATE events SET status='cancelled' WHERE id IN
 (SELECT event FROM connections JOIN interests ON interests.id=connections.interest WHERE project=NEW.project AND closed=1) AND status IN ('prepared','unread');
 END;`);
      }

      if (migrate) {
        this.run(
          "INSERT OR IGNORE INTO interests(project,at,idea) SELECT project,at,id FROM ideas WHERE speaker='本人'",
        );
        this.run(
          "INSERT OR IGNORE INTO interests(project,at,entry) SELECT project,at,turn FROM diary WHERE stage IN ('stuck','next','tried') AND topic!=''",
        );
      }
    });
    this.run('INSERT OR IGNORE INTO settings(id,profile) VALUES(1,?)', JSON.stringify(defaults));
  }
  run(sql: string, ...args: (string | number | null)[]) {
    return this.db.prepare(sql).run(...args);
  }
  rows(sql: string, ...args: (string | number | null)[]): any[] {
    return this.db.prepare(sql).all(...args);
  }
  row(sql: string, ...args: (string | number | null)[]): any {
    return this.db.prepare(sql).get(...args);
  }
  profile(): Profile {
    return JSON.parse(this.row('SELECT profile FROM settings').profile);
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const x = fn();
      this.db.exec('COMMIT');
      return x;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  close() {
    this.db.close();
  }
}
