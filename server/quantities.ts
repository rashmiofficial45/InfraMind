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
export function unitInfo(name: string) {
  const key = name.toLowerCase();
  const singular = key === 'ms' ? key : key.replace(/s$/, '');
  return units.get(singular) ?? [singular, 1] as const;
}
function utcDay(value: string) {
  // UTC midnight keeps calendar days equally spaced across daylight saving changes. Round-trip the
  // date to reject values JavaScript rolls into the next month.
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(value + 'T')) return date.getTime() / 86400000;
}
const operations = {
  total: 'add', sum: 'add', combined: 'add', average: 'average', mean: 'average',
  difference: 'subtract', ratio: 'ratio', percentage: 'percent', maximum: 'max', minimum: 'min',
  product: 'multiply', quotient: 'divide', convert: 'convert', 'days between': 'dates',
} as const;

// Expand a shared noun before splitting the operands. Both retrieval queries need the
// subject and the measure, even when the user only spells each of them out once.
function pairedPlan(text: string) {
  if (text.length > 300) return;
  const comparison = /^which ([\p{L}-]+) has (more|fewer) ([\p{L} -]+?),\s*([\p{L} -]+?) (?:or|and) ([\p{L} -]+?),? and by how many(?: ([\p{L} -]+))?$/iu.exec(text);
  const sum = /^(?:(?:what is|calculate|find) (?:the )?)?(?:total|combined|sum of) ([\p{L} -]+?)(?: amount)? (?:for|across) (?:the )?([\p{L} -]+?) and ([\p{L} -]+?) ([\p{L}-]+s) in ([a-z]{3})$/iu.exec(text);
  if (!comparison && !sum) return;
  const [, , direction, measure, a, b, suffix] = comparison ?? [];
  const metric = (sum?.[1] ?? measure).toLowerCase();
  if (suffix && !(' ' + metric).endsWith(' ' + suffix.toLowerCase())) return;
  const noun = sum ? sum[4].replace(/(ch|sh|ss|x)es$/i, '$1').replace(/([^s])s$/i, '$1') : comparison![1];
  const subjects = (sum ? [sum[2], sum[3]] : [a, b]).map(name => name + ' ' + noun);
  if (subjects[0].toLowerCase() === subjects[1].toLowerCase() ||
      subjects.some(name => name.length > 80 || /\b(?:and|or|except|excluding)\b/i.test(name))) return;
  return {
    operation: sum ? 'add' as const : 'subtract' as const,
    parts: subjects.map(subject => subject + ' ' + metric),
    target: sum?.[5].toUpperCase(), pair: { subjects, metric, direction: direction?.toLowerCase() },
  };
}

export function numericPlan(question: string) {
  const pair = pairedPlan(question.trim().replace(/[?.!]+$/, ''));
  if (pair) return pair;
  // In “what percent of A is B”, A is the denominator. Put B first to match the calculator’s
  // operand order.
  const text = question.trim()
    .replace(/^what percent(?:age)? of (.+?) is (.+?)[?.!]*$/i, 'percentage of $2 and $1')
    .replace(/^how many days (?:are there )?between /i, 'days between ')
    .replace(/^which (?:is )?(?:larger|greater|higher),? /i, 'maximum of ')
    .replace(/^which (?:is )?(?:smaller|lower),? /i, 'minimum of ')
    .replace(/ (?:or) /gi, ' and ').replace(/[?.!]+$/, '');
  const prefix = /^(?:(?:what is|calculate|find|give me|show me) (?:the )?)?(total|sum|combined|average|mean|difference|ratio|percentage|maximum|minimum|product|quotient|convert|days between)\s+(.+)$/i.exec(text);
  if (!prefix) return;
  const operation = operations[prefix[1].toLowerCase() as keyof typeof operations];
  // In a ratio, "to" separates operands even when a request verb precedes it.
  // Parse this before looking for an output unit, including one-word operands.
  const args = operation === 'ratio' && !/,|\b(?:and|versus)\b/i.test(prefix[2])
    ? prefix[2].replace(/\s+to\s+/i, ' and ') : prefix[2];
  const target = /\s+(?:in|to) ([a-z]+)$/i.exec(args);
  const body = target ? args.slice(0, target.index) : args;
  const parts = body.replace(/^(?:of|between) /i, '').split(/,\s*(?:and )?|\s+(?:and|versus|divided by)\s+/i)
    .map(piece => piece.trim().replace(/^the /i, ''));
  if (parts.length > 4 || parts.some(part => !/^[\p{L}\d _.-]{2,90}$/u.test(part))) return;
  if (operation === 'convert' ? !target || parts.length !== 1 : parts.length < 2) return;
  return { operation, parts, target: target?.[1] };
}

type Line = ReturnType<typeof indexEvidence>[number];

function pairedOperand(plan: NonNullable<ReturnType<typeof pairedPlan>>, index: number, lines: Line[]) {
  const { subjects, metric } = plan.pair;
  const subject = subjects[index].toLowerCase();
  return lines.flatMap(line => {
    const text = line.text.trim().toLowerCase().replace(/^the /, '');
    if (!text.startsWith(subject + ' ')) return [];
    const predicate = text.slice(subject.length + 1);
    if (plan.target) {
      const money = /^(?:received|paid|earned) (?:an? )?([\p{L} -]+?) of ([a-z]{3}) (\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?: for (?:the )?([\p{L} -]+))?\.?$/u.exec(predicate);
      if (!money || money[1] !== metric || /\b(?:if|unless|except|not|per|each)\b/.test(predicate)) return [];
      // Keep minor units integral through the calculation so a decimal never rounds up.
      const value = Number(money[3].replaceAll(',', '') + (money[4] ?? '').padEnd(2, '0'));
      if (!Number.isSafeInteger(value)) return [];
      return [{ line, value, unit: money[2].toUpperCase(), scope: predicate.split(' ')[0] + ' ' + (money[5] ?? '') }];
    }
    const count = /^(?:has|holds|contains) (\d{1,3}(?:,\d{3})+|\d+) ([\p{L} -]+?)(?: in (?:its|the) ([\p{L} -]+))?\.?$/u.exec(predicate);
    if (!count || (count[3] ? count[3] + ' ' : '') + count[2] !== metric) return [];
    const value = Number(count[1].replaceAll(',', ''));
    return Number.isSafeInteger(value) ? [{ line, value, unit: metric, scope: '' }] : [];
  });
}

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
  // Two distinct observations suffice to prove ambiguity. Equivalent values in
  // different units are one observation after normalization.
  const first = candidates[0];
  if (!first) return [];
  const other = candidates.find(item => item.dimension !== first.dimension || item.value !== first.value);
  return other ? [first, other] : [first];
}

function displayMoney(minor: number) {
  const digits = String(minor).padStart(3, '0');
  const fraction = digits.slice(-2).replace(/0+$/, '');
  return Number(digits.slice(0, -2)).toLocaleString('en-US') + (fraction ? '.' + fraction : '');
}

export function numericAnswer(plan: NonNullable<ReturnType<typeof numericPlan>>, sources: Evidence[], presentation: Presentation) {
  const lines = indexEvidence(sources);
  function evidence(rows: Line[]) {
    const quotes = rows.map(({ source, text }) => ({ source, text }));
    return readSelection(JSON.stringify({ state: 'answered', quotes }), sources, presentation.format, presentation);
  }
  if ('pair' in plan && plan.pair) {
    const inputs = plan.parts.map((_, i) => pairedOperand(plan, i, lines));
    if (inputs.some(group => group.length !== 1)) return;
    const [left, right] = inputs.flat();
    if (left.unit !== right.unit || left.scope !== right.scope || (plan.target && left.unit !== plan.target)) return;
    const operands = [left.value, right.value];
    const result = calculate({ operation: plan.operation, operands });
    if (result === undefined || !Number.isSafeInteger(result)) return;
    const checked = evidence([left.line, right.line]);
    if (checked.state !== 'answered' || checked.citations.length !== 2) return;
    const { direction, subjects } = plan.pair;
    const winner = (result > 0) === (direction === 'more') ? subjects[0] : subjects[1];
    const label = plan.target ? 'Total' : result === 0 ? 'Equal counts' : winner + ' has ' + direction;
    const display = plan.target ? displayMoney : String;
    const formula = plan.target ? operands.map(display).join(' + ') : Math.max(...operands) + ' − ' + Math.min(...operands);
    return { ...checked, text: checked.text + '\n\n**' + label + '** — ' + formula + ' = ' + display(Math.abs(result)) + ' ' + left.unit, partial: false };
  }
  const inputs = plan.parts.map(part => operand(part, lines));
  const known = inputs.flat();
  if (!known.length) return;
  const checked = evidence(known.map(item => item.line));
  if (checked.state !== 'answered') return;
  const incomplete = (reason: string) => ({ ...checked, text: checked.text + '\n\n' + reason, partial: true });
  // Keep verified measurements visible when an operand is missing or ambiguous. Computing with the
  // flattened list could silently substitute an extra reading for the missing one.
  const missing = plan.parts.filter((_, i) => !inputs[i].length);
  const conflicting = plan.parts.filter((_, i) => inputs[i].length > 1);
  if (missing.length || conflicting.length) {
    return incomplete([
      missing.length && 'No verified value was found for ' + missing.join(', ') + '.',
      conflicting.length && 'Conflicting values were found for ' + conflicting.join(', ') + '. Please specify which value applies.',
    ].filter(Boolean).join(' '));
  }
  const dimension = known[0].dimension;
  const operation = plan.operation;
  const dates = operation === 'dates';
  const scalar = ['percent', 'ratio', 'divide'].includes(operation);
  const output = dates ? 'days' : plan.target ?? known[0].unit;
  const [target, scale] = unitInfo(output);
  if (known.some(item => item.dimension !== dimension)) {
    const labels = known.map((item, i) => plan.parts[i] + ' (' + (item.unit || 'unitless') + ')');
    const reason = operation === 'ratio' ? 'A dimensionless ratio requires compatible units.'
      : 'The units are incompatible with this operation.';
    return incomplete(reason + ' Check ' + labels.join(' and ') + '.');
  }
  if ((dimension === 'date') !== dates ||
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
