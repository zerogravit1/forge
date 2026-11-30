import type { GitChange } from '../changes/git-changes.js';
import type { ChangeAssessment, TargetChangeAssessment, ValidationPlan } from './plan-validation-targets.js';

function displayPath(path: string): string {
  return path.includes('\t') || path.includes('\n') || path.includes('\r') ? JSON.stringify(path) : path;
}

export function formatChange(change: GitChange): string {
  const path = displayPath(change.path);
  return `${change.status}\t${change.previousPath ? `${displayPath(change.previousPath)} -> ${path}` : path}`;
}

function describeAssessment(assessment: ChangeAssessment): string {
  switch (assessment.kind) {
    case 'excluded':
      return 'excluded by configuration';
    case 'configuration':
      return [
        'Forge configuration change, full target inventories requested',
        ...describeTargets(assessment.targets),
      ].join(' | ');
    case 'removed':
      return 'removed path impact unassessed';
    case 'unmatched':
      return 'no matching validation target';
    case 'targeted':
      return describeTargets(assessment.targets).join(' | ');
  }
}

function describeTargets(targets: TargetChangeAssessment[] = []): string[] {
  return targets.map(({ targetId, mapping, uncertain }) => `${targetId}: ${mapping}${uncertain ? ', uncertain' : ''}`);
}

export function writeChangeSelection({
  assessments,
  plans,
  unmatchedChanges,
  unmappedChanges,
  removedChanges,
  failure,
}: ValidationPlan): void {
  const excluded = assessments.filter((assessment) => assessment.kind === 'excluded');
  const unassessed = new Set(removedChanges.map(({ change }) => change));
  for (const assessment of assessments) {
    if (
      (assessment.kind === 'configuration' && failure) ||
      (assessment.kind === 'targeted' && assessment.targets.some(({ mapping }) => mapping === 'unassessed'))
    ) {
      unassessed.add(assessment.change);
    }
  }
  const mapped = assessments.filter(
    (assessment) =>
      assessment.kind === 'targeted' &&
      !unassessed.has(assessment.change) &&
      assessment.targets.every(({ mapping }) => mapping === 'mapped'),
  );
  const configurationSweep = assessments.filter(
    (assessment) =>
      assessment.kind === 'configuration' ||
      (assessment.kind === 'targeted' && assessment.targets.some(({ mapping }) => mapping === 'configuration-sweep')),
  );
  const uncertain = assessments.filter(
    (assessment) => assessment.kind === 'targeted' && assessment.targets.some((target) => target.uncertain),
  );
  const selectedTests = plans.reduce((count, plan) => count + plan.selection.selectedTests.length, 0);

  const fileLabel = assessments.length === 1 ? 'file' : 'files';
  process.stdout.write(`Detected ${assessments.length} changed ${fileLabel}:\n`);
  for (const assessment of assessments) {
    process.stdout.write(`${formatChange(assessment.change)}\t${describeAssessment(assessment)}\n`);
  }

  process.stdout.write(
    `\nSelection summary:\n` +
      `  Mapped changes: ${mapped.length}\n` +
      `  Excluded changes: ${excluded.length}\n` +
      `  Unmapped changes: ${unmappedChanges.length + unmatchedChanges.length}\n` +
      `  Unmatched changes (included in unmapped): ${unmatchedChanges.length}\n` +
      `  Unassessed changes: ${unassessed.size}\n` +
      `  Changes with a configuration sweep requested: ${configurationSweep.length}\n` +
      `  Uncertain changes: ${uncertain.length}\n` +
      `  Selected test files${failure ? ' from completed assessments' : ''}: ${selectedTests}\n`,
  );

  if (excluded.length > 0) {
    process.stdout.write('\nExcluded changes (configured intent):\n');
    for (const { change, exclusion } of excluded) {
      process.stdout.write(`  ${formatChange(change)}\n`);
      for (const { path, rule, source } of exclusion.matches) {
        if (exclusion.matches.length > 1) process.stdout.write(`    Path: ${displayPath(path)}\n`);
        process.stdout.write(`    Rule: ${displayPath(rule)}\n    Source: ${source}\n`);
      }
    }
  }

  if (removedChanges.length > 0) {
    process.stdout.write('\nRemoved path impact (unassessed):\n');
    for (const { path, targetIds } of removedChanges) {
      const name = path === undefined ? 'Previous path unavailable' : displayPath(path);
      const scope =
        targetIds.length > 0
          ? `current target scope: ${targetIds.join(', ')}`
          : 'no target matches in current configuration';
      process.stdout.write(`  ${name}\t${scope}\n`);
    }
    process.stdout.write('Selection incomplete: former dependency impact is unassessed.\n');
  }

  if (uncertain.length > 0) {
    process.stdout.write('\nSelection uncertainty (may overlap mapped or unmapped changes):\n');
    for (const { target, selection } of plans) {
      for (const { testFile, unresolved } of selection.uncertainTests ?? []) {
        process.stdout.write(`  ${displayPath(testFile)} [${target.id}] selected conservatively\n`);
        for (const { file, specifier } of unresolved) {
          process.stdout.write(`    Unresolved dependency in ${displayPath(file)}: ${JSON.stringify(specifier)}\n`);
        }
      }
    }
  }
}

export function writePlanningFailure({ targetId, phase, error }: NonNullable<ValidationPlan['failure']>): void {
  const activity = phase === 'discovery' ? 'Discovery' : 'Analysis';
  console.error(`${activity} failed for target ${targetId}: ${error instanceof Error ? error.message : String(error)}`);
  process.stdout.write('Selection incomplete: assessment did not finish.\n');
  process.stdout.write('Execution: not-run (selection assessment unfinished).\n');
}
