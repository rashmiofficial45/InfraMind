// Parsing and matching for "@" file tags and "/" commands. Kept free of React so the edge cases
// can be tested directly.

export type Trigger = { kind: 'file' | 'command'; start: number; query: string };

// A trigger must start a word. Email addresses, "and/or" and dates stay plain text.
export function findTrigger(text: string, caret: number): Trigger | undefined {
  const before = text.slice(0, caret);
  const command = /(?:^|\s)\/([a-z]*)$/i.exec(before);
  if (command) return { kind: 'command', start: caret - command[1].length - 1, query: command[1].toLowerCase() };
  // File names can contain spaces.
  const file = /(?:^|\s)@((?!\s)[^@\n]{0,80})$/.exec(before);
  if (file) return { kind: 'file', start: caret - file[1].length - 1, query: file[1].toLowerCase() };
}

// Replace the typed trigger and report where the caret belongs.
export function replaceTrigger(text: string, start: number, caret: number, insert: string) {
  const before = text.slice(0, start);
  let after = text.slice(caret);
  if (!insert || /\s$/.test(insert)) after = !insert && !before ? after.trimStart() : after.replace(/^[^\S\n]+/, '');
  return { text: before + insert + after, caret: before.length + insert.length };
}

type Titled = { title: string };

// Prefer names that start with the query, then words that do, then any match.
export function matchFiles<T extends Titled>(files: T[], query: string): T[] {
  const plain = (value: string) => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
  const wanted = plain(query);
  if (query && !wanted) return [];
  const score = (title: string) => {
    const name = plain(title);
    return name.startsWith(wanted) ? 0 : name.includes(' ' + wanted) ? 1 : name.includes(wanted) ? 2 : -1;
  };
  return files.map(file => ({ file, rank: score(file.title) })).filter(item => item.rank >= 0)
    .sort((a, b) => a.rank - b.rank).map(item => item.file);
}

// Someone can type or paste a complete "@name" and send it without using the menu.
export function typedTag<T extends Titled>(text: string, files: T[]) {
  const lower = text.toLowerCase();
  for (const file of [...files].sort((a, b) => b.title.length - a.title.length)) {
    const tag = '@' + file.title.toLowerCase();
    const at = lower.indexOf(tag);
    if (at < 0 || (at > 0 && !/\s/.test(text[at - 1])) || /[\p{L}\p{N}_-]/u.test(text[at + tag.length] ?? '')) continue;
    return { file, text: text.slice(0, at) + text.slice(at + 1) };
  }
}

export type CommandAction = 'tag' | 'upload' | 'new' | 'format' | 'export';
export type Command = { name: string; title: string; detail: string } & ({ prompt: string } | { action: CommandAction });

// Prompts end with a space when they need a subject, so the reader can keep typing.
export const promptCommands: Command[] = [
  { name: 'summarize', title: 'Summarize', detail: 'The main points as bullets', prompt: 'Summarize the main points in bullet points' },
  { name: 'steps', title: 'Step by step', detail: 'Walk through a procedure', prompt: 'Walk me through the steps to ' },
  { name: 'checklist', title: 'Checklist', detail: 'Turn a task into tick boxes', prompt: 'Give me a checklist for ' },
  { name: 'compare', title: 'Compare', detail: 'Put two things side by side', prompt: 'Compare ' },
  { name: 'table', title: 'Table', detail: 'Show the details in a table', prompt: 'Show in a table ' },
  { name: 'numbers', title: 'Key numbers', detail: 'Important figures and dates', prompt: 'List the key numbers and dates' },
  { name: 'explain', title: 'Explain simply', detail: 'Plain words, no jargon', prompt: 'Explain in simple terms ' },
];

export function matchCommands(commands: Command[], query: string) {
  const starts = commands.filter(item => item.name.startsWith(query));
  return [...starts, ...commands.filter(item => !starts.includes(item) && query.length > 1 &&
    item.title.toLowerCase().split(' ').some(word => word.startsWith(query)))];
}
