/** An explicitly declared numeric actuator over a qualified common AUTO table.
 * Strength is a derived control, never an SDK scalar or an optical sharpness metric.
 */
export type VisionGammaBandTransform = {
  kind: 'x5-common-auto-gamma-band-v1'; lower: number; upper: number; activeRows: number;
  sourceCurve: number[]; gainGrid: number[]; snapshotId: string; layoutHash: string;
};
export type GammaNumericRule = { path: string; min: number; max: number; step?: number; precision?: string; transform?: VisionGammaBandTransform };
const FIELD = '/modules/gamma/auto_attr.curve';
const bad = (): never => { throw new Error('vision_gamma_transform_invalid'); };
const record = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const integer = (v: unknown, low: number, high: number): v is number => finite(v) && Number.isInteger(v) && v >= low && v <= high;
const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
function numericArray(value: unknown, count: number, test: (v: unknown) => boolean): value is number[] {
  if (!Array.isArray(value) || value.length !== count || Object.keys(value).length !== count || Object.getOwnPropertySymbols(value).length) return false;
  for (let i = 0; i < count; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || !('value' in descriptor) || !test(descriptor.value)) return false;
  }
  return true;
}
function roundEven(value: number): number {
  const floor = Math.floor(value), fraction = value - floor;
  return fraction < 0.5 ? floor : fraction > 0.5 ? floor + 1 : floor % 2 === 0 ? floor : floor + 1;
}
export function gammaCanonicalStrength(value: number, step: number): number {
  return Number((Math.round(value / step) * step).toPrecision(15));
}
export function gammaBandCurve(transform: VisionGammaBandTransform, strength: number): number[] {
  const { lower, upper } = transform;
  return transform.sourceCurve.map(v => lower < v && v < upper
    ? roundEven(v - strength * (v - lower) * (1 - (v - lower) / (upper - lower)) ** 2) : v);
}
function currentTable(tuning: Record<string, unknown>, transform: VisionGammaBandTransform): number[] {
  if (tuning.kind !== 'x5-hbn-isp-v2' || tuning.snapshotId !== transform.snapshotId || tuning.layoutHash !== transform.layoutHash) return bad();
  const modules = tuning.modules;
  if (!record(modules) || !record(modules.gamma)) return bad();
  const gamma = modules.gamma, flat = gamma['auto_attr.curve'], gains = gamma['auto_attr.gain'];
  if (gamma.mode !== 0 || gamma['auto_attr.auto_level'] !== transform.activeRows || !Array.isArray(flat) || flat.length !== 1280 || !flat.every(v => integer(v, 0, 1023))
    || !Array.isArray(gains) || !same(gains, transform.gainGrid)) return bad();
  const first = flat.slice(0, 64);
  for (let i = 1; i < transform.activeRows; i++) if (!same(first, flat.slice(i * 64, (i + 1) * 64))) return bad();
  return flat;
}
export function validateVisionGammaTransform(value: unknown, tuning: Record<string, unknown>, rule: GammaNumericRule): VisionGammaBandTransform {
  const keys = ['kind', 'lower', 'upper', 'activeRows', 'sourceCurve', 'gainGrid', 'snapshotId', 'layoutHash'];
  if (!record(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.getOwnPropertySymbols(value).length
    || Object.keys(value).length !== keys.length || Object.entries(Object.getOwnPropertyDescriptors(value)).some(([key, d]) => !keys.includes(key) || !('value' in d))) return bad();
  if (value.kind !== 'x5-common-auto-gamma-band-v1' || rule.path !== FIELD || rule.min !== 0 || !finite(rule.max) || rule.max <= 0 || rule.max >= 1 || rule.precision !== undefined
    || !finite(rule.step) || rule.step <= 0 || rule.step > rule.max || rule.max / rule.step > 1000 || Math.abs(rule.max / rule.step - Math.round(rule.max / rule.step)) > 1e-8
    || !integer(value.lower, 0, 1022) || !integer(value.upper, 1, 1023) || value.lower >= value.upper || !integer(value.activeRows, 1, 20)
    || typeof value.snapshotId !== 'string' || !/^[a-f0-9]{32}$/.test(value.snapshotId) || typeof value.layoutHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.layoutHash)) return bad();
  if (!numericArray(value.sourceCurve, 64, v => integer(v, 0, 1023)) || value.sourceCurve.at(-1) !== 1023
    || value.sourceCurve[0] > value.lower || value.sourceCurve.some((v, i, a) => i > 0 && v < a[i - 1])
    || !numericArray(value.gainGrid, 20, finite)) return bad();
  const gains = value.gainGrid.slice(0, value.activeRows);
  if (gains.some((v, i) => v <= 0 || i > 0 && v <= gains[i - 1])) return bad();
  const transform = { kind: value.kind, lower: value.lower, upper: value.upper, activeRows: value.activeRows,
    sourceCurve: [...value.sourceCurve], gainGrid: [...value.gainGrid], snapshotId: value.snapshotId, layoutHash: value.layoutHash } as VisionGammaBandTransform;
  if (same(transform.sourceCurve, gammaBandCurve(transform, rule.max))) return bad();
  currentTable(tuning, transform);
  gammaTransformValue(tuning, { ...rule, transform });
  return transform;
}
export function gammaTransformValue(tuning: Record<string, unknown>, rule: GammaNumericRule): number {
  const transform = rule.transform;
  if (!transform || !finite(rule.step) || rule.step <= 0) return bad();
  const current = currentTable(tuning, transform).slice(0, 64), count = Math.round(rule.max / rule.step);
  for (let i = 0; i <= count; i++) {
    const strength = gammaCanonicalStrength(i * rule.step, rule.step);
    if (same(current, gammaBandCurve(transform, strength))) return strength;
  }
  return bad(); // Current table must still belong to the bound source family.
}
export function gammaTransformTable(tuning: Record<string, unknown>, rule: GammaNumericRule, strength: number): number[] {
  const transform = rule.transform;
  if (!transform || !finite(rule.step) || !finite(strength) || strength < rule.min || strength > rule.max || Math.abs(strength / rule.step - Math.round(strength / rule.step)) > 1e-8) return bad();
  const original = currentTable(tuning, transform), result = [...original];
  const curve = gammaBandCurve(transform, gammaCanonicalStrength(strength, rule.step));
  for (let i = 0; i < transform.activeRows; i++) result.splice(i * 64, 64, ...curve);
  return result; // Inactive rows, gain grid, other fields/modules stay unchanged.
}
