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

interface TargetChangeAssessment {
  targetId: string;
  mapping: 'mapped' | 'unmapped' | 'configuration-sweep';
  uncertain: boolean;
}

export type ChangeAssessment =
  | { change: GitChange; kind: 'excluded'; exclusion: ChangeExclusion }
  | { change: GitChange; kind: 'configuration' }
  | { change: GitChange; kind: 'unmatched' }
  | { change: GitChange; kind: 'targeted'; targets: TargetChangeAssessment[] };

export interface ValidationPlan {
  plans: TargetPlan[];
  assessments: ChangeAssessment[];
  unmatchedChanges: GitChange[];
  unmappedChanges: GitChange[];
}

export async function planValidationTargets(
  changes: GitChange[],
  targets: readonly ValidationTarget[],
  repoRoot: string,
  selectionConfig?: SelectionConfig,
): Promise<ValidationPlan> {
  const configChanged = changes.some(isForgeConfigChange);
  const assessedChanges = changes.map((change) => ({
    change,
    exclusion: findChangeExclusion(change, selectionConfig),
  }));
  const activeChanges = assessedChanges.filter(({ exclusion }) => !exclusion).map(({ change }) => change);
  const targetsByChange = new Map<GitChange, TargetChangeAssessment[]>();
  const plans: TargetPlan[] = [];

  for (const target of targets) {
    const targetChanges = activeChanges.filter((change) => target.includesChange(change));

    if (!configChanged && targetChanges.length === 0) {
      continue;
    }

    const testFiles = await target.discoverTestFiles(repoRoot);

    const selection: SelectionResult = configChanged
      ? {
          selectedTests: testFiles,
          unmappedChanges: [],
        }
      : await target.planSelection(targetChanges, testFiles, repoRoot);

    const unmappedPaths = new Set(selection.unmappedChanges.map(({ path }) => path));
    for (const change of targetChanges) {
      const assessment: TargetChangeAssessment = {
        targetId: target.id,
        mapping: configChanged ? 'configuration-sweep' : unmappedPaths.has(change.path) ? 'unmapped' : 'mapped',
        uncertain: Boolean(selection.uncertainTests?.length),
      };
      const changeTargets = targetsByChange.get(change);
      if (changeTargets) {
        changeTargets.push(assessment);
      } else {
        targetsByChange.set(change, [assessment]);
      }
    }

    plans.push({ target, discoveredTests: testFiles, selection });
  }

  const assessments = assessedChanges.map(({ change, exclusion }): ChangeAssessment => {
    if (exclusion) return { change, kind: 'excluded', exclusion };
    if (isForgeConfigChange(change)) return { change, kind: 'configuration' };

    const changeTargets = targetsByChange.get(change);
    return changeTargets ? { change, kind: 'targeted', targets: changeTargets } : { change, kind: 'unmatched' };
  });

  return {
    plans,
    assessments,
    unmatchedChanges: assessments.filter(({ kind }) => kind === 'unmatched').map(({ change }) => change),
    unmappedChanges: assessments
      .filter(
        (assessment) =>
          assessment.kind === 'targeted' && assessment.targets.some(({ mapping }) => mapping === 'unmapped'),
      )
      .map(({ change }) => change),
  };
}
