import { describe, expect, it } from "vitest";
import { compute, ComputeError, factorize, primality, readComputeRequest } from "./compute";

describe("compute", () => {
  it("evaluates exactly where it can, and says so", () => {
    const r = compute({ op: "evaluate", expression: "\\frac{1}{3} + \\frac{1}{6}" });
    expect(r.output).toContain("= 1/2 ≈ 0.5");
    expect(r.exact).toBe(true);
    expect(compute({ op: "evaluate", expression: "0.1 + 0.2" }).output).toContain("= 3/10");
    expect(compute({ op: "evaluate", expression: "2^{100}" }).output).toContain("1267650600228229401496703205376");
    expect(compute({ op: "evaluate", expression: "\\binom{60}{30}" }).output).toContain("118264581564861424");
    expect(compute({ op: "evaluate", expression: "\\sum_{k=1}^{100} k^3" }).output).toContain("25502500");
  });

  it("keeps long integer literals exact", () => {
    const r = compute({ op: "evaluate", expression: "123456789012345678901234567890 mod 97" });
    expect(r.exact).toBe(true);
    expect(r.output).toContain(`= ${123456789012345678901234567890n % 97n}`);
  });

  it("falls back to double precision for transcendental functions, and says so", () => {
    const r = compute({ op: "evaluate", expression: "\\sin(1)^2 + \\cos(1)^2" });
    expect(r.exact).toBe(false);
    expect(r.output).toMatch(/double precision/);
  });

  it("substitutes values and fractions given in where", () => {
    expect(compute({ op: "evaluate", expression: "a x^2", where: { a: "2/3", x: 3 } }).output).toContain("= 6");
  });

  it("tabulates expressions over an integer range", () => {
    const r = compute({ op: "table", expressions: ["2^n - 1"], variable: "n", from: 1, to: 5 });
    expect(r.output).toContain("n = 5: 31");
    expect(r.exact).toBe(true);
  });

  it("finds the first counterexamples to a claim and reports them exactly", () => {
    const r = compute({ op: "check", claim: "n^2 + n + 41 = n^2 + n + 41", ranges: { n: [0, 10] } });
    expect(r.ok).toBe(true);
    expect(r.output).toMatch(/not a proof/);
    const euler = compute({ op: "check", claim: "2^n > n^2", ranges: { n: [1, 30] } });
    expect(euler.ok).toBe(false);
    expect(euler.output).toContain("n = 2: 4 vs 4");
    expect(euler.output).toContain("fails in 3 of them");
  });

  it("checks over several variables and reports where a claim is undefined", () => {
    const r = compute({ op: "check", claim: "\\frac{a}{b} \\cdot b = a", ranges: { a: [-3, 3], b: [-2, 2] } });
    expect(r.ok).toBe(true);
    expect(r.output).toMatch(/Undefined in 7 cases/);
  });

  it("refuses work that is too large instead of hanging", () => {
    expect(() => compute({ op: "check", claim: "n = n", ranges: { n: [1, 10_000_000] } })).toThrow(ComputeError);
    expect(() => compute({ op: "evaluate", expression: "2^{10000000}" })).toThrow(ComputeError);
  });

  it("decides primality exactly in the proven range and says when it can't", () => {
    expect(primality(2n ** 61n - 1n)).toBe("prime");
    expect(primality(561n)).toBe("composite");
    expect(primality(3215031751n)).toBe("composite");
    expect(primality(2n ** 89n - 1n)).toBe("probable prime");
    expect(compute({ op: "is_prime", n: "1000000007" }).output).toMatch(/prime\. Proven/);
  });

  it("factors integers exactly", () => {
    const { factors, unfactored } = factorize(600851475143n);
    expect([...factors.entries()]).toEqual([
      [71n, 1],
      [839n, 1],
      [1471n, 1],
      [6857n, 1],
    ]);
    expect(unfactored).toEqual([]);
    expect(compute({ op: "factor", n: "1000000016000000063" }).output).toContain("1000000007 × 1000000009");
    expect(compute({ op: "factor", n: "720" }).output).toContain("2^4 × 3^2 × 5");
  });

  it("reads tool arguments and rejects unknown operations", () => {
    expect(readComputeRequest({ op: "check", claim: "n > 0", ranges: { n: [1, 3] } })).toEqual({ op: "check", claim: "n > 0", ranges: { n: [1, 3] }, where: undefined });
    expect(() => readComputeRequest({ op: "integrate" })).toThrow(ComputeError);
  });
});
