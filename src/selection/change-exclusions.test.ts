import { describe, expect, it } from 'vitest';

import type { GitChange } from '../changes/git-changes.js';
import { findChangeExclusion, isForgeConfigChange } from './change-exclusions.js';

describe('configured change exclusions', () => {
  const match = (path: string, rule: string) => ({ path, rule, source: 'forge.config.json' });

  it.each([
    { status: 'modified', path: 'README.md' },
    { status: 'deleted', path: 'README.md' },
    { status: 'added', path: 'README.md' },
  ] satisfies GitChange[])('reports configured intent for $status $path', (change) => {
    expect(findChangeExclusion(change, { exclude: ['README.md', '*.md'] })).toEqual({
      matches: [match('README.md', 'README.md')],
    });
  });

  it.each([
    ['README.md', 'README.md', true],
    ['guides/README.md', 'README.md', false],
    ['readme.md', 'README.md', false],
    ['docs/guide.md', 'docs/*.md', true],
    ['docs/nested/guide.md', 'docs/*.md', false],
    ['docs/guide.md', 'docs/**/*.md', true],
    ['docs/nested/guide.md', 'docs/**/*.md', true],
    ['docs/.internal/guide.md', 'docs/**/*.md', false],
    ['docs/.internal/guide.md', 'docs/.internal/*.md', true],
    ['.github/ci.yml', '**/*.yml', false],
    ['.github/ci.yml', '.github/*.yml', true],
    ['docs/guide1.md', 'docs/guide?.md', true],
    ['docs/guide1.md', 'docs/guide[0-9].md', true],
    ['docs/a.md', 'docs/[ab].md', true],
    ['docs/c.md', 'docs/[ab].md', false],
    ['docs/b.md', 'docs/[!a].md', true],
    ['docs/a.md', 'docs/[!a].md', false],
    ['docs/b.md', 'docs/[^a].md', true],
    ['docs/a.md', 'docs/[^a].md', false],
  ] as const)('matches %s with %s as %s', (path, rule, expected) => {
    expect(findChangeExclusion({ status: 'modified', path }, { exclude: [rule] })).toEqual(
      expected ? { matches: [match(path, rule)] } : undefined,
    );
  });

  it('requires both rename endpoints and records the first match for each', () => {
    const change = { status: 'renamed', previousPath: 'README.md', path: 'docs/intro.md' } as const;

    expect(findChangeExclusion(change, { exclude: ['README.md', 'docs/*.md', '**/*.md'] })).toEqual({
      matches: [match('README.md', 'README.md'), match('docs/intro.md', 'docs/*.md')],
    });
    expect(findChangeExclusion(change, { exclude: ['README.md'] })).toBeUndefined();
    expect(findChangeExclusion(change, { exclude: ['docs/*.md'] })).toBeUndefined();
    expect(findChangeExclusion({ status: 'renamed', path: 'README.md' }, { exclude: ['README.md'] })).toBeUndefined();
  });

  it('has no implicit exclusions', () => {
    const change = { status: 'modified', path: 'README.md' } as const;
    expect(findChangeExclusion(change)).toBeUndefined();
    expect(findChangeExclusion(change, {})).toBeUndefined();
    expect(findChangeExclusion(change, { exclude: [] })).toBeUndefined();
  });

  it.each([
    { status: 'modified', path: 'forge.config.json' },
    { status: 'renamed', previousPath: 'forge.config.json', path: 'old-config.json' },
    { status: 'renamed', previousPath: 'old-config.json', path: 'forge.config.json' },
  ] satisfies GitChange[])('protects the config change from exclusions ($status $path)', (change) => {
    expect(isForgeConfigChange(change)).toBe(true);
    expect(findChangeExclusion(change, { exclude: ['**'] })).toBeUndefined();
  });
});
