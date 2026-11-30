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

  it.each(['discovery', 'analysis'] as const)('preserves established assessments after a failed %s', async (phase) => {
    const mapped: GitChange = { status: 'modified', path: 'src/mapped.ts' };
    const unmapped: GitChange = { status: 'modified', path: 'src/unmapped.ts' };
    const pending: GitChange = { status: 'added', path: 'next/pending.ts' };
    const excluded: GitChange = { status: 'modified', path: 'docs/readme.md' };
    const unmatched: GitChange = { status: 'added', path: 'other/new.ts' };
    const completedTarget = createTarget('completed', 'src/', 'src/completed.test.ts');
    const failedTarget = createTarget('failed', 'src/', 'src/failed.test.ts');
    const pendingTarget = createTarget('pending', 'next/', 'next/pending.test.ts');
    const error = new Error('selection fixture failure');
    vi.mocked(completedTarget.planSelection).mockResolvedValue({
      selectedTests: ['src/completed.test.ts'],
      unmappedChanges: [unmapped],
    });
    if (phase === 'discovery') {
      vi.mocked(failedTarget.discoverTestFiles).mockRejectedValue(error);
    } else {
      vi.mocked(failedTarget.planSelection).mockRejectedValue(error);
    }

    const result = await planValidationTargets(
      [mapped, unmapped, pending, excluded, unmatched],
      [completedTarget, failedTarget, pendingTarget],
      process.cwd(),
      { exclude: ['docs/**'] },
    );

    expect(result.failure).toEqual({ targetId: 'failed', phase, error });
    expect(result.plans.map(({ target }) => target.id)).toEqual(['completed']);
    expect(result.assessments).toEqual([
      {
        change: mapped,
        kind: 'targeted',
        targets: [
          { targetId: 'completed', mapping: 'mapped', uncertain: false },
          { targetId: 'failed', mapping: 'unassessed', uncertain: false },
        ],
      },
      {
        change: unmapped,
        kind: 'targeted',
        targets: [
          { targetId: 'completed', mapping: 'unmapped', uncertain: false },
          { targetId: 'failed', mapping: 'unassessed', uncertain: false },
        ],
      },
      {
        change: pending,
        kind: 'targeted',
        targets: [{ targetId: 'pending', mapping: 'unassessed', uncertain: false }],
      },
      {
        change: excluded,
        kind: 'excluded',
        exclusion: { matches: [{ path: excluded.path, rule: 'docs/**', source: 'forge.config.json' }] },
      },
      { change: unmatched, kind: 'unmatched' },
    ]);
    expect(result.unmappedChanges).toEqual([unmapped]);
    expect(result.unmatchedChanges).toEqual([unmatched]);
    expect(pendingTarget.discoverTestFiles).not.toHaveBeenCalled();
  });

  it.each([
    ['origin', 'destination', 'app/src/value.ts', 'docs/src/value.ts'],
    ['destination', 'origin', 'docs/src/value.ts', 'app/src/value.ts'],
  ])('retains the former %s scope when the %s scope completes', async (formerId, currentId, previousPath, path) => {
    const renamed: GitChange = { status: 'renamed', previousPath, path };
    const origin = createTarget('origin', 'app/', 'app/consumer.test.ts');
    const destination = createTarget('destination', 'docs/', 'docs/consumer.test.ts');

    const result = await planValidationTargets([renamed], [origin, destination], process.cwd(), {
      exclude: ['docs/**'],
    });

    expect(result.removedChanges).toEqual([{ change: renamed, path: previousPath, targetIds: [formerId] }]);
    expect(result.assessments).toEqual([
      { change: renamed, kind: 'targeted', targets: [{ targetId: currentId, mapping: 'mapped', uncertain: false }] },
    ]);
    expect(result.plans.map(({ target }) => target.id)).toEqual([currentId]);
    const formerTarget = formerId === 'origin' ? origin : destination;
    expect(formerTarget.discoverTestFiles).not.toHaveBeenCalled();
  });

  it('does not infer the impact of a removal from the checkout or a complete configuration sweep', async () => {
    const { vitestTarget } = createTargets();
    const removed: GitChange = { status: 'deleted', path: 'src/value.ts' };
    const manifest: GitChange = { status: 'modified', path: 'forge.config.json' };

    const result = await planValidationTargets([removed, manifest], [vitestTarget], process.cwd());

    expect(result.assessments).toEqual([
      { change: removed, kind: 'removed' },
      { change: manifest, kind: 'configuration' },
    ]);
    expect(result.removedChanges).toEqual([{ change: removed, path: removed.path, targetIds: ['typescript'] }]);
    expect(result.unmappedChanges).toEqual([]);
    expect(result.plans[0]?.selection.selectedTests).toEqual(['src/cli.test.ts']);
    expect(vitestTarget.planSelection).not.toHaveBeenCalled();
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
    expect(result.removedChanges).toEqual([{ change: config, path: 'forge.config.json', targetIds: [] }]);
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
