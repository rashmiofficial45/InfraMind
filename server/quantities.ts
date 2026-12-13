import type { Evidence } from '../shared/contracts.js';
import type { Presentation } from './answer-layout.js';
import { calculate } from './calculation.js';
import { indexEvidence, readSelection } from './grounding.js';

const units = new Map<string, [string, number]>();
for (const [dimension, scales] of Object.entries({
  duration: { ms: .001, millisecond: .001, second: 1, minute: 60, hour: 3600, day: 86400, week: 604800 },
  data: { byte: 1, kb: 1000, mb: 1e6, gb: 1e9, kib: 1024, mib: 1048576, gib: 1073741824 },
  length: { meter: 1, km: 1000, kilometer: 1000, cm: .01, centimeter: .01 },
})) {
  for (const [unit, scale] of Object.entries(scales)) units.set(unit, [dimension, scale]);
}
function unitInfo(name: string) {
  const key = name.toLowerCase();
  const singular = key === 'ms' ? key : key.replace(/s$/, '');
  return units.get(singular) ?? [singular, 1] as const;
}
function utcDay(value: string) {
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(value + 'T')) return date.getTime() / 86400000;
}
const operations = {
  total: 'add', sum: 'add', combined: 'add', average: 'average', mean: 'average',
  difference: 'subtract', ratio: 'ratio', percentage: 'percent', maximum: 'max', minimum: 'min',
  product: 'multiply', quotient: 'divide', convert: 'convert', 'days between': 'dates',
} as const;

export function numericPlan(question: string) {
  const text = question.trim()
    .replace(/^what percent(?:age)? of (.+?) is (.+?)[?.!]*$/i, 'percentage of $2 and $1')
    .replace(/^ratio of (.+?) to (.+)$/i, 'ratio of $1 and $2')
    .replace(/^how many days (?:are there )?between /i, 'days between ')
    .replace(/^which (?:is )?(?:larger|greater|higher),? /i, 'maximum of ')
    .replace(/^which (?:is )?(?:smaller|lower),? /i, 'minimum of ')
    .replace(/ (?:or) /gi, ' and ').replace(/[?.!]+$/, '');
  const prefix = /^(?:(?:what is|calculate|find|give me|show me) (?:the )?)?(total|sum|combined|average|mean|difference|ratio|percentage|maximum|minimum|product|quotient|convert|days between)\s+(.+)$/i.exec(text);
  if (!prefix) return;
  const operation = operations[prefix[1].toLowerCase() as keyof typeof operations];
  const target = /\s+(?:in|to) ([a-z]+)$/i.exec(prefix[2]);
  const body = target ? prefix[2].slice(0, target.index) : prefix[2];
  const parts = body.replace(/^(?:of|between) /i, '').split(/,\s*(?:and )?|\s+(?:and|versus|divided by)\s+/i)
    .map(piece => piece.trim().replace(/^the /i, ''));
  if (parts.length > 4 || parts.some(part => !/^[\p{L}\d _.-]{2,90}$/u.test(part))) return;
  if (operation === 'convert' ? !target || parts.length !== 1 : parts.length < 2) return;
  return { operation, parts, target: target?.[1] };
}

type Line = ReturnType<typeof indexEvidence>[number];
function operand(part: string, lines: Line[]) {
  const label = part.toLowerCase().replace(/[-_ ]+/g, ' ');
  const candidates = lines.flatMap(line => {
    const match = /^([\p{L}\d _.-]+?)(?:\s+(?:is|was|lasts|uses|has)\s+|\s*[:=]\s*)(\d{4}-\d{2}-\d{2}|-?\d+(?:\.\d+)?)(?:\s+([a-z]+))?\.?$/iu.exec(line.text.trim());
    if (!match) return [];
    const field = match[1].toLowerCase().replace(/^the /, '').replace(/[-_ ]+/g, ' ');
    const title = line.title.toLowerCase().replace(/\.(txt|md|pdf)$/, '').replace(/[-_ ]+/g, ' ');
    if (label !== field && label !== title + ' ' + field) return [];
    const date = /^\d{4}-/.test(match[2]);
    const value = date ? utcDay(match[2]) : Number(match[2]);
    if (value === undefined || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER || (date && match[3])) return [];
    const unit = date ? 'date' : match[3] ?? '';
    const [dimension, scale] = unitInfo(unit);
    return [{ value: value * scale, unit, dimension, line }];
  });
  if (candidates.length && candidates.every(item => item.dimension === candidates[0].dimension && item.value === candidates[0].value)) return candidates[0];
}

export function numericAnswer(plan: NonNullable<ReturnType<typeof numericPlan>>, sources: Evidence[], presentation: Presentation) {
  const lines = indexEvidence(sources);
  const inputs = plan.parts.map(part => operand(part, lines));
  const known = inputs.filter(input => input !== undefined);
  if (!known.length) return;
  const quotes = known.map(item => ({ source: item.line.source, text: item.line.text }));
  const checked = readSelection(JSON.stringify({ state: 'answered', quotes }), sources, presentation.format, presentation);
  if (checked.state !== 'answered') return;
  const incomplete = (reason: string) => ({ ...checked, text: checked.text + '\n\n' + reason, partial: true });
  if (known.length !== inputs.length) return incomplete('A required value is missing or conflicting. Please specify the source.');
  const dimension = known[0].dimension;
  const operation = plan.operation;
  const dates = operation === 'dates';
  const scalar = ['percent', 'ratio', 'divide'].includes(operation);
  const output = dates ? 'days' : plan.target ?? known[0].unit;
  const [target, scale] = unitInfo(output);
  if (known.some(item => item.dimension !== dimension) || (dimension === 'date') !== dates ||
      (dates && plan.target && !/^days?$/i.test(plan.target)) || (!dates && dimension !== target) ||
      (scalar && plan.target) || (operation === 'multiply' && dimension)) {
    return incomplete('The units are incompatible with this operation.');
  }
  const operands = known.map(item => dates || scalar ? item.value : item.value / scale);
  const result = operation === 'convert' ? operands[0] : calculate({ operation: dates ? 'subtract' : operation, operands });
  if (result === undefined || !Number.isFinite(result)) return incomplete('The calculation is undefined for these operands.');
  const value = operation === 'subtract' || dates ? Math.abs(result) : result;
  const winner = operation === 'max' || operation === 'min'
    ? ' (' + plan.parts.filter((_, i) => operands[i] === result).join(', ') + ')' : '';
  const suffix = operation === 'percent' ? '%' : operation === 'ratio' ? ':1' : scalar || !output ? '' : ' ' + output;
  return { ...checked, text: checked.text + '\n\n**Result:** ' + Number(value.toPrecision(15)) + suffix + winner, partial: false };
}
