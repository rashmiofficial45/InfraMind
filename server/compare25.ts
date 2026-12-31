// Comparison evidence must belong to the requested subjects. A difference
// measured against an unrelated baseline is not an absolute measurement.
type Mentions = (term:string, text:string) => boolean;
const relative = /\b(?:compared (?:to|with|against)|in contrast (?:to|with)|unlike|versus|advantages? over|(?:twice|half|double|\d+ times) (?:the )?[a-z-]+ of|(?<!rather |other )than)\s+/gi;

export function relevantContrast(text:string, subject:string, terms:string[], mentions:Mentions) {
  for (const match of text.matchAll(relative)) {
    const rhs = text.slice(match.index! + match[0].length);
    // An upper or lower bound is useful on its own. A multiplier needs a reference.
    if (/than\s+$/i.test(match[0]) && /^\d/.test(rhs) && !/^\d+(?:\.\d+)?\s*(?:x\b|×|times\b)/i.test(rhs)) continue;
    const boundary = rhs.search(/[,;:]|\b(?:but|while|whereas)\b/i);
    const peer = boundary < 0 ? rhs : rhs.slice(0,boundary);
    const rest = text.slice(0,match.index) + ' ' + (boundary < 0 ? '' : rhs.slice(boundary));
    if (!terms.some(other=>other !== subject &&
      ((mentions(subject,peer) && mentions(other,rest)) || (mentions(other,peer) && mentions(subject,rest))))) return false;
  }
  return true;
}

// Detect common negative/affirmative capability disagreements, without
// inferring a negative from the absence of evidence.
export function capabilityConflict(statements:string[], part:string) {
  if (!/^[a-z -]{2,40}$/i.test(part)) return false;
  const field = new RegExp('\\b'+part+'\\b','i');
  const affirmative = /\b(?:supports?|provides?|offers?|allows?|includes?|has)\s+(?:(?:an?|the|full|optional|native|built-in)\s+){0,2}$/i;
  const negative = /\b(?:(?:not|never|cannot|doesn't|can't)\s+(?:support|provide|offer|allow|include|have)|lacks?|without|no)\s+(?:(?:an?|the|full|optional|native|built-in)\s+){0,2}$/i;
  const readings=new Set<boolean>();
  for (const text of statements) {
    const index=text.search(field);
    if (index<0) continue;
    const before=text.slice(0,index);
    // The end of “does not support” also matches the affirmative verb pattern. Check negation
    // first so a negative statement cannot count as support.
    if (negative.test(before)) readings.add(false);
    else if (affirmative.test(before)) readings.add(true);
  }
  return readings.size>1;
}

// Extract directly stated measurements, preserving the original sentence
// for display. Never compare the magnitude of a relative difference.
const metricUnits = /\b(\d+(?:\.\d+)?)\s*(ns|[uµ]s|ms|s|nanoseconds?|microseconds?|milliseconds?|seconds?|[kmgt]?(?:bps|bits?\/s|b\/s)|(?:kilo|mega|giga|tera)bits? per second)\b/gi;
const scale:Record<string,number> = {n:1, u:1e3,'µ':1e3,m:1e6,s:1e9};
const prefix:Record<string,number> = {k:1e3,m:1e6,g:1e9,t:1e12};
export function measurementConflict(part:string, statements:string[]) {
  const time = /^(?:latency|delay|access time|response time|seek time)$/i.test(part);
  if (!time && !/^(?:bandwidth|throughput|data rate)$/i.test(part)) return false;
  const readings = new Set<number>();
  for (const text of statements) {
    const found=[...text.matchAll(metricUnits)];
    if (found.length!==1 || /\b(?:than|versus|compared)\b/i.test(text)) continue;
    const [,value,unit]=found[0];
    const duration = /^(?:ns|[uµ]s|ms|s|(?:nano|micro|milli)?seconds?)$/i.test(unit);
    if (time!==duration) continue;
    if (time && !/\b(?:latency|delays?|access time|response time|seek time)\b/i.test(text)) continue;
    const initial=unit.toLowerCase()[0];
    // Compare durations in nanoseconds and rates in bits per second. Preserve the case of B when
    // converting byte rates, even though prefix matching ignores case.
    const multiplier=time ? (unit.toLowerCase().startsWith('micro') ? 1e3 : scale[initial]) :
      (prefix[initial] ?? 1) * (/B(?:ps|\/s)$/.test(unit) ? 8 : 1);
    readings.add(Number(value)*multiplier);
  }
  return readings.size>1;
}

// A label or keyword alone is insufficient for a mechanism or transformation.
// Keep qualifiers in the same statement as the action they modify.
const transformation=/\b(?:convert\w*|transform\w*|chang\w*)\b.{0,115}\b(?:to|into|from)\b|\b(?:absorb\w*|capture\w*|collect\w*)\b.{0,100}\b(?:produce\w*|generate\w*|heat\w*|warm\w*|transfer\w*)\b/i;
const output=/\b(?:generat(?:es?|ing|ed)|produces?|delivers?|outputs?|supplies|yields?)\s+(?!(?:is|are|was|were|of|from|varies|power of)\b)[a-z0-9]|\boutput (?:is|of) \d|\bconvert\w*\b.{0,110}\b(?:into|to)\b/i;
const mechanism=/\b(?:by|because|via|due to|through|so that|which (?:causes?|leads?|allows?)|(?:to|into|from) (?:the |an? )?\w+)\b/i;
const condition=/\b(?:when|while|unless|during|until|as long as|if|under|on demand|before|after)\b/i;
const physical=/\b(?:energy|electric\w*|thermal|mechanical|heat\w*|light|radiation|power|steam|photons?)\b/i;
export function contextualClaim(part:string, text:string) {
  if (/^energy (?:conversion|output)$/i.test(part) && !physical.test(text)) return false;
  if (/^(?:\w+ )?conversion$/i.test(part)) return transformation.test(text);
  if (/^(?:\w+ )?output$/i.test(part)) return output.test(text) || transformation.test(text);
  if (/^how\b/i.test(part)) {
    // "How" asks for an explanation. For a scoped situation demand the
    // situation itself or an explicit operating condition, not just a definition.
    if (!mechanism.test(text)) return false;
    const destination=/\b(?:reach(?:es)?|arrives? at|flows? to|gets? to|moves? to|travels? to) (?:the )?([a-z-]+)$/i.exec(part);
    if (destination && !text.toLowerCase().split(/\W+/).includes(destination[1].toLowerCase())) return false;
    const scope=/\b(?:in|on|during|under) (?:an? |the )?([a-z-]+)$/i.exec(part);
    if (scope && !condition.test(text) && !text.toLowerCase().split(/\W+/).includes(scope[1].toLowerCase())) return false;
  }
  return undefined;
}
