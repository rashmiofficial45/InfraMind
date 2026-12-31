import { maxSelections } from './answer-layout.js';

export type AnswerIntent =
  | 'fact'
  | 'lookup'
  | 'calculation'
  | 'clarification'
  | 'summary'
  | 'comparison'
  | 'analytical';

export interface GenerateMeta {
  lineCount?: number;
  maxLineId?: number;
  intent?: AnswerIntent;
}

export interface ContextBudgetOptions {
  contextTokens?: number;
  systemTokens: number;
  questionTokens: number;
  historyTokens?: number;
  metadataTokens?: number;
  outputTokens: number;
  chatTemplateTokens?: number;
  safetyMarginTokens?: number;
  calibrationFactor?: number;
}

export interface BudgetedSelection<T> {
  lines: T[];
  estimatedTokens: number;
  evidenceBudgetTokens: number;
  availableTokens: number;
  droppedCount: number;
  overflow: boolean;
}

// Conservative, script-aware estimator (deliberately avoids assuming 4 chars/token globally).
// Calibrated further via optional PROMPT_TOKEN_CALIBRATION against Ollama prompt_eval_count.
export function estimateTokens(text: string, calibrationFactor = 1): number {
  if (!text) return 0;
  let estimate = 0;
  let asciiWordRun = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    // Surrogate pair (emoji / rare scripts): conservatively 2 tokens.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      if (asciiWordRun) {
        estimate += Math.ceil(asciiWordRun / 3.4);
        asciiWordRun = 0;
      }
      estimate += 2;
      i += 2;
      continue;
    }
    if (code <= 0x7f) {
      // ASCII letters & spaces pack relatively well (~3.4 chars/token).
      if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x20) {
        asciiWordRun++;
      } else {
        if (asciiWordRun) {
          estimate += Math.ceil(asciiWordRun / 3.4);
          asciiWordRun = 0;
        }
        // Digits, JSON punctuation, pipes, markdown fences, newlines split densely.
        if (code === 0x0a || code === 0x0d) estimate += 0.5;
        else if (code >= 0x30 && code <= 0x39) estimate += 0.7;
        else estimate += 0.55;
      }
    } else if (
      // CJK ideographs, Hiragana, Katakana, Hangul: ~1.35 tokens per character conservatively.
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      if (asciiWordRun) {
        estimate += Math.ceil(asciiWordRun / 3.4);
        asciiWordRun = 0;
      }
      estimate += 1.35;
    } else {
      // Other non-Latin scripts (Devanagari, Arabic, Cyrillic, Greek, accented runs).
      if (asciiWordRun) {
        estimate += Math.ceil(asciiWordRun / 3.4);
        asciiWordRun = 0;
      }
      estimate += 0.75;
    }
    i++;
  }
  if (asciiWordRun) estimate += Math.ceil(asciiWordRun / 3.4);
  return Math.max(1, Math.ceil(estimate * calibrationFactor));
}

export function calibrateFactor(estimatedTokens: number, actualPromptTokens: number): number {
  if (!Number.isFinite(estimatedTokens) || estimatedTokens <= 0 || !Number.isFinite(actualPromptTokens) || actualPromptTokens <= 0) {
    return 1;
  }
  return Math.min(2, Math.max(0.5, Number((actualPromptTokens / estimatedTokens).toFixed(3))));
}

export function computeEvidenceBudget(options: ContextBudgetOptions) {
  const contextTokens = options.contextTokens ?? 4096;
  const chatTemplateTokens = options.chatTemplateTokens ?? 48;
  const safetyMarginTokens = options.safetyMarginTokens ?? Math.max(128, Math.ceil(contextTokens * 0.08));
  const fixedOverhead =
    options.systemTokens +
    chatTemplateTokens +
    options.questionTokens +
    (options.historyTokens ?? 0) +
    (options.metadataTokens ?? 0);
  const availableTokens = Math.max(0, contextTokens - options.outputTokens - safetyMarginTokens);
  const evidenceBudgetTokens = Math.max(0, availableTokens - fixedOverhead);
  return {
    contextTokens,
    safetyMarginTokens,
    availableTokens,
    evidenceBudgetTokens,
    fixedOverhead,
    overflow: fixedOverhead > availableTokens,
  };
}

export function trimHistoryToBudget<T extends { question: string; answer: string }>(
  history: T[],
  maxTokens: number,
  calibrationFactor = 1,
): { turns: T[]; tokens: number; droppedCount: number } {
  if (maxTokens <= 0 || !history.length) return { turns: [], tokens: 0, droppedCount: history.length };
  const kept: T[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const turn = history[i];
    const cost = estimateTokens(turn.question, calibrationFactor) + estimateTokens(turn.answer, calibrationFactor) + 12;
    if (used + cost > maxTokens) break;
    kept.push(turn);
    used += cost;
  }
  kept.reverse();
  return { turns: kept, tokens: used, droppedCount: history.length - kept.length };
}

export function adaptiveOutputBudget(
  mode: 'lines' | 'web-lines' | 'selection' | 'general',
  maxTokens: number,
  meta?: GenerateMeta,
): number {
  if (mode === 'lines' || mode === 'web-lines') {
    const cap = mode === 'web-lines' ? 96 : 128;
    const min = 40;
    const lineCount = meta?.lineCount !== undefined && Number.isInteger(meta.lineCount) && meta.lineCount > 0
      ? meta.lineCount
      : 10;
    const selectedCap = Math.min(maxSelections, lineCount);
    const maxId = meta?.maxLineId ?? lineCount;
    // Account for JSON wrapper `{"lines":[]}` + worst-case multi-digit integer tokens + comma + safety cushion.
    const idTokens = maxId >= 100 ? 4 : maxId >= 10 ? 3 : 2;
    const computed = 24 + selectedCap * (idTokens + 1);
    return Math.min(maxTokens, cap, Math.max(min, computed));
  }
  if (mode === 'general' && meta?.intent) {
    if (meta.intent === 'clarification') return Math.min(maxTokens, 96);
    if (meta.intent === 'lookup' || meta.intent === 'fact') return Math.min(maxTokens, Math.max(128, maxTokens));
  }
  return maxTokens;
}

const normalizeExcerpt = (text: string) => text.replace(/\s+/g, ' ').trim();

// Deduplicate exact repeated excerpts within the same source/record/page while preserving
// distinct records so multi-document comparisons never lose provenance.
export function dedupeExcerpts<T extends { source: number; text: string }>(
  excerpts: T[],
  recordIdForSource?: (sourceId: number) => string | undefined,
  pageForSource?: (sourceId: number) => number | undefined,
): T[] {
  const seen = new Set<string>();
  return excerpts.filter(item => {
    const norm = normalizeExcerpt(item.text);
    const isTable = norm.includes('|') || item.text.includes('\n');
    // Only deduplicate identical table/code blocks when same source & exact text.
    const rec = recordIdForSource?.(item.source) ?? `src:${item.source}`;
    const page = pageForSource?.(item.source);
    const key = isTable || page === undefined
      ? JSON.stringify([rec, item.source, norm])
      : JSON.stringify([rec, page, norm]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function estimateLineTokens(line: { line?: number; source: number; text: string; format?: string }, calibrationFactor: number) {
  // Include serialized line number, optional `[source N, format]. `, quotes and JSON escaping overhead.
  const lineOverhead = 12 + (line.format ? 4 : 0);
  return estimateTokens(JSON.stringify(line.text), calibrationFactor) + lineOverhead;
}

export function budgetEvidenceLines<T extends { source: number; text: string; line?: number; format?: string }>(
  lines: T[],
  options: ContextBudgetOptions & { balanceByRecord?: (sourceId: number) => string | undefined },
): BudgetedSelection<T> {
  const factor = options.calibrationFactor ?? 1;
  const budget = computeEvidenceBudget(options);
  if (!lines.length) {
    return {
      lines: [],
      estimatedTokens: budget.fixedOverhead,
      evidenceBudgetTokens: budget.evidenceBudgetTokens,
      availableTokens: budget.availableTokens,
      droppedCount: 0,
      overflow: budget.overflow,
    };
  }

  let ordered: T[] = lines;
  if (options.balanceByRecord) {
    const buckets = new Map<string, T[]>();
    for (const line of lines) {
      const key = options.balanceByRecord(line.source) ?? String(line.source);
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(line);
    }
    if (buckets.size > 1) {
      const groups = [...buckets.values()];
      const roundRobin: T[] = [];
      const maxLen = Math.max(...groups.map(g => g.length));
      for (let i = 0; i < maxLen; i++) {
        for (const group of groups) {
          if (i < group.length) roundRobin.push(group[i]);
        }
      }
      ordered = roundRobin;
    }
  }

  const chosen: T[] = [];
  let evidenceTokens = 0;
  let overflow = budget.overflow;
  for (const line of ordered) {
    const cost = estimateLineTokens(line, factor);
    if (chosen.length === 0 && cost > budget.evidenceBudgetTokens) {
      // Never silently discard every piece of evidence; keep the top candidate and flag overflow explicitly.
      chosen.push(line);
      evidenceTokens += cost;
      overflow = true;
      continue;
    }
    if (evidenceTokens + cost > budget.evidenceBudgetTokens) {
      overflow = true;
      continue;
    }
    chosen.push(line);
    evidenceTokens += cost;
  }

  // Restore original relative reading order for readability inside the prompt.
  const originalOrder = new Map(lines.map((l, idx) => [l, idx]));
  chosen.sort((a, b) => (originalOrder.get(a) ?? 0) - (originalOrder.get(b) ?? 0));

  return {
    lines: chosen,
    estimatedTokens: budget.fixedOverhead + evidenceTokens,
    evidenceBudgetTokens: budget.evidenceBudgetTokens,
    availableTokens: budget.availableTokens,
    droppedCount: lines.length - chosen.length,
    overflow,
  };
}

export function budgetComponentPlan<
  T extends { source: number; text: string; line: number; format?: string },
>(
  lines: T[],
  groups: { part: string; ids: number[] }[],
  options: ContextBudgetOptions,
): { lines: T[]; groups: { part: string; ids: number[] }[]; budget: BudgetedSelection<T> } {
  const factor = options.calibrationFactor ?? 1;
  const budget = computeEvidenceBudget(options);
  const byId = new Map(lines.map(l => [l.line, l]));
  const keptIds = new Set<number>();
  let evidenceTokens = 0;
  let overflow = budget.overflow;

  // Phase 1: keep at least the best candidate for each non-empty question part first.
  for (const group of groups) {
    const firstId = group.ids[0];
    if (firstId === undefined || keptIds.has(firstId)) continue;
    const entry = byId.get(firstId);
    if (!entry) continue;
    const cost = estimateLineTokens(entry, factor);
    if (keptIds.size > 0 && evidenceTokens + cost > budget.evidenceBudgetTokens) {
      overflow = true;
      continue;
    }
    if (cost > budget.evidenceBudgetTokens) overflow = true;
    keptIds.add(firstId);
    evidenceTokens += cost;
  }

  // Phase 2: fill remaining budget with secondary candidates round-robin across parts.
  const maxDepth = Math.max(0, ...groups.map(g => g.ids.length));
  for (let depth = 1; depth < maxDepth; depth++) {
    for (const group of groups) {
      const id = group.ids[depth];
      if (id === undefined || keptIds.has(id)) continue;
      const entry = byId.get(id);
      if (!entry) continue;
      const cost = estimateLineTokens(entry, factor);
      if (evidenceTokens + cost > budget.evidenceBudgetTokens) {
        overflow = true;
        continue;
      }
      keptIds.add(id);
      evidenceTokens += cost;
    }
  }

  const keptLines = lines.filter(l => keptIds.has(l.line));
  const keptGroups = groups.map(g => ({ part: g.part, ids: g.ids.filter(id => keptIds.has(id)) }));
  return {
    lines: keptLines,
    groups: keptGroups,
    budget: {
      lines: keptLines,
      estimatedTokens: budget.fixedOverhead + evidenceTokens,
      evidenceBudgetTokens: budget.evidenceBudgetTokens,
      availableTokens: budget.availableTokens,
      droppedCount: lines.length - keptLines.length,
      overflow,
    },
  };
}
