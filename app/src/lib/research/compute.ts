// The computations agents run instead of doing arithmetic in their heads. Deterministic and
// honest about precision: exact rational arithmetic (BigInt) wherever the expression allows it,
// IEEE double precision where it doesn't, and the answer always says which. A check of a claim
// over finitely many cases is evidence about those cases, never a proof, and says so.
//
// Expressions use the graph language (lib/graph/expr.ts): plain input or LaTeX, single-letter
// variables with subscripts, implicit multiplication, sums, products, binomials, gcd, mod, …

import { compile, ExprError, parse, type Node, type Scope } from "../graph/expr";

export class ComputeError extends Error {}

/** The expression can't be evaluated exactly; double precision is used instead. */
class NotExact extends Error {}

/** A rational number in lowest terms, with a positive denominator. */
export interface Q {
  n: bigint;
  d: bigint;
}

/** Bits an exact intermediate value may have (about 30,000 decimal digits). */
const MAX_BITS = 100_000;
/** Terms a sum or product may have, as in the graph language. */
const MAX_TERMS = 100_000;
/** Cases a check or table may run. */
export const MAX_CASES = 20_000;
const MAX_ROWS = 200;

const abs = (x: bigint) => (x < 0n ? -x : x);

function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}

const bits = (x: bigint) => (x === 0n ? 0 : abs(x).toString(16).length * 4);

function q(n: bigint, d: bigint = 1n): Q {
  if (d === 0n) throw new ComputeError("Division by zero.");
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d);
  const out = g > 1n ? { n: n / g, d: d / g } : { n, d };
  if (bits(out.n) + bits(out.d) > MAX_BITS) throw new ComputeError("An exact intermediate value has more than about 30,000 digits.");
  return out;
}

const add = (a: Q, b: Q) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Q, b: Q) => q(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Q, b: Q) => q(a.n * b.n, a.d * b.d);
const div = (a: Q, b: Q) => q(a.n * b.d, a.d * b.n);
const cmp = (a: Q, b: Q) => {
  const x = a.n * b.d - b.n * a.d;
  return x < 0n ? -1 : x > 0n ? 1 : 0;
};
const isInt = (a: Q) => a.d === 1n;
const ZERO = q(0n);
const ONE = q(1n);

function floorQ(a: Q): bigint {
  const f = a.n / a.d;
  return a.n < 0n && f * a.d !== a.n ? f - 1n : f;
}

function int(a: Q, what: string): bigint {
  if (!isInt(a)) throw new NotExact(`${what} needs an integer`);
  return a.n;
}

function pow(base: Q, e: Q): Q {
  if (!isInt(e)) throw new NotExact("a non-integer power");
  const k = e.n;
  if (k === 0n) return ONE;
  if (base.n === 0n) {
    if (k < 0n) throw new ComputeError("Division by zero: 0 to a negative power.");
    return ZERO;
  }
  const size = (bits(base.n) + bits(base.d)) * Number(abs(k));
  if (abs(k) > 1_000_000n || size > MAX_BITS) throw new ComputeError("The exact power has more than about 30,000 digits.");
  const p = q(base.n ** abs(k), base.d ** abs(k));
  return k < 0n ? div(ONE, p) : p;
}

function factorial(n: bigint): bigint {
  if (n < 0n) throw new NotExact("factorial of a negative number");
  if (n > 5000n) throw new ComputeError("The exact factorial has more than about 16,000 digits.");
  let out = 1n;
  for (let k = 2n; k <= n; k++) out *= k;
  return out;
}

function choose(n: bigint, k: bigint): bigint {
  if (k < 0n || k > n) return 0n;
  if (n < 0n) throw new NotExact("binomials of negative numbers");
  if (k > n - k) k = n - k;
  if (k > 20_000n) throw new ComputeError("The exact binomial is too large.");
  let out = 1n;
  for (let i = 1n; i <= k; i++) out = (out * (n - k + i)) / i;
  return out;
}

/** The exact square root of a perfect square, or null. */
function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  // Newton's method from the float estimate.
  for (;;) {
    const y = (x + n / x) / 2n;
    if (abs(y - x) <= 1n) {
      x = y;
      break;
    }
    x = y;
  }
  while (x * x > n) x -= 1n;
  while ((x + 1n) * (x + 1n) <= n) x += 1n;
  return x;
}

function exactSqrt(a: Q): Q {
  if (a.n < 0n) throw new NotExact("the square root of a negative number");
  const rn = isqrt(a.n);
  const rd = isqrt(a.d);
  if (rn * rn !== a.n || rd * rd !== a.d) throw new NotExact("an irrational square root");
  return q(rn, rd);
}

/** A number as the person wrote it: 0.1 is one tenth, not the double nearest to it. */
function fromNumber(v: number): Q {
  if (!Number.isFinite(v)) throw new NotExact("infinity");
  if (v === Math.PI || v === 2 * Math.PI || v === Math.E) throw new NotExact("π or e");
  if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) return q(BigInt(v));
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(v));
  if (!m) throw new NotExact("a number it can't read exactly");
  const digits = BigInt(m[2] + (m[3] ?? ""));
  const scale = (m[3]?.length ?? 0) - Number(m[4] ?? 0);
  const value = scale >= 0 ? q(digits, 10n ** BigInt(scale)) : q(digits * 10n ** BigInt(-scale));
  return m[1] ? q(-value.n, value.d) : value;
}

export type Value = { kind: "number"; exact: Q } | { kind: "bool"; value: boolean } | { kind: "tuple"; items: Value[] };

/** Evaluates `node` exactly, or throws NotExact (or ComputeError for a real failure). */
function exact(node: Node, scope: Map<string, Q>): Value {
  const num = (n: Node): Q => {
    const v = exact(n, scope);
    if (v.kind !== "number") throw new ComputeError("A comparison or a tuple was used as a number.");
    return v.exact;
  };
  const number = (x: Q): Value => ({ kind: "number", exact: x });
  switch (node.type) {
    case "num":
      return number(fromNumber(node.value));
    case "var": {
      const v = scope.get(node.name);
      if (!v) throw new ComputeError(`${node.name} has no value. Give it one in "where", or a range in "ranges".`);
      return number(v);
    }
    case "neg":
      return number(sub(ZERO, num(node.arg)));
    case "fact":
      return number(q(factorial(int(num(node.arg), "factorial"))));
    case "bin": {
      const a = num(node.left);
      const b = num(node.right);
      switch (node.op) {
        case "+":
          return number(add(a, b));
        case "-":
          return number(sub(a, b));
        case "*":
          return number(mul(a, b));
        case "/":
          return number(div(a, b));
        case "^":
          return number(pow(a, b));
        case "mod": {
          const x = int(a, "mod");
          const m = int(b, "mod");
          if (m === 0n) throw new ComputeError("Division by zero: mod 0.");
          return number(q(((x % m) + m) % m));
        }
      }
      break;
    }
    case "call": {
      if (node.prime) throw new NotExact("a derivative");
      const args = node.args.map(num);
      const one = () => {
        if (args.length !== 1) throw new ComputeError(`${node.name} takes one argument.`);
        return args[0];
      };
      switch (node.name) {
        case "abs":
          return number(q(abs(one().n), one().d));
        case "floor":
          return number(q(floorQ(one())));
        case "ceil":
          return number(q(-floorQ(q(-one().n, one().d))));
        case "round":
          return number(q(floorQ(add(one(), q(1n, 2n)))));
        case "sign":
        case "sgn":
          return number(q(BigInt(cmp(one(), ZERO))));
        case "sqrt":
          return number(exactSqrt(one()));
        case "min":
        case "max": {
          if (!args.length) throw new ComputeError(`${node.name} needs arguments.`);
          return number(args.reduce((best, x) => ((node.name === "min" ? cmp(x, best) < 0 : cmp(x, best) > 0) ? x : best)));
        }
        case "gcd":
        case "lcm": {
          if (args.length < 2) throw new ComputeError(`${node.name} takes two or more integers.`);
          const ints = args.map((a) => int(a, node.name));
          const out = ints.reduce((acc, x) => (node.name === "gcd" ? gcd(acc, x) : acc === 0n || x === 0n ? 0n : abs(acc * x) / gcd(acc, x)));
          return number(q(out));
        }
        case "mod": {
          if (args.length !== 2) throw new ComputeError("mod takes two integers.");
          const [x, m] = args.map((a) => int(a, "mod"));
          if (m === 0n) throw new ComputeError("Division by zero: mod 0.");
          return number(q(((x % m) + m) % m));
        }
        case "nCr":
        case "binom":
        case "nPr": {
          if (args.length !== 2) throw new ComputeError(`${node.name} takes two integers.`);
          const [n, k] = args.map((a) => int(a, node.name));
          if (node.name === "nPr") return number(q(k < 0n || k > n ? 0n : factorial(n) / factorial(n - k)));
          return number(q(choose(n, k)));
        }
        default:
          throw new NotExact(node.name);
      }
    }
    case "tuple":
      return { kind: "tuple", items: node.items.map((item) => exact(item, scope)) };
    case "cmp": {
      const values = node.items.map(num);
      const holds = node.ops.every((op, i) => {
        const c = cmp(values[i], values[i + 1]);
        return op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : op === ">=" ? c >= 0 : op === "=" ? c === 0 : c !== 0;
      });
      return { kind: "bool", value: holds };
    }
    case "piece": {
      for (const k of node.cases) {
        const cond = exact(k.cond, scope);
        const truth = cond.kind === "bool" ? cond.value : cond.kind === "number" ? cond.exact.n !== 0n : true;
        if (truth) return k.value ? exact(k.value, scope) : number(ONE);
      }
      if (node.otherwise) return exact(node.otherwise, scope);
      throw new ComputeError("No case of the piecewise expression applies.");
    }
    case "agg": {
      const from = num(node.from);
      const to = num(node.to);
      const a = -floorQ(q(-from.n, from.d));
      const b = floorQ(to);
      if (b - a + 1n > BigInt(MAX_TERMS)) throw new ComputeError(`A sum or product may have at most ${MAX_TERMS.toLocaleString("en")} terms.`);
      let acc = node.kind === "sum" ? ZERO : ONE;
      const inner = new Map(scope);
      for (let k = a; k <= b; k++) {
        inner.set(node.index, q(k));
        const term = exact(node.body, inner);
        if (term.kind !== "number") throw new ComputeError("A sum's terms must be numbers.");
        acc = node.kind === "sum" ? add(acc, term.exact) : mul(acc, term.exact);
      }
      return number(acc);
    }
    case "int":
      throw new NotExact("an integral");
    case "deriv":
      throw new NotExact("a derivative");
  }
  throw new NotExact("an expression it can't read exactly");
}

// ---------------------------------------------------------------------------
// Reading input and writing answers.

/** Integer literals too long for a double, kept exact by standing in for them with variables. */
function protectLiterals(source: string): { text: string; literals: Map<string, Q> } {
  const literals = new Map<string, Q>();
  const letter = ["Z", "Y", "X", "W", "V"].find((l) => !source.includes(`${l}_`)) ?? "Z";
  let k = 0;
  const text = source.replace(/(?<![\d.])\d{16,}(?![\d.])/g, (digits) => {
    k += 1;
    literals.set(`${letter}_${k}`, q(BigInt(digits)));
    return ` ${letter}_{${k}} `;
  });
  return { text, literals };
}

/** A value as the person wrote it: an integer, a fraction or a decimal. */
export function readNumber(value: unknown): Q {
  if (typeof value === "number") return fromNumber(value);
  if (typeof value !== "string") throw new ComputeError(`${JSON.stringify(value)} isn't a number.`);
  const s = value.trim().replace(/[\s_,]/g, "");
  const frac = /^(-?\d+)\/(\d+)$/.exec(s);
  if (frac) return q(BigInt(frac[1]), BigInt(frac[2]));
  const dec = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (dec) {
    const value = q(BigInt(dec[2] + (dec[3] ?? "")), 10n ** BigInt(dec[3]?.length ?? 0));
    return dec[1] ? q(-value.n, value.d) : value;
  }
  throw new ComputeError(`${value} isn't an integer, fraction or decimal.`);
}

const MAX_DIGITS_SHOWN = 400;

function showInt(n: bigint): string {
  const s = n.toString();
  const digits = s.replace("-", "").length;
  if (s.length <= MAX_DIGITS_SHOWN) return s;
  return `${s.slice(0, 60)}…${s.slice(-60)} (${digits.toLocaleString("en")} digits)`;
}

function decimal(x: Q): string {
  // Fifteen significant digits, from the exact value, so huge values don't overflow a double.
  if (isInt(x)) return x.n.toString();
  const neg = x.n < 0n;
  const n = abs(x.n);
  const intPart = n / x.d;
  let rem = n % x.d;
  let frac = "";
  const significant = intPart > 0n ? Math.max(1, 15 - intPart.toString().length) : 15;
  let leading = intPart === 0n;
  let count = 0;
  for (let i = 0; i < 400 && count < significant && rem !== 0n; i++) {
    rem *= 10n;
    const digit = rem / x.d;
    rem %= x.d;
    frac += digit.toString();
    if (digit !== 0n) leading = false;
    if (!leading) count++;
  }
  return `${neg ? "-" : ""}${intPart}.${frac}${rem !== 0n ? "…" : ""}`;
}

export function showQ(x: Q): string {
  if (isInt(x)) return showInt(x.n);
  const fraction = `${showInt(x.n)}/${showInt(x.d)}`;
  return `${fraction} ≈ ${decimal(x)}`;
}

function showValue(v: Value): string {
  if (v.kind === "bool") return v.value ? "true" : "false";
  if (v.kind === "tuple") return `(${v.items.map(showValue).join(", ")})`;
  return showQ(v.exact);
}

function showFloat(x: number): string {
  if (Number.isNaN(x)) return "undefined (NaN)";
  if (!Number.isFinite(x)) return x > 0 ? "∞" : "-∞";
  if (Number.isInteger(x) && Math.abs(x) < 1e21) return x.toString();
  return Number(x.toPrecision(15)).toString();
}

interface Prepared {
  node: Node;
  literals: Map<string, Q>;
}

function prepare(expression: string): Prepared {
  const source = expression.trim();
  if (!source) throw new ComputeError("The expression is empty.");
  if (source.length > 2000) throw new ComputeError("The expression is longer than 2,000 characters.");
  const { text, literals } = protectLiterals(source);
  try {
    return { node: parse(text), literals };
  } catch (err) {
    throw new ComputeError(`Couldn't read "${source}": ${err instanceof ExprError ? err.message : String(err)}.`);
  }
}

/** One evaluation: exact if it can be, else double precision. */
interface Evaluation {
  exact: boolean;
  value?: Value;
  float?: number;
  /** Why it wasn't exact, when it wasn't. */
  why?: string;
}

function evaluate(p: Prepared, scope: Map<string, Q>): Evaluation {
  const all = new Map([...p.literals, ...scope]);
  try {
    return { exact: true, value: exact(p.node, all) };
  } catch (err) {
    if (!(err instanceof NotExact)) throw err;
    const floats: Scope = {};
    for (const [name, v] of all) floats[name] = Number(v.n) / Number(v.d);
    try {
      return { exact: false, float: compile(p.node)(floats), why: err.message };
    } catch (e) {
      throw new ComputeError(e instanceof Error ? e.message : String(e));
    }
  }
}

function showEvaluation(e: Evaluation): string {
  return e.exact && e.value ? showValue(e.value) : showFloat(e.float ?? NaN);
}

const truth = (e: Evaluation): boolean | null => {
  if (e.exact && e.value) return e.value.kind === "bool" ? e.value.value : null;
  if (e.float === undefined || Number.isNaN(e.float)) return null;
  return e.float !== 0;
};

// ---------------------------------------------------------------------------
// The operations.

export type ComputeRequest =
  | { op: "evaluate"; expression: string; where?: Record<string, unknown> }
  | { op: "table"; expressions: string[]; variable: string; from: number; to: number; where?: Record<string, unknown> }
  | { op: "check"; claim: string; ranges: Record<string, [number, number]>; where?: Record<string, unknown> }
  | { op: "factor"; n: string }
  | { op: "is_prime"; n: string };

export interface ComputeResult {
  /** What the agent is told. */
  output: string;
  /** For the person: a line. */
  summary: string;
  /** Every number in it was computed exactly. */
  exact: boolean;
  /** For a check: the claim held in every case; for the rest: the computation succeeded. */
  ok: boolean;
}

function scopeOf(where: Record<string, unknown> | undefined): Map<string, Q> {
  const scope = new Map<string, Q>();
  for (const [name, value] of Object.entries(where ?? {})) scope.set(variableName(name), readNumber(value));
  return scope;
}

/** "a_1", "a_{1}" and "n" as the expression language names them. */
function variableName(name: string): string {
  const v = name.trim().replace(/^\\/, "").replace(/_\{(\w+)\}$/, "_$1");
  if (!/^[A-Za-z]+(?:_\w+)?$/.test(v)) throw new ComputeError(`${name} isn't a variable name. Use one letter, optionally with a subscript, e.g. n or a_1.`);
  return v;
}

const PRECISION_NOTE = "Computed in double precision (about 15 significant digits), not exactly";

export function compute(request: ComputeRequest): ComputeResult {
  switch (request.op) {
    case "evaluate": {
      const p = prepare(request.expression);
      const e = evaluate(p, scopeOf(request.where));
      const shown = showEvaluation(e);
      const how = e.exact ? "Exact." : `${PRECISION_NOTE}, because of ${e.why}.`;
      return { output: `${request.expression.trim()} = ${shown}\n${how}`, summary: `${request.expression.trim()} = ${shown.length > 80 ? `${shown.slice(0, 80)}…` : shown}`, exact: e.exact, ok: true };
    }
    case "table": {
      const variable = variableName(request.variable);
      const from = Math.ceil(request.from);
      const to = Math.floor(request.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new ComputeError("The range is empty: give from ≤ to.");
      if (to - from + 1 > MAX_ROWS) throw new ComputeError(`A table may have at most ${MAX_ROWS} rows.`);
      const columns = request.expressions.map(prepare);
      if (!columns.length) throw new ComputeError("Give at least one expression.");
      const base = scopeOf(request.where);
      let allExact = true;
      const rows: string[] = [];
      for (let k = from; k <= to; k++) {
        const scope = new Map(base).set(variable, q(BigInt(k)));
        const cells = columns.map((c) => {
          try {
            const e = evaluate(c, scope);
            allExact &&= e.exact;
            return showEvaluation(e);
          } catch (err) {
            return `error: ${err instanceof Error ? err.message : String(err)}`;
          }
        });
        rows.push(`${variable} = ${k}: ${cells.join(" | ")}`);
      }
      const head = `${request.expressions.map((e) => e.trim()).join(" | ")}, for ${variable} = ${from}…${to}`;
      return { output: `${head}\n${rows.join("\n")}\n${allExact ? "Exact." : `${PRECISION_NOTE} where a value isn't an integer or fraction.`}`, summary: `Tabulated ${head}`, exact: allExact, ok: true };
    }
    case "check":
      return check(request);
    case "factor":
      return factorRequest(request.n);
    case "is_prime":
      return primeRequest(request.n);
  }
}

function check(request: Extract<ComputeRequest, { op: "check" }>): ComputeResult {
  const p = prepare(request.claim);
  if (p.node.type !== "cmp") throw new ComputeError("A claim to check must be an equation or inequality, e.g. n^2 + n + 41 > 0, or 2^n > n^2.");
  const ranges = Object.entries(request.ranges ?? {}).map(([name, range]) => {
    if (!Array.isArray(range) || range.length !== 2) throw new ComputeError(`The range for ${name} must be [from, to].`);
    const from = Math.ceil(Number(range[0]));
    const to = Math.floor(Number(range[1]));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new ComputeError(`The range for ${name} is empty.`);
    return { name: variableName(name), from, to };
  });
  if (!ranges.length) throw new ComputeError("Give the variables' ranges, e.g. {\"n\": [1, 1000]}.");
  const total = ranges.reduce((n, r) => n * (r.to - r.from + 1), 1);
  if (total > MAX_CASES) throw new ComputeError(`That is ${total.toLocaleString("en")} cases; a check may run at most ${MAX_CASES.toLocaleString("en")}. Narrow the ranges.`);
  const base = scopeOf(request.where);
  const sides = p.node.items.map((item) => ({ node: item, literals: p.literals }));
  let held = 0;
  let undefinedAt = 0;
  let allExact = true;
  const failures: string[] = [];
  const undefinedCases: string[] = [];
  const counter = ranges.map((r) => r.from);
  for (let i = 0; i < total; i++) {
    const scope = new Map(base);
    ranges.forEach((r, j) => scope.set(r.name, q(BigInt(counter[j]))));
    const at = ranges.map((r, j) => `${r.name} = ${counter[j]}`).join(", ");
    let result: boolean | null;
    try {
      const e = evaluate(p, scope);
      allExact &&= e.exact;
      result = truth(e);
    } catch (err) {
      if (!(err instanceof ComputeError)) throw err;
      result = null;
      if (undefinedCases.length < 3) undefinedCases.push(`${at} (${err.message})`);
    }
    if (result === true) held++;
    else if (result === null) {
      undefinedAt++;
      if (undefinedCases.length < 3 && !undefinedCases.some((c) => c.startsWith(at))) undefinedCases.push(at);
    } else if (failures.length < 5) {
      const values = sides.map((s) => {
        try {
          return showEvaluation(evaluate(s, scope));
        } catch {
          return "undefined";
        }
      });
      failures.push(`${at}: ${values.join(" vs ")}`);
    }
    // Next case, like an odometer.
    for (let j = ranges.length - 1; j >= 0; j--) {
      if (counter[j] < ranges[j].to) {
        counter[j]++;
        break;
      }
      counter[j] = ranges[j].from;
    }
  }
  const failed = total - held - undefinedAt;
  const span = ranges.map((r) => `${r.name} = ${r.from}…${r.to}`).join(", ");
  const how = allExact ? "Every case was computed exactly." : `${PRECISION_NOTE}; equality was taken within a relative 10⁻⁹, so a near miss can pass. Recheck with integers or fractions to be exact.`;
  const lines = [`Checked ${request.claim.trim()} for ${span}: ${total.toLocaleString("en")} cases.`];
  if (failed) lines.push(`It fails in ${failed.toLocaleString("en")} of them. First failures (left vs right):`, ...failures.map((f) => `  ${f}`));
  else lines.push(`It holds in every case where it is defined (${held.toLocaleString("en")}).`);
  if (undefinedAt) lines.push(`Undefined in ${undefinedAt.toLocaleString("en")} cases, e.g. ${undefinedCases.join("; ")}.`);
  lines.push(how);
  if (!failed) lines.push("This is evidence about these cases only, not a proof of the claim in general.");
  const summary = failed ? `Found ${failed === 1 ? "a counterexample" : `${failed} counterexamples`} to ${request.claim.trim()} (${failures[0]?.split(":")[0]})` : `${request.claim.trim()} holds for ${span}`;
  return { output: lines.join("\n"), summary, exact: allExact, ok: !failed };
}

// ---------------------------------------------------------------------------
// Primality and factorization, exactly, with BigInt.

const SMALL_PRIMES: bigint[] = (() => {
  const limit = 50_000;
  const sieve = new Uint8Array(limit + 1);
  const out: bigint[] = [];
  for (let i = 2; i <= limit; i++) {
    if (sieve[i]) continue;
    out.push(BigInt(i));
    for (let j = i * i; j <= limit; j += i) sieve[j] = 1;
  }
  return out;
})();

function modpow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  base %= m;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % m;
    base = (base * base) % m;
    exp >>= 1n;
  }
  return result;
}

/** Miller–Rabin bases that make the test deterministic below 3.3 × 10^24 (Sorenson and Webster). */
const MR_BASES = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n];
const MR_PROVEN_BELOW = 3_317_044_064_679_887_385_961_981n;

/** "prime", "composite", or "probable prime" (beyond the proven range of the bases). */
export function primality(n: bigint): "prime" | "composite" | "probable prime" {
  if (n < 2n) return "composite";
  for (const p of SMALL_PRIMES.slice(0, 100)) {
    if (n === p) return "prime";
    if (n % p === 0n) return "composite";
  }
  let d = n - 1n;
  let s = 0;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }
  const bases = n < MR_PROVEN_BELOW ? MR_BASES : [...MR_BASES, 43n, 47n, 53n, 59n, 61n, 67n, 71n];
  for (const a of bases) {
    let x = modpow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let witness = true;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) {
        witness = false;
        break;
      }
    }
    if (witness) return "composite";
  }
  return n < MR_PROVEN_BELOW ? "prime" : "probable prime";
}

/** Pollard–Brent rho: a nontrivial factor of composite `n`, or null within `budget` steps in all. */
function rho(n: bigint, budget: number): { factor: bigint | null; steps: number } {
  if (n % 2n === 0n) return { factor: 2n, steps: 0 };
  let steps = 0;
  for (let c = 1n; c < 20n && steps < budget; c++) {
    let y = 2n;
    let x = 2n;
    let g = 1n;
    const f = (v: bigint) => (v * v + c) % n;
    for (let r = 1; g === 1n && steps < budget; r *= 2) {
      x = y;
      for (let i = 0; i < r; i++) y = f(y);
      steps += r;
      let k = 0;
      while (k < r && g === 1n && steps < budget) {
        let product = 1n;
        const ys = y;
        const m = Math.min(128, r - k);
        for (let i = 0; i < m; i++) {
          y = f(y);
          product = (product * abs(x - y)) % n;
        }
        g = gcd(product, n);
        if (g === n) {
          // Too far: step back one at a time.
          let z = ys;
          do {
            z = f(z);
            g = gcd(abs(x - z), n);
          } while (g === 1n);
        }
        k += m;
        steps += m;
      }
    }
    if (g !== 1n && g !== n) return { factor: g, steps };
  }
  return { factor: null, steps };
}

function readInteger(raw: string): bigint {
  const s = String(raw).trim().replace(/[\s_,]/g, "");
  if (!/^-?\d+$/.test(s)) throw new ComputeError(`${raw} isn't an integer. Write its digits, e.g. "1000000007".`);
  if (s.length > 200) throw new ComputeError("Give an integer of at most 200 digits.");
  return BigInt(s);
}

export function factorize(n: bigint, budget = 150_000): { factors: Map<bigint, number>; unfactored: bigint[] } {
  const factors = new Map<bigint, number>();
  const unfactored: bigint[] = [];
  const count = (p: bigint) => factors.set(p, (factors.get(p) ?? 0) + 1);
  let m = abs(n);
  for (const p of SMALL_PRIMES) {
    if (p * p > m) break;
    while (m % p === 0n) {
      count(p);
      m /= p;
    }
  }
  const stack = m > 1n ? [m] : [];
  let spent = 0;
  while (stack.length) {
    const x = stack.pop()!;
    if (primality(x) !== "composite") {
      count(x);
      continue;
    }
    const { factor, steps } = spent < budget ? rho(x, budget - spent) : { factor: null, steps: 0 };
    spent += steps;
    if (!factor) unfactored.push(x);
    else stack.push(factor, x / factor);
  }
  return { factors: new Map([...factors.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))), unfactored };
}

function factorRequest(raw: string): ComputeResult {
  const n = readInteger(raw);
  if (n === 0n) return { output: "0 has no factorization.", summary: "0 has no factorization", exact: true, ok: true };
  if (abs(n) === 1n) return { output: `${n} is a unit.`, summary: `${n} is a unit`, exact: true, ok: true };
  const { factors, unfactored } = factorize(n);
  const parts = [...factors.entries()].map(([p, e]) => (e > 1 ? `${p}^${e}` : `${p}`));
  const probable = [...factors.keys()].filter((p) => primality(p) === "probable prime");
  const lines = [`${n} = ${n < 0n ? "-1 × " : ""}${[...parts, ...unfactored.map((u) => `[${u}]`)].join(" × ")}`];
  if (unfactored.length) lines.push(`Bracketed factors are composite but weren't split within the time allowed; the factorization is incomplete.`);
  if (probable.length) lines.push(`${probable.join(", ")} passed Miller–Rabin but are beyond the proven range of its bases (3.3 × 10^24): probable primes, not proven.`);
  if (!unfactored.length && !probable.length) lines.push("Exact; each factor is proven prime.");
  return { output: lines.join("\n"), summary: lines[0].length > 100 ? `${lines[0].slice(0, 100)}…` : lines[0], exact: true, ok: !unfactored.length };
}

function primeRequest(raw: string): ComputeResult {
  const n = readInteger(raw);
  const verdict = primality(n);
  const note =
    verdict === "probable prime"
      ? "It passed Miller–Rabin for 20 bases, but it is beyond the range where those bases prove primality: this is strong evidence, not a proof."
      : verdict === "prime"
        ? "Proven: Miller–Rabin with these bases is deterministic below 3.3 × 10^24."
        : "Proven: a witness to compositeness was found.";
  return { output: `${n} is ${verdict}. ${note}`, summary: `${n} is ${verdict}`, exact: true, ok: true };
}

/** Reads a compute tool call's arguments into a request, or says what is wrong with them. */
export function readComputeRequest(args: Record<string, unknown>): ComputeRequest {
  const op = args.op;
  const where = args.where && typeof args.where === "object" && !Array.isArray(args.where) ? (args.where as Record<string, unknown>) : undefined;
  const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  switch (op) {
    case "evaluate":
      return { op, expression: str(args.expression), where };
    case "table": {
      const expressions = Array.isArray(args.expressions) ? args.expressions.map(str).filter(Boolean) : [str(args.expression)].filter(Boolean);
      return { op, expressions, variable: str(args.variable) || "n", from: Number(args.from), to: Number(args.to), where };
    }
    case "check": {
      const ranges = args.ranges && typeof args.ranges === "object" && !Array.isArray(args.ranges) ? (args.ranges as Record<string, [number, number]>) : {};
      return { op, claim: str(args.claim ?? args.expression), ranges, where };
    }
    case "factor":
    case "is_prime":
      return { op, n: str(args.n) };
    default:
      throw new ComputeError(`op must be evaluate, table, check, factor or is_prime.`);
  }
}
