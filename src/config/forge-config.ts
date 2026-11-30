export type UnmappedChangesPolicy = 'strict' | 'full-target';

export const forgeConfigPath = 'forge.config.json';

export interface SelectionConfig {
  exclude?: string[];
}

export interface ForgeConfig {
  version: string;
  selection?: SelectionConfig;

  roots: Record<
    string,
    Record<
      string,
      {
        path: string;
        sources: string[];
        tests: string[];
      }
    >
  >;

  adapters: Record<
    string,
    {
      type: string;
    }
  >;

  runners: Record<
    string,
    {
      type: string;
    }
  >;

  targets: Record<
    string,
    Record<
      string,
      {
        root: string;
        adapter: string[];
        runner: string[];
        execution?: {
          onUnmappedChanges?: UnmappedChangesPolicy;
        };
      }
    >
  >;
}

export interface ResolvedTargetConfig {
  id: string;
  projectRoot: string;
  sourceRoots: string[];
  testRoots: string[];
  adapters: string[];
  runners: string[];
  onUnmappedChanges: UnmappedChangesPolicy;
}
