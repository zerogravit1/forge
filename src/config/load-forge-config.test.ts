import { describe, expect, it } from 'vitest';

import { validateForgeConfig } from './load-forge-config.js';

describe('validateForgeConfig', () => {
  it('accepts a valid configuration', () => {
    const config = {
      version: '1.0.0',
      roots: {},
      adapters: {},
      runners: {},
      targets: {},
    };

    expect(validateForgeConfig(config)).toEqual(config);
  });

  it('rejects null configuration', () => {
    expect(() => validateForgeConfig(null)).toThrow('Invalid Forge configuration');
  });

  it('rejects configuration without a version', () => {
    expect(() => validateForgeConfig({})).toThrow('Invalid Forge configuration');
  });

  it('rejects unsupported configuration versions', () => {
    expect(() =>
      validateForgeConfig({
        version: '2.0.0',
        roots: {},
        adapters: {},
        runners: {},
        targets: {},
      }),
    ).toThrow('Unsupported Forge configuration version');
  });

  it('rejects invalid root definitions', () => {
    const config = {
      version: '1.0.0',
      roots: {
        internal: {
          forge: {
            path: 123,
            sources: ['src'],
            tests: ['src'],
          },
        },
      },
      adapters: {},
      runners: {},
      targets: {},
    };

    expect(() => validateForgeConfig(config)).toThrow('Invalid Forge configuration');
  });

  const configurationWithSelection = (selection: unknown) => ({
    version: '1.0.0',
    roots: {},
    adapters: {},
    runners: {},
    targets: {},
    selection,
  });

  it.each([{}, { exclude: [] }, { exclude: ['README.md', 'docs/**/*.md', '.github/*.yml'] }])(
    'accepts repository selection setting %j',
    (selection) => {
      const config = configurationWithSelection(selection);
      expect(validateForgeConfig(config)).toEqual(config);
    },
  );

  it.each([[null], [[]], ['docs/**'], [{ excludes: ['docs/**'] }], [{ exclude: 'docs/**' }], [{ exclude: [4] }]])(
    'rejects invalid repository selection setting %j',
    (selection) => {
      expect(() => validateForgeConfig(configurationWithSelection(selection))).toThrow(
        'Invalid Forge configuration: selection',
      );
    },
  );

  it.each([
    '',
    '  ',
    '/README.md',
    './README.md',
    'docs//README.md',
    'docs/',
    'docs/../README.md',
    'C:/README.md',
    'docs\\*.md',
    '!docs/**',
    'docs/{..,api}/README.md',
    'docs/{guide,api}.md',
    'docs/@(guide|api).md',
    'docs/**.md',
  ])('rejects invalid repository exclusion rule %j', (rule) => {
    const config = configurationWithSelection({ exclude: ['README.md', rule] });
    expect(() => validateForgeConfig(config)).toThrow('Invalid Forge configuration: selection.exclude[1]');
  });

  it.each(['docs/[ab].md', 'docs/[a-z][0-9].md', 'docs/[!a].md', 'docs/[^a].md', 'docs/[-a].md'])(
    'accepts well-formed character classes in %j',
    (rule) => {
      const config = configurationWithSelection({ exclude: [rule] });
      expect(validateForgeConfig(config)).toEqual(config);
    },
  );

  it.each([
    'docs/[.md',
    'docs/a].md',
    'docs/[a]].md',
    'docs/[a[b]].md',
    'docs/[a/b].md',
    'docs/[].md',
    'docs/[!].md',
    'docs/[^].md',
    'docs/[z-a].md',
    'docs/[a--].md',
  ])('rejects malformed character classes in %j at the configuration boundary', (rule) => {
    const config = configurationWithSelection({ exclude: ['README.md', rule] });
    expect(() => validateForgeConfig(config)).toThrow('selection.exclude[1] has a malformed character class');
  });

  const configurationWithExecution = (execution: unknown) => ({
    version: '1.0.0',
    roots: {},
    adapters: {},
    runners: {},
    targets: {
      internal: {
        'forge-tests': {
          root: 'internal.forge',
          adapter: ['typescript'],
          runner: ['vitest'],
          execution,
        },
      },
    },
  });

  it.each([{}, { onUnmappedChanges: 'strict' }, { onUnmappedChanges: 'full-target' }])(
    'accepts target execution setting %j',
    (execution) => {
      const config = configurationWithExecution(execution);
      expect(validateForgeConfig(config)).toEqual(config);
    },
  );

  it.each([
    [null],
    [[]],
    ['full-target'],
    [{ onUnmappedChanges: 'whole-repository' }],
    [{ onUnmappedChanges: false }],
    [{ onUnmappedChanges: null }],
    [{ onUnmappedChange: 'full-target' }],
  ])('rejects invalid target execution setting %j', (execution) => {
    expect(() => validateForgeConfig(configurationWithExecution(execution))).toThrow(
      'Invalid Forge configuration: targets.internal.forge-tests.execution',
    );
  });
});
