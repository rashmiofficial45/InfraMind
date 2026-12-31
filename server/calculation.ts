import { z } from 'zod';

const calculation = z.strictObject({
  operation: z.enum(['add', 'subtract', 'multiply', 'divide', 'percent', 'ratio', 'min', 'max', 'average']),
  operands: z.array(z.number().finite()).min(2).max(16),
});

// Return undefined for invalid inputs or non-finite results. Callers must distinguish a rejected
// calculation from a legitimate zero.
export function calculate(input: unknown): number | undefined {
  const parsed = calculation.safeParse(input);
  if (!parsed.success) return;
  const { operands, operation } = parsed.data;
  const [left, right] = operands;
  if (['subtract', 'divide', 'percent', 'ratio'].includes(operation) && operands.length !== 2) return;
  if (['divide', 'percent', 'ratio'].includes(operation) && right === 0) return;
  const total = () => operands.reduce((sum, operand) => sum + operand, 0);
  const operations = {
    add: total, subtract: () => left - right, multiply: () => operands.reduce((product, operand) => product * operand, 1),
    divide: () => left / right, percent: () => 100 * (left / right), ratio: () => left / right,
    min: () => Math.min(...operands), max: () => Math.max(...operands), average: () => total() / operands.length,
  };
  const result = operations[operation]();
  return Number.isFinite(result) ? result : undefined;
}

// The offset depends on daylight saving rules at the requested instant. Preserve the minutes for
// zones with fractional-hour offsets.
export function offsetMinutes(zone: string, instant: Date) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset', hour: 'numeric' })
    .formatToParts(instant);
  const offset = parts.find(part => part.type === 'timeZoneName')?.value;
  if (offset === 'GMT') return 0;
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset ?? '');
  if (match) return (match[1] === '-' ? -1 : 1) * (60 * Number(match[2]) + Number(match[3]));
  throw new Error('Unsupported time zone offset');
}
