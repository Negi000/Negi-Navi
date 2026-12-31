import { revisionResults } from './turn-revisions.ts';
import { randomUUID } from 'node:crypto';
import { conversationContext } from './conversation-context.ts';
import { shareCommand } from './sharing.ts';
import { fromEnv, type Participant } from './participant.ts';
import { dialogueLimits } from './dialogue.ts';
import { readLimits } from './deliberation.ts';
import { runCycle } from './agenda.ts';
import { decisionsAPI } from './thinking.ts';
import { Progress } from './progress.ts';
import { Phone, phoneServer } from './phone.ts';
import { phoneOpenAI } from './phone-openai.ts';
import { Mobile, relay } from './mobile.ts';
import { refreshGit } from './sparks.ts';
import { pairActivity, receiveActivity } from './activity.ts';
import { scanner } from './collect.ts';
import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Navi, responses, geminiResponses, reviewBeforeModel } from './core.ts';
import { check, InputError, str, number } from './domain.ts';

const files = new Map([
  ['/', 'index.html'],
  ['/vendor/qrcode.js', 'vendor/qrcode.js'],
  ['/development-labels.js', 'development-labels.js'],
  ['/app.js', 'app.js'],
  ['/team-meeting.js', 'team-meeting.js'],
  ['/team-space.js', 'team-space.js'],
  ['/app.css', 'app.css'],
  ['/source.zip', '../Negi-Navi.zip'],
]);
export function serve(
  core: Navi,
  watch?: ReturnType<typeof scanner>,
  mobile = new Mobile(core, relay()),
  phone?: Phone,
  participant?: Participant,
) {
  if (phone) phone.participant = participant;
  const busy = new Set<string>();
  const previews = new Map<string, { token: string; digest: string; expires: number; share: boolean }>();
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
    const json = (data: unknown, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const host = '127.0.0.1:' + req.socket.localPort;
    const bridge =
      req.url === '/gemini-activity' && /^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin ?? '');
    if (
      req.headers.host !== host ||
      (!bridge && req.headers.origin && req.headers.origin !== 'http://' + host)
    )
      return json({ error: 'local only' }, 403);
    try {
      const path = req.url ?? '';
      const asset = files.get(path);
      if (req.method === 'GET' && asset) {
        const bytes = await readFile(new URL('../web/' + asset, import.meta.url));
        res.setHeader(
          'Content-Type',
          asset.endsWith('zip')
            ? 'application/zip'
            : asset.endsWith('js')
              ? 'text/javascript'
              : asset.endsWith('css')
                ? 'text/css'
                : 'text/html; charset=utf-8',
        );
        if (asset.endsWith('zip'))
          res.setHeader('Content-Disposition', 'attachment; filename="Negi-Navi.zip"');
        res.end(bytes);
        return;
      }
      if (
        req.method !== 'POST' ||
        (!bridge && path !== '/api') ||
        req.headers['content-type'] !== 'application/json' ||
        (bridge ? typeof req.headers['x-activity-key'] !== 'string' : req.headers['x-navi'] !== '1')
      )
        return json({ error: 'unsupported' }, 403);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        check(size <= (bridge ? 512 * 1024 : 32768));
        chunks.push(chunk);
      }
      const a = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (bridge) return json(receiveActivity(core, req.headers['x-activity-key'] as string, a));
      const project = str(a.project, 60);
      if (a.op === 'sharing') return json({ value: shareCommand(core, project, a) });
      if (a.op === 't2Meeting' || a.op === 't2Agenda' || a.op === 't3Development' || a.op === 't1Activity' || a.op === 't1Space' || a.op === 't1Mode' || a.op === 't1Opinion') {
        check(participant?.project === project && participant);
        return json({ value: await participant.command(a) });
      }
      if (typeof a.op === 'string' && a.op.startsWith('mobile'))
        return json({ value: await mobile.command(project, a) });
      if (a.op === 'phonePair' || a.op === 'phoneRemove') {
        check(phone && phone.project === project);
        return json({ value: a.op === 'phonePair' ? phone.pair() : phone.remove() });
      }
      if (a.op === 'pairActivity') return json({ value: pairActivity(core, project) });
      if (a.op === 'unlinkActivity') {
        core.run('DELETE FROM activityLink WHERE project=?', project);
        return json({ value: '解除しました。拡張機能の自動確認も停止してください。' });
      }
      if (a.op === 'package')
        return json({ available: existsSync(new URL('../Negi-Navi.zip', import.meta.url)) });
      if (a.op === 'view')
        return json({
          participant: participant?.project === project ? participant.view() : null,
          phone: phone?.project === project ? phone.status() : null,
          mobile: mobile.status(project),
          activity: core.row('SELECT checked,seen,added FROM activityLink WHERE project=?', project) ?? null,
          ...core.view(project, a.query ? str(a.query, 120) : ''),
          watch: watch?.status.project === project ? watch.status : null,
        });
      if (a.op === 'refine' && a.confirm === true)
        return json({ value: await core.refine(project, a.left, a.right) });
      if (a.op === 'revisionResults')
        return json(revisionResults(core, project, a.lookupId, a.page));
      if (a.op === 'contextPreview') {
        check(core.provider && a.ai === true && a.engine === 'api');
        const { history, stats, digest, cap } = conversationContext(
          core,
          project,
          a.auto === true ? 'auto-api' : 'api',
          str(a.text, 2000),
        );
        const token = randomUUID();
        for (const [k, v] of previews) if (v.expires <= Date.now()) previews.delete(k);
        previews.set(project, { token, digest, expires: Date.now() + 120000, share: a.shareDiary === true });
        return json({ token, history, stats, cap });
      }
      if (a.op === 'chat') {
        let confirmed: string | typeof reviewBeforeModel | undefined;
        if (a.extended === true && a.prepare === true) {
          check(a.engine === 'api' && a.ai === true && !a.contextToken);
          confirmed = reviewBeforeModel;
        } else if (a.extended === true) {
          const preview = previews.get(project);
          check(
            a.ai === true &&
              a.engine === 'api' &&
              preview &&
              preview.token === a.contextToken &&
              preview.expires > Date.now() &&
              preview.share === (a.shareDiary === true),
            '履歴を再確認してください。',
          );
          previews.delete(project);
          confirmed = preview.digest;
        }
        check(!busy.has(project), '応答を待ってください。');
        busy.add(project);
        try {
          return json(
            await core.chat(
              project,
              a.text,
              a.ai === true,
              a.shareDiary === true,
              a.engine === 'gemini',
              a.ai === true && a.auto === true ? {} : undefined,
              confirmed,
            ),
          );
        } finally {
          busy.delete(project);
        }
      }
      const value = core.command(project, a);
      core.tick();
      json({ value });
    } catch (err) {
      json(
        {
          error:
            err instanceof InputError ? err.message : '処理できませんでした。設定と入力を確認してください。',
        },
        400,
      );
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const port = number(Number(process.env.NAVI_PORT ?? 4791), 1, 65535);
  const model = process.env.NAVI_MODEL,
    key = process.env.OPENAI_API_KEY;
  const core = new Navi(
    process.env.NAVI_DB || fileURLToPath(new URL('../data/navi.sqlite', import.meta.url)),
    Date.now,
    key && model ? responses(key, model) : undefined,
  );
  core.limits = readLimits(process.env);
  core.dialogueLimits = dialogueLimits(process.env);
  if (process.env.GEMINI_API_KEY && process.env.NAVI_GEMINI_MODEL)
    core.gemini = geminiResponses(process.env.GEMINI_API_KEY, process.env.NAVI_GEMINI_MODEL);
  const folder = process.env.NAVI_INBOX ?? fileURLToPath(new URL('../data/inbox/', import.meta.url));
  if (process.env.NAVI_INBOX === undefined) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const hasRemote = process.env.NAVI_DRIVE || process.env.NAVI_DOT_DOC;
  const watch =
    folder || hasRemote
      ? scanner(
          core,
          folder,
          str(process.env.NAVI_INBOX_PROJECT || 'ホーム', 60),
          process.env.NAVI_DRIVE,
          process.env.NAVI_DOT_DOC,
        )
      : undefined;
  const modelName = process.env.NAVI_NIGHT_PROVIDER;
  const nightProject = process.env.NAVI_NIGHT_PROJECT;
  const ask = modelName === 'gemini' ? core.gemini : modelName === 'openai' ? core.provider : undefined;
  const judge = process.env.NAVI_NIGHT_DECISIONS;
  if (judge && (judge !== 'openai' || !key || !nightProject || !ask))
    throw new Error('夜間判定には openai とそのキー、夜間の案件・生成モデルの設定が必要です。');
  if (nightProject && ask)
    core.nightEngine = {
      project: str(nightProject, 60),
      ask,
      values: process.env.NAVI_NIGHT_VALUES === '1',
      compare: process.env.NAVI_NIGHT_COMPARE === '1',
      judge: judge && key ? decisionsAPI(key) : undefined,
    };
  if (process.env.NAVI_RESEARCH_PROJECT)
    core.research = {
      project: str(process.env.NAVI_RESEARCH_PROJECT, 60),
      compare: process.env.NAVI_RESEARCH_COMPARE !== '0',
      ai: process.env.NAVI_RESEARCH_AI === '1',
    };
  const repo = process.env.NAVI_DEV_REPO;
  const dev = process.env.NAVI_DEV_PROJECT;
  const readGit = async () => {
    if (!repo || !dev) return;
    try {
      await refreshGit(core, repo, str(dev, 60));
    } catch {
      console.error('開発リポジトリを読み取れません。日誌と依頼を使います。');
    }
  };
  if (repo && dev) await readGit();
  const gitTimer = repo && dev ? setInterval(() => void readGit(), 900000) : undefined;
  const url = process.env.NAVI_NTFY_SERVER;
  const mobile = new Mobile(core, relay(url, url ? process.env.NAVI_NTFY_TOKEN : undefined));
  const origin = process.env.NAVI_PHONE_ORIGIN;
  const phone = origin
    ? new Phone(
        core,
        str(process.env.NAVI_PHONE_PROJECT, 60),
        origin,
        process.env.NAVI_TEAMS_MASTER,
        fetch,
        Number(process.env.NAVI_TEAMS_PORT ?? 8787),
      )
    : undefined;
  if (phone) phone.openAI = phoneOpenAI(process.env);
  if (phone && process.env.NAVI_TEAMS_CHAT_LOG) {
    phone.progress = new Progress(
      core,
      phone.project,
      str(phone.target, 64),
      process.env.NAVI_TEAMS_CHAT_LOG,
      phone.teamsPort,
    );
    phone.progress.scan();
  }
  const pocket = phone ? phoneServer(phone) : undefined;
  if (phone) mobile.phoneLink = (p, s) => phone.link(p, s);
  pocket?.listen(4792, '127.0.0.1');
  const participant = fromEnv(core, process.env);
  const server = serve(core, watch, mobile, phone, participant);
  void participant?.tick();
  const deliver = () => void mobile.pump().catch(() => console.error('スマホ通知の状態を確認してください。'));
  if (watch) void watch.scan();
  const sync = watch ? setInterval(() => void watch.scan(), hasRemote ? 900000 : 60000) : undefined;
  core.tick();
  deliver();
  let pending: Promise<void> | undefined;
  let lastLookupCheck = -Infinity;
  const reflect = () => {
    if (pending) return;
    const lookupDue = core.now() - lastLookupCheck >= 900000;
    if (lookupDue) lastLookupCheck = core.now();
    pending = runCycle(core, lookupDue)
      .catch(() => console.error('外部処理を見送り、端末内の案を使用します。'))
      .finally(() => {
        pending = undefined;
      });
  };
  const enabled = core.nightEngine || core.research;
  if (enabled) reflect();
  const reflectionTimer = enabled ? setInterval(reflect, core.nightEngine ? 300000 : 900000) : undefined;
  const timer = setInterval(() => {
    try {
      void participant?.tick();
      phone?.progress?.scan();
      core.tick();
      deliver();
    } catch {
      console.error('通知処理を次回再試行します。');
    }
  }, 5000);
  server.listen(port, '127.0.0.1', () => console.log('Negi-Navi  http://127.0.0.1:' + port));
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, async () => {
      clearInterval(reflectionTimer);
      clearInterval(timer);
      clearInterval(gitTimer);
      clearInterval(sync);
      await participant?.close();
      await pending;
      if (pocket) pocket.close(() => server.close(() => core.close()));
      else server.close(() => core.close());
    });
}
