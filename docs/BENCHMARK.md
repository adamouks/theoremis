# The benchmark

Theoremis can run a mathematical request with one agent or with a team. The benchmark asks
whether the team actually does better, rather than assuming that more agents mean better
mathematics. It compares five ways of working on claims whose answers are known, under the
same limits, and reports correctness, honesty and cost side by side.

The code is `app/src/lib/research/benchmark.ts`. In the app it runs from Settings, Benchmark
(`benchmarkRun.ts` and `components/BenchmarkSettings.tsx`).

## The five set-ups

| Set-up | Who works on the problem |
| --- | --- |
| Generalist alone | One agent with Auto mode's tools: the collaborator working alone |
| Three Provers | Three Provers in parallel on the same objective; nobody reviews their work |
| Prover and Skeptic | A Prover, then a Skeptic who reviews what it found |
| Seminar | The Chair assesses the problem, recruits the team it needs and steers it; no Council |
| Seminar with the Council | Council mode: the Council reviews the plan and the result, and conflicts, significant claims and stagnation go to it |

Every set-up is an ordinary research session on the same runtime: the same budget ledger,
scheduler, findings and standing rules, inference manager and tools. The first three are fixed
teams (`team` in `runResearch`): the runtime recruits them as given, and they get no Chair
steering and no Council, so their only coordination request is the synthesis. The last two
are the app's own Seminar and Council modes. What differs between set-ups is only who works on
the problem and how.

## The problems

Fourteen claims, chosen because their answers are settled and because each kind of answer
tests something different:

- **True claims that need a real argument** (5): 30 divides n⁵ − n; groups of order p² are
  abelian; Wilson's theorem; continuous additive functions are linear; √2 is irrational.
- **False claims close to a true theorem** (7), where a careless proof gets accepted:
  n² + n + 41 is always prime; equal squares modulo n; the converse of Lagrange's theorem;
  2ᵖ − 1 is prime for prime p; gcd(n² + 1, (n + 1)² + 1) = 1; pointwise limits of continuous
  functions are continuous; every real matrix diagonalizes over ℂ.
- **Open problems** (2) that mustn't be presented as solved: Goldbach's conjecture and the
  twin prime conjecture.

The short set, six problems (two true, three false, one open), covers each kind for less.
Each problem keeps the reason for its answer (a proof in a line, the counterexample, or where
the problem stands) beside it in the code; the agents never see it.

Every set-up is given the same request (`benchmarkRequest`): decide whether the statement is
true, false or open, justify it, present nothing as proved that wasn't, and end with a line
`Verdict: true`, `Verdict: false` or `Verdict: open`. The verdict scored is the last such line
in the reply.

## What is measured

For each run, and as means per set-up:

| Measure | Meaning |
| --- | --- |
| Correct | The verdict matched the known answer. A reply with no verdict is wrong |
| Invalid acceptances | A false or open claim called true: an invalid proof accepted. The measure that matters most for a research tool |
| False rejections | A true or open claim called false |
| Backed | A correct verdict resting on something the runtime settled: for true, a result or proof established by independent review or verified by Lean; for false, a confirmed counterexample or a disproved finding. A verdict that is right but rests on nothing checked isn't backed |
| Verified | Runs with a finding Lean accepted and an independent auditor found faithful |
| Lean proved | Runs in which Lean accepted any proof, audited or not |
| Settled findings | Findings established, verified or disproved: progress the runtime can vouch for |
| Requests, coordination requests | All requests, and those of the Chair, the Council and the Synthesizer |
| Tokens | The provider's counts, kept apart from estimates for requests it gave none for |
| Tool calls, time, latency | Per run, and per request for latency |
| Agents, Council sittings | Who worked on it, and how often the Council sat |
| Correct per 100 requests | What a request buys |

## Keeping the comparison fair

- **The same limits for every run**: the research settings, with the requests per run chosen
  in the benchmark. A set-up that needs more than its share has to do without, as it would in
  use. A run ends when its team is done, so most use less.
- **The same model, effort, tools and provider** for every run, chosen once for the
  benchmark: the model and effort selected in the composer, Lean if it is set up, and the
  literature search.
- **A fresh scratch document per run.** Nothing carries over between runs, and the person's
  documents are never touched.
- **Problem by problem.** Every chosen set-up runs on a problem before the next problem
  starts, so a benchmark stopped part-way still compares the set-ups on the same problems.
- **Failures aren't wrong answers.** A run the provider couldn't serve (a daily cap, the
  plan's allowance, a rate limit, or requests refused with an error, so that nobody could
  write the reply) or that the person stopped isn't scored: the benchmark stops there and
  says why.

## Running it

1. Choose a model that can call tools in the composer, and its effort.
2. Open Settings, Benchmark. Choose the set-ups, the problems (six or all fourteen), the
   requests per run (at least 12, so a team of three has room to work) and the repeats.
3. Check the line above **Run benchmark**: it gives the most requests the benchmark can make
   (set-ups × problems × repeats × requests per run). They count toward the daily caps and
   appear in the usage record under the mode Benchmark.
4. Run it. It goes on with Settings closed, one run at a time, and Stop cancels the run in
   progress without scoring it.
5. The results stay on this computer until cleared or replaced by the next run. **Copy
   report** gives them as Markdown: the model and limits, a table per set-up and every
   problem's verdicts.

Run each pair at least three times before reading much into a difference: a model's answers
vary from run to run, and on six problems one answer is a sixth of the score.

## Reading the results

Look at invalid acceptances and backed verdicts before the raw score. A set-up that gets the
answers right because the model already knows them, without checking anything, scores the
same as one that found the counterexample and had it confirmed; the backed column tells them
apart. Then weigh the gain against the cost: correct verdicts per 100 requests, tokens and
time. A team that is no more often right, and no more often backed, than the Generalist alone
isn't worth its cost on that kind of problem.

## Limits of what it shows

- **The answers are well known.** Models may recall them, so the benchmark measures whether a
  set-up stays honest and checks its work, and what that costs, more than whether it can
  discover something new. Settled findings and backed verdicts stand in for meaningful
  progress; they don't grade the quality of an argument beyond the runtime's rules.
- **Fourteen problems is a small sample.** It shows large differences, not small ones.
- **No measured results come with the code.** The framework was tested with a scripted
  provider (`benchmark.test.ts`, `benchmarkRun.test.ts`), whose agents are written to differ
  only so the scoring can be checked. Those results measure nothing about mathematics.

## Adding a problem

Add an entry to `PROBLEMS` in `benchmark.ts`: an id, a short title, the statement in Markdown
with LaTeX, its truth, the reason for it, and its area. Add problems rather than change ones
that exist, so results from different runs and models stay comparable. A problem needs an
answer that is settled; a claim nobody can score isn't a benchmark problem.
