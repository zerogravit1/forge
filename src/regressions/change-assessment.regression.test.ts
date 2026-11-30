import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { type TempRepository, withTempRepository } from '../helpers/temp-repo.js';

const report = 'forge-results.json';
const originPath = 'app/src/value.ts';
const destinationPath = 'docs/src/value.ts';

async function configure(repo: TempRepository, projects: string[], exclude: string[] = []) {
  await repo.linkNodeModules();
  await repo.write(
    'forge.config.json',
    JSON.stringify({
      version: '1.0.0',
      selection: { exclude },
      roots: {
        apps: Object.fromEntries(projects.map((path) => [path, { path, sources: ['src'], tests: ['tests'] }])),
      },
      adapters: { ts: { type: 'typescript' } },
      runners: { vitest: { type: 'vitest' } },
      targets: {
        apps: Object.fromEntries(
          projects.map((project) => [
            project,
            {
              root: `apps.${project}`,
              adapter: ['ts'],
              runner: ['vitest'],
              execution: { onUnmappedChanges: 'full-target' },
            },
          ]),
        ),
      },
    }),
  );
  for (const project of projects) {
    await repo.write(
      `${project}/vitest.config.mjs`,
      `export default { test: { maxWorkers: 1, reporters: ['json'], outputFile: '${report}' } };`,
    );
  }

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo.root, encoding: 'utf8' }).trimEnd();
  git('init', '-q');
  git('config', 'user.name', 'Forge Test');
  git('config', 'user.email', 'forge@example.invalid');
  git('config', 'commit.gpgsign', 'false');

  function commit(message: string) {
    // Explicit paths keep the linked dependencies and runner reports outside the comparison.
    git('add', '-u');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }

  return { git, commit };
}

async function writeConsumer(repo: TempRepository, project: string) {
  await repo.write(
    `${project}/tests/Consumer.test.ts`,
    `import { expect, test } from 'vitest';
     import { value } from '../src/value.js';
     test('${project} consumer', () => expect(value).toBe(42));`,
  );
}

function runNode(cwd: string, args: string[]) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 20_000 });
  expect(result.error).toBeUndefined();
  return result;
}

function runForge(repo: TempRepository, command: 'plan' | 'run', from = 'HEAD~1', to = 'HEAD') {
  return runNode(repo.root, ['--import', 'tsx', resolve('src/index.ts'), command, '--from', from, '--to', to]);
}

function runNativeVitest(repo: TempRepository, project: string) {
  return runNode(repo.path(project), [resolve('node_modules/vitest/vitest.mjs'), 'run', '--reporter=verbose']);
}

async function expectNoRunnerReport(repo: TempRepository, project: string) {
  await expect(readFile(repo.path(project, report), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('Change assessment integrity', () => {
  it('retains the configured exclusion and marks unfinished work when actual Vitest discovery fails', async () => {
    await withTempRepository('forge-assessment-discovery-', async (repo) => {
      const { git, commit } = await configure(repo, ['app'], ['docs/**']);
      await repo.write(originPath, 'export const value = 41;');
      await writeConsumer(repo, 'app');
      await repo.write('app/vitest.config.mjs', "throw new Error('discovery review sentinel');");
      await repo.write('docs/notes.md', '# Before');
      git('add', '--', 'forge.config.json', 'app', 'docs');
      commit('Seed target and exclusion rule');
      await repo.write(originPath, 'export const value = 42;');
      await repo.write('docs/notes.md', '# After');
      commit('Change source and excluded documentation');

      for (const command of ['plan', 'run'] as const) {
        const result = runForge(repo, command);
        expect(result.status, result.stdout + result.stderr).toBe(1);
        expect(result.stderr).toContain('discovery review sentinel');
        expect(result.stdout).toContain('Excluded changes (configured intent):');
        expect(result.stdout).toContain(
          '  modified\tdocs/notes.md\n    Rule: docs/**\n    Source: forge.config.json\n',
        );
        expect(result.stdout).toMatch(/app\/src\/value\.ts[^\n]*apps\.app: unassessed/);
        expect(result.stdout).toContain('Unassessed changes: 1');
        expect(result.stdout).toContain('Unmapped changes: 0');
        expect(result.stdout).toContain('Execution: not-run (selection assessment unfinished).');
        expect(result.stderr).toContain('Discovery failed for target apps.app:');
      }
      await expectNoRunnerReport(repo, 'app');
    });
  }, 60_000);

  it('blocks an active cross-target rename whose former consumer independently fails', async () => {
    await withTempRepository('forge-assessment-rename-', async (repo) => {
      const { git, commit } = await configure(repo, ['app', 'docs'], ['docs/**']);
      await repo.write(originPath, 'export const value = 42;');
      await writeConsumer(repo, 'app');
      await repo.write('docs/src/anchor.ts', 'export const anchor = true;');
      await repo.write(
        'docs/tests/Consumer.test.ts',
        `import { expect, test } from 'vitest';
         test('destination baseline', () => expect(true).toBe(true));`,
      );
      git('add', '--', 'forge.config.json', 'app', 'docs');
      commit('Seed passing targets and destination-only exclusion');
      const before = runNativeVitest(repo, 'app');
      expect(before.status, before.stdout + before.stderr).toBe(0);
      expect(before.stdout).toContain('app consumer');

      git('mv', '--', originPath, destinationPath);
      await writeConsumer(repo, 'docs');
      commit('Rename source and wire its destination consumer');
      expect(git('diff', '--find-renames', '--name-status', 'HEAD~1', 'HEAD')).toContain(
        `R100\t${originPath}\t${destinationPath}`,
      );

      const former = runNativeVitest(repo, 'app');
      const destination = runNativeVitest(repo, 'docs');
      expect(former.status, former.stdout + former.stderr).toBe(1);
      expect(former.stderr).toContain('../src/value.js');
      expect(destination.status, destination.stdout + destination.stderr).toBe(0);
      expect(destination.stdout).toContain('docs consumer');

      const plan = runForge(repo, 'plan');
      expect(plan.status, plan.stdout + plan.stderr).toBe(0);
      const run = runForge(repo, 'run');
      expect(run.status, run.stdout + run.stderr).toBe(1);

      expect(plan.stdout).toMatch(/docs\/src\/value\.ts[^\n]*apps\.docs: mapped/);
      expect(plan.stdout).toContain('Selected tests:\n  docs/tests/Consumer.test.ts');
      expect(plan.stdout).toContain('Removed path impact (unassessed):');
      expect(plan.stdout).toMatch(/app\/src\/value\.ts[^\n]*apps\.app/);
      expect(plan.stdout).toContain('Unassessed changes: 1');

      expect(run.stdout).toContain('Execution: not-run (removed path impact is unassessed).');
      expect(run.stdout + run.stderr).not.toContain('Full-target fallback:');
      await expectNoRunnerReport(repo, 'app');
      await expectNoRunnerReport(repo, 'docs');
    });
  }, 60_000);

  it('refuses a deletion when the removed source is still present in the analyzed checkout', async () => {
    await withTempRepository('forge-assessment-deletion-', async (repo) => {
      const { git, commit } = await configure(repo, ['app']);
      await repo.write(originPath, 'export const value = 42;');
      await writeConsumer(repo, 'app');
      git('add', '--', 'forge.config.json', 'app');
      const from = commit('Seed source and passing consumer');
      git('rm', '--', originPath);
      const to = commit('Remove the source and retain its consumer');
      expect(git('diff', '--name-status', from, to)).toBe(`D\t${originPath}`);

      const removed = runNativeVitest(repo, 'app');
      expect(removed.status, removed.stdout + removed.stderr).toBe(1);
      expect(removed.stderr).toContain('../src/value.js');
      git('checkout', '--quiet', '--detach', from);
      const former = runNativeVitest(repo, 'app');
      expect(former.status, former.stdout + former.stderr).toBe(0);

      const run = runForge(repo, 'run', from, to);
      expect(run.status, run.stdout + run.stderr).toBe(1);
      expect(run.stdout).toContain('Removed path impact (unassessed):');
      expect(run.stdout).toMatch(/app\/src\/value\.ts[^\n]*apps\.app/);
      expect(run.stdout).toContain('Unassessed changes: 1');
      expect(run.stdout).toContain('Execution: not-run (removed path impact is unassessed).');
      expect(run.stdout + run.stderr).not.toContain('Full-target fallback:');
      await expectNoRunnerReport(repo, 'app');
    });
  }, 60_000);
});
