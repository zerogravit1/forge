import type { GitChange } from '../changes/git-changes.js';
import type { TestDependency } from '../models/test-dependency.js';

export interface SelectionResult {
  selectedTests: string[];
  unmappedChanges: GitChange[];
  uncertainTests?: {
    testFile: string;
    unresolved: NonNullable<TestDependency['unresolvedDependencies']>;
  }[];
}

export function selectTests(changedFiles: GitChange[], testDependencies: TestDependency[]): SelectionResult {
  const uncertainTests: NonNullable<SelectionResult['uncertainTests']> = [];
  const testFiles = testDependencies
    .filter((testDependency) => {
      const unresolved = testDependency.unresolvedDependencies;
      if (changedFiles.length > 0 && unresolved?.length) {
        uncertainTests.push({ testFile: testDependency.testFile, unresolved });
        return true;
      }

      return changedFiles.some(
        (change) => testDependency.testFile === change.path || testDependency.dependencies.includes(change.path),
      );
    })
    .map((testDependency) => testDependency.testFile);

  const unmappedChanges = changedFiles.filter(
    (change) =>
      !testDependencies.some(
        (testDependency) =>
          testDependency.testFile === change.path || testDependency.dependencies.includes(change.path),
      ),
  );

  return {
    selectedTests: testFiles,
    unmappedChanges,
    ...(uncertainTests.length > 0 ? { uncertainTests } : {}),
  };
}
