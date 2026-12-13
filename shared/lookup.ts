// Routing is deliberately based only on the current user input. Never expand a
// public query with document text, incident details, or prior conversation turns.
export const lookupModes = ['private', 'auto', 'web', 'location'] as const;
export type LookupMode = typeof lookupModes[number];
export type PublicLookup = { kind: 'web' | 'location'; query: string; places?: [string, string]; calculation?: 'time difference' };
export type ToolResult = PublicLookup & {
  markdown?: boolean;
  provider: string;
  status: 'found' | 'partial' | 'empty';
  links: { title: string; url: string }[];
};

const privateInput = /(?:[\r\n@\\/=]|https?:|\b(?:password|passphrase|secret|bearer|authorization|credentials?|token|api[ -]?key|localhost|intranet|private|internal|uploaded|my files?|our (?:company|server|site|incident)|this (?:pdf|file|document)|my location)\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\.(?:local|corp|internal|lan)\b|[a-z\d_-]{28,})/i;
const locationIntent = /^(?:where (?:is|are)|where can i find|locate|find (?:the )?location of|(?:(?:what (?:is|are)|give me|show me|find) (?:the )?)?(?:location|coordinates|latitude and longitude|time ?zone) (?:of|for|in)|show (?:me )?a map of)\s+(.+?)(?:\s+located|\s+on (?:a |the )?map)?[?.!]*$/i;
const formatSuffix = /(?:,\s*|\s+)(?:as|using|in|with)\s+(?:an? )?(?:markdown table|table|checklist|check boxes|bullet points?|bullets|numbered list|ordered list|outline|paragraphs?|prose|briefing|executive summary|block quotes?|quotes?)[.!?]*$/i;
const personalContext = /\b(?:my (?:notes?|account|documents?|address|home|location|server|password|files?)|our (?:files?|documents?|notes?)|attached (?:pdf|document|file)|this (?:attachment|upload)|ssh key|access key|client secret)\b|\.(?:pdf|docx?|xlsx?|md|txt)\b/i;

export function publicLookup(question: string, mode: LookupMode): PublicLookup | undefined {
  const plain = question.trim();
  if (mode === 'private' || !plain || plain.length > 160 || privateInput.test(plain) || personalContext.test(plain)) return;
  const topic = plain.replace(formatSuffix, '').trim();
  const pair = /^(?:(?:what is (?:the )?|calculate (?:the )?)?(time difference)(?: in hours and minutes)? between |compare (?:the )?(?:coordinates(?: and time zones?)?|time zones?|locations?) (?:of|for) )(.+?)\s+(?:and|with|versus)\s+(.+?)[?.!]*$/i.exec(topic);
  if (mode !== 'web' && pair) {
    const second = pair[1] ? pair[3].replace(/\s+in hours and minutes$/i, '') : pair[3];
    if (validPlace(pair[2]) && validPlace(second)) return {
      kind: 'location', query: topic, places: [pair[2], second], ...(pair[1] && { calculation: 'time difference' }),
    };
  }
  const place = locationIntent.exec(topic)?.[1];
  if (mode === 'location' || (mode === 'auto' && place)) {
    const query = (place ?? topic).replace(/[?!]+$/, '').trim();
    if (!validPlace(query)) return;
    return { kind: 'location', query };
  }
  return { kind: 'web', query: topic };
}

function validPlace(query: string) {
  return /^[\p{L}\p{M}\d '’.,-]{2,80}$/u.test(query) && /\p{L}/u.test(query)
    && query.split(',').every(part => part.trim()) && !/^(?:my |our |the (?:file|server)|it$|here$|this$|that$)/i.test(query);
}

export function mixedLookup(question: string, mode: LookupMode) {
  if (mode !== 'auto') return;
  const split = /^([^;]{2,1400}?)\s*;\s*(web|location):\s*([^;]{2,160})$/i.exec(question.trim());
  if (!split) return;
  return { document: split[1], external: publicLookup(split[3], split[2].toLowerCase() as 'web' | 'location') };
}
