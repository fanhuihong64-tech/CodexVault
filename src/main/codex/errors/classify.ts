import type { CodexErrorClassification } from './model';
import { CODEX_ERROR_RULES } from './rules';

export interface ClassifyCodexErrorInput {
  source: 'sqlite' | 'text';
  level: string;
  target?: string;
  message: string;
  detail?: string;
}

export function classifyCodexError(input: ClassifyCodexErrorInput): CodexErrorClassification {
  const level = String(input.level || '').toLowerCase();
  const isWarn = level === 'warn' || level === 'warning';
  const haystack = input.detail ? input.message + '\n' + input.detail : input.message;
  for (const rule of CODEX_ERROR_RULES) {
    if (rule.source && rule.source !== input.source) continue;
    if (rule.matchTarget && !(input.target && rule.matchTarget.test(input.target))) continue;
    if (rule.matchMessage && !rule.matchMessage.test(haystack)) continue;
    if (rule.level && rule.level !== (isWarn ? 'warn' : 'error')) continue;
    const noise = rule.noise === true || (isWarn && rule.elevateWarn !== true);
    const result: CodexErrorClassification = { ruleId: rule.id, category: rule.category, title: rule.title, noise };
    if (rule.cause) result.cause = rule.cause;
    if (rule.suggestion) result.suggestion = rule.suggestion;
    if (rule.groupBy) result.groupBy = rule.groupBy;
    return result;
  }
  if (isWarn) {
    return {
      ruleId: input.source + '/warn-default',
      category: 'runtime',
      title: 'WARN · ' + (input.target || 'Codex'),
      noise: true
    };
  }
  return {
    ruleId: input.source + '/unknown',
    category: 'unknown',
    title: input.target || 'Codex 日志错误',
    noise: false
  };
}
