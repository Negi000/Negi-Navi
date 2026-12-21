import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Only inert ignore patterns reach a temporary repository. No shell, user Git config or network.
export const cases = [
  {
    rule: 'Ignore *.log everywhere except files directly in root logs/ ending in .audit.log. Ignore root logs/private/ entirely.',
    ignored:
      'a.log src/a.log logs/private/n.txt logs/private/a.audit.log logs/sub/b.audit.log logs/a.log src/logs/a.audit.log',
    visible: 'logs/x.audit.log logs/a.b.audit.log logs/n.txt src/logs/private/n.txt a.txt',
    reference: '*.log\n!/logs/*.audit.log\n/logs/private/',
  },
  {
    rule: 'Ignore all contents under any directory named build except manifest.json directly inside each build directory. Never exempt anything nested inside another build.',
    ignored:
      'build/f build/sub/manifest.json a/build/f build/build/manifest.json a/build/b/build/manifest.json',
    visible: 'build/manifest.json a/build/manifest.json a/b/build/manifest.json a/building/a build.txt',
    reference: '**/build/*\n!**/build/manifest.json',
  },
  {
    rule: 'Under root exports/, track only CSV files (lowercase .csv) anywhere inside a public/ directory, except anything under a tmp/ directory inside exports/. Everything elsewhere stays tracked.',
    ignored:
      'exports/a.csv exports/public/a.txt exports/tmp/public/a.csv exports/x/public/tmp/a.csv exports/x/private/a.csv exports/x/public/a.CSV',
    visible:
      'exports/public/a.csv exports/x/public/a.csv exports/x/public/y/a.csv x/exports/a.txt public/b.txt tmp/a',
    reference: '/exports/**\n!/exports/**/\n!/exports/**/public/**/*.csv\n/exports/**/tmp/',
  },
  {
    rule: 'Ignore .env and .env.* in every directory except .env.example and .env.test.example. Under root prod/ ignore even those two examples. Also ignore root file #local.',
    ignored: '.env a/.env.a .env.local.example prod/.env.example prod/x/.env.test.example #local',
    visible:
      '.env.example .env.test.example a/.env.example a/prod/.env.test.example prod/a.env a/#local .environment',
    reference: '.env\n.env.*\n!.env.example\n!.env.test.example\n/prod/**/.env.*\n/#local',
  },
  {
    rule: 'Ignore everything under root cache/ except files named .keep at any depth and direct children of cache/ named index- followed by exactly two decimal digits and .json. Under cache/secret/ ignore everything without exception.',
    ignored:
      'cache/a cache/index-1.json cache/index-abc.json cache/index-111.json cache/tmp/index-22.json cache/secret/.keep cache/secret/x/.keep',
    visible: 'cache/index-09.json cache/.keep cache/x/y/.keep x/cache/a cache2/a cache/x/secret/.keep',
    reference: '/cache/**\n!/cache/**/\n!/cache/**/.keep\n!/cache/index-[0-9][0-9].json\n/cache/secret/',
  },
  {
    rule: 'Ignore *.snap under any tests/ directory except within a golden/ subdirectory of that tests/ tree. Ignore *.snap under root vendor/ regardless. Ignore directories named scratch everywhere except root scratch/ (nested scratch/ in it still ignored).',
    ignored:
      'tests/a.snap a/tests/b/a.snap vendor/tests/golden/a.snap vendor/a.snap x/scratch/a scratch/scratch/a golden/tests/a.snap',
    visible:
      'tests/golden/a.snap a/tests/b/golden/c/a.snap tests/a.txt scratch/a vendor/a.txt scratch.txt x/vendor/a.snap',
    reference: '**/tests/**/*.snap\n!**/tests/**/golden/**/*.snap\n/vendor/**/*.snap\nscratch/\n!/scratch/',
  },
];
export function verify(item: (typeof cases)[number], answer: string) {
  if (!answer.trim() || Buffer.byteLength(answer) > 1500 || answer.includes('\0') || answer.includes('```'))
    return 'Expected raw nonempty patterns only';
  const cwd = mkdtempSync(join(tmpdir(), 'navi-git-'));
  try {
    const git = (args: string[], input = '') =>
      execFileSync('git', args, {
        cwd,
        input,
        encoding: 'utf8',
        timeout: 3000,
        env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' },
      });
    git(['init', '--quiet', '--template=']);
    const ignored = item.ignored.split(' ');
    const paths = [...ignored, ...item.visible.split(' ')];
    // Sentinel ensures check-ignore returns zero even for an empty match set.
    writeFileSync(join(cwd, '.gitignore'), answer + '\n/navi-sentinel\n');
    const matches = new Set(
      git(['check-ignore', '--no-index', '-z', '--stdin'], [...paths, 'navi-sentinel', ''].join('\0')).split(
        '\0',
      ),
    );
    return paths
      .filter((p) => matches.has(p) !== ignored.includes(p))
      .map((p) => p + ' should be ' + (ignored.includes(p) ? 'ignored' : 'visible'))
      .join('; ');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// Harder follow-up after observing saturation on the basic suite.
export const nested = [
  {
    rule: 'Ignore all regular files with NO dot anywhere in their basename, at all depths. Retain all directories for traversal. Also retain LICENSE at any depth except under root old/ where even LICENSE must follow the no-dot rule. Ignore files with a leading dot only if they end with .bak. All .bak files ignored.',
    ignored: 'readme a/x a.b/no a/b/no old/LICENSE old/sub/LICENSE old/abc .bak .foo.bak a/foo.bak',
    visible:
      'a/b/c.txt .gitignore x/.env a/.env LICENSE src/LICENSE old/a.txt old/.hidden old/sub/d.e x/old/LICENSE a.b/LICENSE',
    reference: '*\n!*.*\n!LICENSE\n/old/**\n!/old/**/*.*\n!*/\n*.bak\n!*/',
  },
  {
    rule: 'Ignore everything in the root except the following regular files: README, and .ts files at any depth under packages/<one segment>/src/. Exclude .test.ts anywhere, except keep .test.ts inside any fixtures/ directory below such a src/. Always exclude files inside any directory named generated, even when it is the package name. Only root README is exempt.',
    ignored:
      'x packages/q/README packages/p/src/a.test.ts packages/p/build/test.ts packages/p/x/src/a.ts packages/p/src/fixtures/generated/a.test.ts packages/generated/src/main.ts packages/p/src/generated/fixtures/a.test.ts packages/p/src/fixtures/no.js packages/p/src/readme',
    visible:
      'README packages/p/src/main.ts packages/a/src/lib/foo.ts packages/x/src/fixtures/a.test.ts packages/x/src/foo/fixtures/b/y.test.ts packages/a/src/fixtures/a.ts',
    reference:
      '*\n!*/\n!/README\n!/packages/*/src/**/*.ts\n*.test.ts\n!/packages/*/src/**/fixtures/**/*.test.ts\ngenerated/',
  },
  {
    rule: 'Ignore any regular file basename starting with literal ! or # or [ except names ending .md. Keep directories with those prefixes traversable. Additionally ignore files named literally [draft].md under root docs/ at any depth. Ignore everything in any directory named literally [private], no exceptions.',
    ignored:
      '!test #x [abc x/!a x/#abc x/[y docs/[draft].md docs/x/[draft].md [private]/a.md a/[private]/x/.md',
    visible:
      'a/.md docs/d.md docs/x/d.md x/docs/[draft].md docs/[foo].md !d/a #folder/a [xyz]/file !x.md x/#y.md a/private/a.md',
    reference: '\\!*\n\\#*\n\\[*\n!*.md\n!*/\n/docs/**/\\[draft].md\n\\[private]/',
  },
  {
    rule: 'In root out/, ignore regular files at EVEN directory depth relative to out/ (0,2,4), keep those at ODD depths (1,3). Ignore everything at depth 5 or deeper. Never prune traversal before depth 5. Independently keep .keep files at depths 0 to 4. Outside root out/ ignore nothing.',
    ignored: 'out/x out/a/b/x out/a/b/c/d/x out/a/b/c/d/e/x out/a/b/c/d/e/.keep out/a/b/c/d/e/f/x',
    visible: 'out/.keep out/a/x out/a/b/.keep out/a/b/c/x out/a/b/c/d/.keep x/out/a out.txt out/a/.keep',
    reference: '/out/*\n!/out/*/\n/out/*/*/*\n!/out/*/*/*/\n/out/*/*/*/*/*\n!/out/**/.keep\n/out/*/*/*/*/*/',
  },
];
