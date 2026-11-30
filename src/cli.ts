import { readCliOptions } from './config/cli-options.js';
import { getGitChanges } from './changes/git-changes.js';
import { discoverVitestTestFiles } from './discovery/vitest-test-files.js';
import { planTestSelection } from './selection/plan-test-selection.js';
import { createVitestRunner } from './execution/vitest-runner.js';
import { runFullTargetFallback } from './execution/run-full-target-fallback.js';

import type { TestRunner } from './execution/test-runner.js';
import type { ValidationTarget } from './validation/validation-target.js';
import type { SelectionResult } from './selection/select-tests.js';
import type { SelectionConfig } from './config/forge-config.js';

import { planValidationTargets, type ValidationPlan } from './validation/plan-validation-targets.js';
import { formatChange, writeChangeSelection, writePlanningFailure } from './validation/report-change-selection.js';
import { loadForgeConfig } from './config/load-forge-config.js';
import { resolveTargetConfigs } from './config/resolve-target-configs.js';
import { createValidationTargets } from './validation/create-validation-targets.js';

interface LegacyCliServices {
  discoverTestFiles: typeof discoverVitestTestFiles;
  planSelection: typeof planTestSelection;
  runner?: TestRunner;
}

interface TargetCliServices {
  targets: ValidationTarget[];
  selection?: SelectionConfig;
}

type CliServices = LegacyCliServices | TargetCliServices;

const allChangesExcluded = 'Execution: not-run (all changes excluded by configuration).\n';
const removedPathUnassessed = 'Execution: not-run (removed path impact is unassessed).\n';

export async function main(
  args = process.argv.slice(2),
  getChanges = getGitChanges,
  services?: CliServices,
): Promise<number> {
  try {
    const options = readCliOptions(args);

    if (!services) {
      const repoRoot = process.cwd();

      const config = await loadForgeConfig(repoRoot);
      const resolved = resolveTargetConfigs(config);

      services = {
        targets: createValidationTargets(config, resolved),
        ...(config.selection ? { selection: config.selection } : {}),
      };
    }

    switch (options.command) {
      case 'plan': {
        const changes = await getChanges(options);

        if (changes.length === 0) {
          process.stdout.write('No changes detected.\n');
          return 0;
        }

        const repoRoot = process.cwd();

        let selection: SelectionResult;
        let planningFailure: ValidationPlan['failure'];

        if ('targets' in services) {
          const result = await planValidationTargets(changes, services.targets, repoRoot, services.selection);
          writeChangeSelection(result);
          planningFailure = result.failure;

          if (result.assessments.every(({ kind }) => kind === 'excluded')) {
            process.stdout.write(allChangesExcluded);
          }

          selection = {
            selectedTests: result.plans.flatMap((plan) => plan.selection.selectedTests),
            unmappedChanges: [...result.unmatchedChanges, ...result.unmappedChanges],
          };
        } else {
          const testFiles = await services.discoverTestFiles(repoRoot);
          selection = await services.planSelection(changes, testFiles, repoRoot);
          const fileLabel = changes.length === 1 ? 'file' : 'files';

          process.stdout.write(`Detected ${changes.length} changed ${fileLabel}:\n`);
          for (const change of changes) {
            process.stdout.write(`${formatChange(change)}\n`);
          }
        }

        process.stdout.write(
          planningFailure ? '\nSelected tests from completed assessments:\n' : '\nSelected tests:\n',
        );

        if (selection.selectedTests.length === 0) {
          process.stdout.write('  None\n');
        } else {
          for (const testFile of selection.selectedTests) {
            process.stdout.write(`  ${testFile}\n`);
          }
        }

        process.stdout.write(
          planningFailure ? '\nUnmapped changes in completed assessments:\n' : '\nUnmapped changes:\n',
        );

        if (selection.unmappedChanges.length === 0) {
          process.stdout.write('  None\n');
        } else {
          for (const change of selection.unmappedChanges) {
            process.stdout.write(`  ${formatChange(change)}\n`);
          }
        }

        const unmappedCount = selection.unmappedChanges.length;

        if (unmappedCount > 0) {
          const changeLabel = unmappedCount === 1 ? 'change has' : 'changes have';

          process.stdout.write(`\nSelection incomplete: ${unmappedCount} ${changeLabel} no known test mapping.\n`);
        }

        if (planningFailure) {
          writePlanningFailure(planningFailure);
          return 1;
        }

        return 0;
      }

      case 'run': {
        const changes = await getChanges(options);

        if (changes.length === 0) {
          process.stdout.write('No changes detected.\n');
          return 0;
        }

        const repoRoot = process.cwd();

        if ('targets' in services) {
          const result = await planValidationTargets(changes, services.targets, repoRoot, services.selection);
          writeChangeSelection(result);

          const { assessments, failure, plans, removedChanges, unmatchedChanges } = result;
          if (failure) {
            writePlanningFailure(failure);
            return 1;
          }

          if (assessments.every(({ kind }) => kind === 'excluded')) {
            process.stdout.write(allChangesExcluded);
            return 0;
          }

          if (removedChanges.length > 0) {
            process.stdout.write(removedPathUnassessed);
            return 1;
          }

          if (unmatchedChanges.length > 0) {
            console.error('Selection incomplete. Some changes have no validation target.');
            return 1;
          }

          const blockedPlan = plans.find((plan) => plan.selection.unmappedChanges.length > 0);
          if (blockedPlan) {
            if (blockedPlan.target.onUnmappedChanges !== 'full-target') {
              console.error('Selection incomplete. Execution requires a fallback policy.');
            } else if (plans.length !== 1) {
              console.error('Full-target fallback refused: exactly one affected validation target is required.');
            } else {
              await runFullTargetFallback(blockedPlan, repoRoot);
            }

            // Fallback execution cannot resolve the original selection gap.
            return 1;
          }

          let exitCode = 0;
          let executed = false;

          for (const plan of plans) {
            if (plan.selection.selectedTests.length === 0) {
              continue;
            }

            executed = true;

            const result = await plan.target.runner.run(plan.selection.selectedTests, repoRoot);
            if ('stdinError' in result && result.stdinError instanceof Error) throw result.stdinError;

            if (result.exitCode !== 0) {
              exitCode = 1;
            }
          }

          if (!executed) {
            process.stdout.write('No tests selected.\n');
          }

          return exitCode;
        }

        if (changes.some(({ status }) => status === 'renamed' || status === 'deleted')) {
          process.stdout.write(removedPathUnassessed);
          return 1;
        }

        const testFiles = await services.discoverTestFiles(repoRoot);
        const selection = await services.planSelection(changes, testFiles, repoRoot);

        if (selection.unmappedChanges.length > 0) {
          console.error('Selection incomplete. Execution requires a fallback policy.');
          return 1;
        }

        if (selection.selectedTests.length === 0) {
          process.stdout.write('No tests selected.\n');
          return 0;
        }

        const runner = services.runner ?? createVitestRunner();
        const result = await runner.run(selection.selectedTests, repoRoot);
        if ('stdinError' in result && result.stdinError instanceof Error) throw result.stdinError;

        return result.exitCode;
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    // console.error(error);
    return 1;
  }
}
