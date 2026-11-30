import type { GitChange } from '../changes/git-changes.js';
import type { SelectionConfig } from '../config/forge-config.js';
import type { SelectionResult } from '../selection/select-tests.js';
import { findChangeExclusion, isForgeConfigChange, type ChangeExclusion } from '../selection/change-exclusions.js';
import type { ValidationTarget } from './validation-target.js';

export interface TargetPlan {
  target: ValidationTarget;
  discoveredTests: string[];
  selection: SelectionResult;
}

export interface TargetChangeAssessment {
  targetId: string;
  mapping: 'mapped' | 'unmapped' | 'unassessed' | 'configuration-sweep';
  uncertain: boolean;
}

export type ChangeAssessment =
  | { change: GitChange; kind: 'excluded'; exclusion: ChangeExclusion }
  | { change: GitChange; kind: 'configuration'; targets?: TargetChangeAssessment[] }
  | { change: GitChange; kind: 'removed' }
  | { change: GitChange; kind: 'unmatched' }
  | { change: GitChange; kind: 'targeted'; targets: TargetChangeAssessment[] };

interface RemovedChange {
  change: GitChange;
  path?: string;
  targetIds: string[];
}

interface PlanningFailure {
  targetId: string;
  phase: 'discovery' | 'analysis';
  error: unknown;
}

export interface ValidationPlan {
  plans: TargetPlan[];
  assessments: ChangeAssessment[];
  unmatchedChanges: GitChange[];
  unmappedChanges: GitChange[];
  removedChanges: RemovedChange[];
  failure?: PlanningFailure;
}

export async function planValidationTargets(
  changes: GitChange[],
  targets: readonly ValidationTarget[],
  repoRoot: string,
  selectionConfig?: SelectionConfig,
): Promise<ValidationPlan> {
  const configChanged = changes.some(isForgeConfigChange);
  const routedTargets = targets.map((target) => ({
    target,
    routedChanges: [] as { change: GitChange; assessment: TargetChangeAssessment }[],
  }));
  const removedChanges: RemovedChange[] = [];
  const assessments = changes.map((change): ChangeAssessment => {
    const exclusion = findChangeExclusion(change, selectionConfig);
    if (exclusion) return { change, kind: 'excluded', exclusion };

    if (change.status === 'renamed' || change.status === 'deleted') {
      const path = change.status === 'renamed' ? change.previousPath : change.path;
      const targetIds =
        path === undefined
          ? []
          : targets.filter((target) => target.includesChange({ path, status: 'deleted' })).map(({ id }) => id);
      removedChanges.push({ change, path, targetIds });
    }

    const configuration = isForgeConfigChange(change);
    if (change.status === 'deleted') return { change, kind: configuration ? 'configuration' : 'removed' };

    const changeTargets: TargetChangeAssessment[] = [];
    for (const { target, routedChanges } of routedTargets) {
      if (!target.includesChange(change)) continue;

      const assessment: TargetChangeAssessment = { targetId: target.id, mapping: 'unassessed', uncertain: false };
      routedChanges.push({ change, assessment });
      changeTargets.push(assessment);
    }

    if (configuration) {
      return changeTargets.length > 0
        ? { change, kind: 'configuration', targets: changeTargets }
        : { change, kind: 'configuration' };
    }
    return changeTargets.length > 0
      ? { change, kind: 'targeted', targets: changeTargets }
      : { change, kind: 'unmatched' };
  });

  const plans: TargetPlan[] = [];
  let failure: PlanningFailure | undefined;

  for (const { target, routedChanges } of routedTargets) {
    if (!configChanged && routedChanges.length === 0) continue;

    let phase: PlanningFailure['phase'] = 'discovery';
    try {
      const testFiles = await target.discoverTestFiles(repoRoot);
      phase = 'analysis';
      const selection: SelectionResult = configChanged
        ? { selectedTests: testFiles, unmappedChanges: [] }
        : await target.planSelection(
            routedChanges.map(({ change }) => change),
            testFiles,
            repoRoot,
          );

      const unmappedPaths = new Set(selection.unmappedChanges.map(({ path }) => path));
      for (const { change, assessment } of routedChanges) {
        assessment.mapping = configChanged
          ? 'configuration-sweep'
          : unmappedPaths.has(change.path)
            ? 'unmapped'
            : 'mapped';
        assessment.uncertain = Boolean(selection.uncertainTests?.length);
      }
      plans.push({ target, discoveredTests: testFiles, selection });
    } catch (error) {
      failure = { targetId: target.id, phase, error };
      break;
    }
  }

  return {
    plans,
    assessments,
    removedChanges,
    failure,
    unmatchedChanges: assessments.filter(({ kind }) => kind === 'unmatched').map(({ change }) => change),
    unmappedChanges: assessments
      .filter(
        (assessment) =>
          assessment.kind === 'targeted' && assessment.targets.some(({ mapping }) => mapping === 'unmapped'),
      )
      .map(({ change }) => change),
  };
}
