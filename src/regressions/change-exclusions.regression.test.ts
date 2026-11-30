import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import { type TempRepository, withTempRepository } from '../helpers/temp-repo.js';

const project = 'packages/app';
const testFile = 'tests/App.test.ts';
const relay = `${project}/src/relay.ts`;
const source = `${project}/src/value.ts`;
const report = 'test-results.json';
const discoveryMarker = 'vitest-config-loaded';
const exclusions = [
  { path: 'README.md', rule: 'README.md' },
  { path: relay, rule: 'packages/*/src/relay.ts' },
  { path: `${project}/${testFile}`, rule: 'packages/**/App.test.ts' },
];

async function writeConsumer(repo: TempRepository, value: number) {
  await repo.write(
    `${project}/${testFile}`,
    `import { expect, test } from 'vitest';
     import { value } from '../src/relay.js';
     test('transitive consumer', () => expect(value).toBe(${value}));`,
  );
}

async function prepareComparison(repo: TempRepository, changeSource: boolean) {
  await repo.linkNodeModules();
  await repo.write(
    'forge.config.json',
    JSON.stringify({
      version: '1.0.0',
      selection: { exclude: exclusions.map(({ rule }) => rule) },
      roots: { apps: { app: { path: project, sources: ['src'], tests: ['tests'] } } },
      adapters: { ts: { type: 'typescript' } },
      runners: { vitest: { type: 'vitest' } },
      targets: { apps: { tests: { root: 'apps.app', adapter: ['ts'], runner: ['vitest'] } } },
    }),
  );
  await repo.write(
    `${project}/vitest.config.mjs`,
    `import { writeFileSync } from 'node:fs';
     writeFileSync(new URL('./${discoveryMarker}', import.meta.url), 'loaded');
     export default {
       test: {
         include: ['tests/**/*.test.ts'],
         maxWorkers: 1,
         reporters: ['json'],
         outputFile: '${report}',
       },
     };`,
  );
  await repo.write('README.md', '# Before');
  await repo.write(source, 'export const value = 1;');
  await repo.write(relay, "export { value } from './value.js';");
  await writeConsumer(repo, 1);
  await repo.write(
    `${project}/tests/Unrelated.test.ts`,
    `import { expect, test } from 'vitest';
     test('unrelated failure sentinel', () => expect(true).toBe(false));`,
  );

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo.root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Forge Test');
  git('config', 'user.email', 'forge@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  // Keep the exclusion policy fixed across the comparison.
  git('add', '--', 'forge.config.json', 'README.md', project);
  git('commit', '-qm', 'Seed package and configure change exclusions');

  await repo.write('README.md', '# After');
  await repo.write(relay, "// Excluded as a change trigger.\nexport { value } from './value.js';");
  if (changeSource) {
    await repo.write(source, 'export const value = 2;');
    await writeConsumer(repo, 2);
  }
  git('add', '--', 'README.md', project);
  git('commit', '-qm', 'Modify fixture inputs');
}

function runForge(repo: TempRepository, command: 'plan' | 'run') {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', resolve('src/index.ts'), command, '--from', 'HEAD~1', '--to', 'HEAD'],
    { cwd: repo.root, encoding: 'utf8', timeout: 20_000 },
  );
  expect(result.error).toBeUndefined();
  return result;
}

function expectConfiguredExclusions(output: string, expected: typeof exclusions) {
  expect(output).toContain('Excluded changes (configured intent):');
  for (const { path, rule } of expected) {
    expect(output).toContain(`  modified\t${path}\n    Rule: ${rule}\n    Source: forge.config.json\n`);
  }
}

async function expectConsumerExecution(repo: TempRepository) {
  const result = JSON.parse(await readFile(repo.path(project, report), 'utf8')) as {
    numTotalTests: number;
    testResults: { name: string; assertionResults: { title: string; status: string }[] }[];
  };
  expect(result.numTotalTests).toBe(1);
  expect(result.testResults.map(({ name }) => relative(repo.path(project), name).split(sep).join('/'))).toEqual([
    testFile,
  ]);
  expect(result.testResults[0].assertionResults).toMatchObject([{ title: 'transitive consumer', status: 'passed' }]);
}

describe('Configured change exclusions', () => {
  it('reports excluded triggers and still follows the excluded test and import to an active source', async () => {
    await withTempRepository('forge-change-exclusions-mixed-', async (repo) => {
      await prepareComparison(repo, true);

      const native = spawnSync(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run', testFile], {
        cwd: repo.path(project),
        encoding: 'utf8',
        timeout: 20_000,
      });
      expect(native.error).toBeUndefined();
      expect(native.status, native.stdout + native.stderr).toBe(0);
      await expectConsumerExecution(repo);
      await unlink(repo.path(project, report));

      const plan = runForge(repo, 'plan');
      expect(plan.status, plan.stdout + plan.stderr).toBe(0);
      expect(plan.stdout).toContain('Detected 4 changed files');
      expect(plan.stdout).toContain('Mapped changes: 1\n  Excluded changes: 3\n  Unmapped changes: 0');
      expect(plan.stdout).toContain(`Selected tests:\n  ${project}/${testFile}\n\n`);
      expectConfiguredExclusions(plan.stdout, exclusions);

      const run = runForge(repo, 'run');
      expect(run.status, run.stdout + run.stderr).toBe(0);
      expectConfiguredExclusions(run.stdout, exclusions);
      await expectConsumerExecution(repo);
    });
  }, 60_000);

  it('reports an exclusions-only comparison without discovering or running tests', async () => {
    await withTempRepository('forge-change-exclusions-only-', async (repo) => {
      await prepareComparison(repo, false);

      for (const command of ['plan', 'run'] as const) {
        const result = runForge(repo, command);
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expectConfiguredExclusions(result.stdout, exclusions.slice(0, 2));
        expect(result.stdout).toContain('Execution: not-run (all changes excluded by configuration).');
      }
      await expect(readFile(repo.path(project, discoveryMarker), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(repo.path(project, report), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    });
  }, 60_000);
});
