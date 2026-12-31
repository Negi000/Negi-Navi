import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { responses, type Provider } from './core.ts';
import { DialogueError } from './dialogue.ts';
import { check } from './domain.ts';

export type PhoneOpenAI = { model: string; ready: () => boolean; provider: Provider };

// The key is local to the Windows account running Navi. Only the child process's
// private pipe carries plaintext, never a command argument or a browser request.
const decrypt = String.raw`
$ErrorActionPreference = 'Stop'
$s = Get-Content -LiteralPath $env:NAVI_KEY_FILE -Encoding ASCII | ConvertTo-SecureString
$p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p); $s.Dispose() }
`;
async function windowsKey(file: string) {
  const { stdout } = await promisify(execFile)(
    join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', decrypt],
    {
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 4096,
      env: {
        SystemRoot: process.env.SystemRoot,
        USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        NAVI_KEY_FILE: file,
      },
    },
  ).catch(() => ({ stdout: '' }));
  if (!/^sk-[A-Za-z0-9_-]+$/.test(stdout))
    throw new DialogueError('WindowsでNavi用のOpenAIキーを設定し直してください。');
  return stdout;
}

export function phoneOpenAI(env: NodeJS.ProcessEnv): PhoneOpenAI | undefined {
  const key = env.NAVI_PHONE_OPENAI_KEY;
  const file = process.platform === 'win32' && env.NAVI_PHONE_OPENAI_DPAPI === '1' && env.LOCALAPPDATA
    ? join(env.LOCALAPPDATA, 'Negi-Navi', 'phone-openai.dpapi')
    : undefined;
  if (!key && !file) return;
  const model = env.NAVI_PHONE_OPENAI_MODEL || 'gpt-6-luna';
  check(/^gpt-[a-z0-9.-]{1,72}$/.test(model), 'スマホ用のOpenAIモデル名を確認してください。');
  return {
    model,
    ready: () => !!key || (!!file && existsSync(file)),
    provider: async (prompt) => responses(key || await windowsKey(file!), model, 'medium')(prompt),
  };
}
