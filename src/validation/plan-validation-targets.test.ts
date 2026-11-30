import { describe, expect, it, vi } from 'vitest';

import type { GitChange } from '../changes/git-changes.js';
import type { ValidationTarget } from './validation-target.js';
import { planValidationTargets } from './plan-validation-targets.js';

function createTarget(id: string, pathPrefix: string, testFile: string): ValidationTarget {
  return {
    id,

    includesChange: (change) => change.path.startsWith(pathPrefix),

    discoverTestFiles: vi.fn(async () => [testFile]),

    planSelection: vi.fn(async () => ({
      selectedTests: [],
      unmappedChanges: [],
    })),

    runner: {
      id: 'test-runner',
      run: vi.fn(async () => ({ exitCode: 0 })),
    },
  };
}

function createTargets() {
  const vitestTarget = createTarget('typescript', 'src/', 'src/cli.test.ts');

  const javaTarget = createTarget(
    'java',
    'examples/java-orders/',
    'examples/java-orders/src/test/java/com/forge/orders/OrderServiceTest.java',
  );

  return { vitestTarget, javaTarget };
}

describe('planValidationTargets', () => {
  it('selects all tests when Forge configuration changes', async () => {
    const { vitestTarget, javaTarget } = createTargets();

    const changes: GitChange[] = [{ status: 'modified', path: 'forge.config.json' }];

    const result = await planValidationTargets(changes, [vitestTarget, javaTarget], process.cwd());

    expect(result.unmatchedChanges).toEqual([]);
    expect(result.plans).toHaveLength(2);

    expect(result.plans[0]?.discoveredTests).toEqual(['src/cli.test.ts']);
    expect(result.plans[0]?.selection.selectedTests).toEqual(['src/cli.test.ts']);

    expect(result.plans[1]?.selection.selectedTests).toEqual([
      'examples/java-orders/src/test/java/com/forge/orders/OrderServiceTest.java',
    ]);

    expect(vitestTarget.planSelection).not.toHaveBeenCalled();
    expect(javaTarget.planSelection).not.toHaveBeenCalled();
  });

  it('preserves unrelated unmatched changes during full validation', async () => {
    const { vitestTarget, javaTarget } = createTargets();

    const changes: GitChange[] = [
      { status: 'modified', path: 'forge.config.json' },
      { status: 'added', path: 'unknown/file.txt' },
    ];

    const result = await planValidationTargets(changes, [vitestTarget, javaTarget], process.cwd());

    expect(result.unmatchedChanges).toEqual([{ status: 'added', path: 'unknown/file.txt' }]);

    expect(result.plans).toHaveLength(2);

    expect(result.plans[0]?.selection.selectedTests).toEqual(['src/cli.test.ts']);

    expect(result.plans[1]?.selection.selectedTests).toEqual([
      'examples/java-orders/src/test/java/com/forge/orders/OrderServiceTest.java',
    ]);

    expect(vitestTarget.planSelection).not.toHaveBeenCalled();
    expect(javaTarget.planSelection).not.toHaveBeenCalled();
  });

  it('keeps each target outcome for a shared change and counts the mapping gap once', async () => {
    const change: GitChange = { status: 'modified', path: 'src/shared.ts' };
    const mapped = createTarget('mapped', 'src/', 'src/mapped.test.ts');
    vi.mocked(mapped.planSelection).mockResolvedValue({
      selectedTests: ['src/mapped.test.ts'],
      unmappedChanges: [],
      uncertainTests: [
        { testFile: 'src/mapped.test.ts', unresolved: [{ file: 'src/shared.ts', specifier: './missing.js' }] },
      ],
    });
    const unmapped = createTarget('unmapped', 'src/', 'src/other.test.ts');
    vi.mocked(unmapped.planSelection).mockResolvedValue({ selectedTests: [], unmappedChanges: [change] });
    const alsoUnmapped = createTarget('also-unmapped', 'src/', 'src/additional.test.ts');
    vi.mocked(alsoUnmapped.planSelection).mockResolvedValue({ selectedTests: [], unmappedChanges: [change] });

    const result = await planValidationTargets([change], [mapped, unmapped, alsoUnmapped], process.cwd());

    expect(result.assessments).toEqual([
      {
        change,
        kind: 'targeted',
        targets: [
          { targetId: 'mapped', mapping: 'mapped', uncertain: true },
          { targetId: 'unmapped', mapping: 'unmapped', uncertain: false },
          { targetId: 'also-unmapped', mapping: 'unmapped', uncertain: false },
        ],
      },
    ]);
    expect(result.unmappedChanges).toEqual([change]);
    expect(result.unmatchedChanges).toEqual([]);
  });

  it('reports a configuration sweep alongside excluded, routed, and unmatched changes', async () => {
    const { vitestTarget, javaTarget } = createTargets();
    const config: GitChange = { status: 'renamed', previousPath: 'forge.config.json', path: 'docs/config.json' };
    const excluded: GitChange = { status: 'deleted', path: 'docs/old.md' };
    const routed: GitChange = { status: 'modified', path: 'src/cli.ts' };
    const unmatched: GitChange = { status: 'added', path: 'unknown/file.txt' };

    const result = await planValidationTargets(
      [config, excluded, routed, unmatched],
      [vitestTarget, javaTarget],
      process.cwd(),
      { exclude: ['forge.config.json', 'docs/**'] },
    );

    expect(result.assessments).toEqual([
      { change: config, kind: 'configuration' },
      {
        change: excluded,
        kind: 'excluded',
        exclusion: { matches: [{ path: excluded.path, rule: 'docs/**', source: 'forge.config.json' }] },
      },
      {
        change: routed,
        kind: 'targeted',
        targets: [{ targetId: 'typescript', mapping: 'configuration-sweep', uncertain: false }],
      },
      { change: unmatched, kind: 'unmatched' },
    ]);
    expect(result.unmatchedChanges).toEqual([unmatched]);
    expect(result.unmappedChanges).toEqual([]);
    expect(result.plans.map(({ selection }) => selection.selectedTests)).toEqual([
      ['src/cli.test.ts'],
      ['examples/java-orders/src/test/java/com/forge/orders/OrderServiceTest.java'],
    ]);
    expect(vitestTarget.planSelection).not.toHaveBeenCalled();
    expect(javaTarget.planSelection).not.toHaveBeenCalled();
  });
});
