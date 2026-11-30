import { posix } from 'node:path';

import type { GitChange } from '../changes/git-changes.js';
import { forgeConfigPath, type SelectionConfig } from '../config/forge-config.js';

interface ExclusionMatch {
  path: string;
  rule: string;
  source: string;
}

export interface ChangeExclusion {
  matches: ExclusionMatch[];
}

export function isForgeConfigChange(change: GitChange): boolean {
  return change.path === forgeConfigPath || change.previousPath === forgeConfigPath;
}

export function findChangeExclusion(change: GitChange, selection?: SelectionConfig): ChangeExclusion | undefined {
  const rules = selection?.exclude;
  if (!rules?.length || isForgeConfigChange(change)) {
    return undefined;
  }

  const currentRule = rules.find((rule) => posix.matchesGlob(change.path, rule));
  if (currentRule === undefined) {
    return undefined;
  }

  const current = { path: change.path, rule: currentRule, source: forgeConfigPath };
  if (change.status !== 'renamed') {
    return { matches: [current] };
  }

  const previousPath = change.previousPath;
  if (previousPath === undefined) {
    return undefined;
  }

  const previousRule = rules.find((rule) => posix.matchesGlob(previousPath, rule));
  if (previousRule === undefined) {
    return undefined;
  }

  return { matches: [{ path: previousPath, rule: previousRule, source: forgeConfigPath }, current] };
}
