import type { CodexErrorCategory } from '../../../shared/types';

export interface CodexErrorRule {
  id: string;
  source?: 'sqlite' | 'text';
  matchTarget?: RegExp;
  matchMessage?: RegExp;
  level?: 'error' | 'warn';
  /** WARN entries matched by this rule are real issues and stay out of the noise section. */
  elevateWarn?: boolean;
  noise?: boolean;
  /** Known rules collapse all occurrences into one group; unknown fallbacks group by normalized message. */
  groupBy?: 'message' | 'rule';
  category: CodexErrorCategory;
  title: string;
  cause?: string;
  suggestion?: string;
}

export interface CodexErrorClassification {
  ruleId: string;
  category: CodexErrorCategory;
  title: string;
  cause?: string;
  suggestion?: string;
  noise: boolean;
  groupBy?: 'message' | 'rule';
}
