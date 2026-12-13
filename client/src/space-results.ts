import type { Evidence } from '../../shared/contracts';

// Display only. Keep the full result set accessible and leave chat grounding unchanged.
// A gap of 0.15 separated the off-topic tail in the DNS/TLS smoke test. Scores are
// rank signals, not probabilities. Literal keyword matches have their own ordering.
export function groupMatches<T extends Pick<Evidence, 'score' | 'semantic'>>(sources: T[]) {
  const first = sources[0];
  const boundary = first?.semantic != null ? sources.findIndex(source => first.score - source.score > 0.15) : -1;
  return boundary < 0 ? { primary: sources, more: [] as T[] }
    : { primary: sources.slice(0, boundary), more: sources.slice(boundary) };
}
