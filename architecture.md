# Theoremis architecture

How Theoremis works, and why it's built the way it is. Read this before changing anything
structural. For setup, commands and data paths see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md);
for releases and signing see [docs/RELEASING.md](docs/RELEASING.md).

## The shape of it

Theoremis is a desktop app with two halves joined by Tauri's IPC, plus a separate static site.

```
┌──────────────────────────── the webview (app/src) ─────────────────────────────┐
│  React + TypeScript                                                            │
│                                                                                │
│  App.tsx ── Sidebar · DocumentView (blocks) · Collaborator · dialogs           │
│     │                                                                          │
│     ├─ useWorkspace     documents in memory, autosave                          │
│     ├─ useCollaborator  threads, replies, revisions, Auto, research sessions   │
│     ├─ useImport        files → documents, part by part                        │
│     ├─ useLean          Lean status, setup, checks                             │
│     ├─ components/ai/   the collaborator's reasoning, runs and sources         │
│     ├─ lib/inference.ts every model request: queues, budgets, retries, usage   │
│     ├─ lib/research/    roles, runtime, findings, the Council, the benchmark   │
│     └─ lib/             pure logic: numbering, prompts, transcripts, graphs…   │
│                                                                                │
└───────────────┬────────────────────────────────────────────┬───────────────────┘
                │ invoke() commands, Channel<StreamEvent>     │ theoremis://<doc>/<file>
┌───────────────┴──── the Rust process (app/src-tauri) ──────┴───────────────────┐
│  lib.rs           commands, AppState, the media URI scheme                     │
│  chatgpt/         Sign in with ChatGPT (OAuth+PKCE), encrypted vault, Responses │
│  providers/       Ollama, and the chat message shape both providers share      │
│  lean/            elan + Mathlib setup, screening and running checks           │
│  storage.rs       documents, media, versions; never saves over others' edits   │
│  references.rs    papers by arXiv id or DOI, and searches of arXiv and Crossref│
│  settings.rs      settings.json, research limits checked                       │
│  usage.rs         usage.json: what inference used, by day and by whom          │
└────────────────────────────────────────────────────────────────────────────────┘
        │ HTTPS                       │ HTTP (localhost)          │ processes
   ChatGPT, arXiv, Crossref      Ollama server              elan / lake / lean

site/   theoremis.com: a static Vite page with download buttons, deployed by Vercel
```

The split follows one rule: **the webview does documents and people; Rust does the outside
world.** The interface owns everything about writing (rendering, numbering, editing, the
collaborator's conversation). Rust owns anything that touches the network, the disk, secrets
or other programs.

## Decisions that shape everything

These are the choices the rest of the code leans on. Changing one is an architectural change.

**A desktop app, not a web service.** Mathematicians' drafts are unpublished work. Keeping
documents as files on their own machine, with their own model account (or a local model),
means Theoremis has no server to run, no database to secure and nothing to leak. Tauri was
chosen over Electron for a small installer and a Rust backend with a real type system for the
security-sensitive parts.

**Every network call happens in Rust.** The webview never makes a request to a model, so
tokens never enter JavaScript, and there is no CORS to work around (Ollama rejects browser
origins by default). The content security policy in `tauri.conf.json` enforces this:
`connect-src` allows only the app itself, IPC and the local media scheme.

**AI output is never a proof.** Replies are labelled _not verified_. A statement becomes
_verified_ only when Lean accepts a formalization with no `sorry` and no unexpected axioms.
Everything else (the collaborator agreeing, a transcription saying "proved") is at most a
status a person chose.

**The person chooses how much the collaborator may do, and can always take it back.** In
**Manual** mode the collaborator proposes and never edits: a rewrite appears as an
original/proposed comparison, new material as a dashed suggestion block, and both can be
undone after accepting. In **Auto** mode, which the person switches on, it works on the
document itself with tools. Every change it makes is recorded on its reply and marked in the
gutter, and one click undoes them all. **Seminar** and **Council** modes run a team of agents
under the same rules, with one Undo for all of them. Even in Auto it can't mark
anything proved or adopted,
which are judgments only the mathematician can make, and it can mark a statement verified
only by getting Lean to accept a proof. Imports also write on their own, but only into a new
document or onto the end of one the person chose.

**Documents are opaque to Rust.** The backend stores the JSON the frontend sends and reads
only a few header fields to list documents (`storage.rs`). The document format can grow,
as it did for imports and graphs, without touching Rust or writing migrations.

**Text formats over structured ones where models are involved.** Models write Markdown with
LaTeX, and transcripts use a line format (`@@ block …`), not JSON. LaTeX is full of
backslashes that JSON would need escaped, and a line format can be read while it's still
streaming.

## The document model

`lib/types.ts` defines it. A **project** groups **documents**. A document has a title, a lede
(the summary paragraph), a list of **blocks**, and collaborator **threads**.

A block is one paragraph-sized piece of Markdown with LaTeX, plus:

- `status`: `open`, `tested`, `draft`, `adopted`, `proved` or `verified`, with an optional
  short `note` shown under it in the gutter;
- `suggestion`: set while the block is a collaborator suggestion awaiting a decision;
- `page`: for imported blocks, the page of the original it came from.

The document's own `status` (shown in the sidebar) is derived on save: the furthest any
accepted statement has got (`docStatus` in `lib/doc.ts`). `revision` counts content edits;
"meta" changes such as opening a thread don't bump it.

Blocks were chosen over one long Markdown string because statuses, selections, revisions and
page links all attach to a paragraph. Equation numbers still run across the whole document.

### Rendering a block

`components/Markdown.tsx` is the single renderer for documents, replies and previews:

1. `normalizeMath` (`lib/text.ts`) rewrites the delimiters models commonly emit
   (`\[…\]`, `\(…\)`, one-line `$$…$$`) into forms remark-math understands.
2. `numberBlocks` (`lib/doc.ts`) numbers display equations across the document the way a paper
   would: `\tag{n}` on each equation, one number per row of `align`/`gather`, skipping
   `\notag`, starred environments and equations that already have a tag. It also gives each
   block a label such as "Theorem 2 · (3)" for selections and pins.
3. react-markdown with remark-gfm, remark-math, rehype-katex and rehype-highlight renders it.
4. Two kinds of content are swapped for components: `![…](asset:<file>)` becomes a figure
   loaded from the document's media, and ` ```graph ` / ` ```graph3d ` fences become graph
   blocks (below).

Numbering happens on the text, not the DOM, so the same numbers appear in what the model is
sent (`documentAsText`) and in what the person sees. When the collaborator says "(2)", both
mean the same equation.

### Saving

`useWorkspace` keeps the open document in memory and writes it 600 ms after the last change,
and on window hide. Rust writes each file atomically (to `.tmp`, then rename), so a crash
mid-save never leaves half a document. On Windows, where a file another program has open can't
be replaced for a moment, the rename is retried briefly. Documents load one at a time; the
sidebar lists them from the header fields `storage.rs` reads.

**Versions.** Saving also keeps a version of the document, at most every ten minutes of work,
in `history/<document id>/` (an `index.json` and one file per version), up to sixty; past that
the oldest go, unlabelled ones first. An empty new document keeps none. Before an Auto reply,
a seminar or a restore, the document is kept too, labelled (`snapshot_document`). Version
history lists them, shows one as it was, and restores its title, summary, blocks, macros and
references; threads stay as they are.

**Never over someone else's edits.** The workspace can live in a folder a sync service shares
(see [Working with co-authors](#working-with-co-authors)), so another computer may change a file
while it's open here. `storage.rs` remembers a fingerprint of each document's file as it last
read or wrote it, and `save_document` returns nothing, without writing, when the file on disk
differs. The open document's save then keeps both: theirs becomes the document, and the edits
made here are saved beside it as "(your version)", with its media copied (`keepBoth` in
`useWorkspace`). The check that a file changed (`changed_documents`) runs in the same queue as
saves, so a save of this app's own is never mistaken for someone else's.

## The collaborator

`useCollaborator` drives a conversation; `lib/prompts.ts` decides what the model sees.

The collaborator works in one of four ways, switched in the composer and saved in settings
(`autoMode`, with `seminar` and `council` beside it): **Manual** (the default), where replies
propose; **Auto**, where it acts; **Seminar**, where a team the Chair recruits works on the
request at once; and **Council**, a Seminar the Research Council oversees (all below).

**What a request contains.** The system message holds the collaborator's rules (rigor, the
"Proposed revision" / "Proposed addition" conventions, the graph syntax), the person's own
instructions from Settings, and the whole document as text, with equation numbers and
statuses, capped at 12,000 characters. Each user turn carries the mode's instruction
(Explore, Find gaps, Challenge, Formalize, Is it known?), the selected passage and any attached
files. The document's macros and references follow the document (`notationForPrompt`).

**Streaming.** `api.streamChat` invokes the `chat_stream` command with a Tauri `Channel`.
Rust streams deltas (and, for models that expose it, reasoning) into the channel; the hook
batches them into one document update per animation frame. Stop calls `chat_cancel`, which
cancels a token that `tokio::select!` races against the request. Dropping the HTTP future
closes the connection, which also stops generation on the server.

**Proposals.** When a reply ends with `### Proposed revision`, `splitProposals` lifts it out
and the thread shows an original/proposed comparison bound to the selected block. When it
ends with `### Proposed addition`, it can be inserted as a suggestion block after the
selection. Accepting keeps the previous text on the message so it can be undone.

**Attachments.** Files attached to a question are read in the browser (`lib/attachments.ts`)
with the same readers imports use. Images and the first six pages of a PDF are saved as
JPEGs in the document's media; text (a PDF's text layer, LaTeX, Word converted to Markdown)
goes into the message. When the reply runs, the images are loaded and sent only if the model
can see them (`readsImages` in `lib/types.ts`), up to the twelve most recent in the thread.
The message text always says what was attached, so a model that can't see images still knows.

### Auto mode

In Auto mode a reply is a loop (`agentLoop` in `lib/agentLoop.ts`, run by `runAgent` in
`useCollaborator`; the tools are in `lib/agent.ts`):

```
request (document with block handles, thread, tools)
   │
   ▼
model streams text and tool calls ──► no calls: done, the text is the summary
   │ calls
   ▼
run each tool on the latest document ──► results go back as `tool` messages ──► next round
```

The tools:

| Tool | Does |
| --- | --- |
| `read_document`, `list_documents` | Read this document (with handles) or another in the project |
| `edit_block`, `insert_block`, `delete_block` | Change blocks |
| `set_status` | Set open, tested or draft (never adopted, proved or verified) |
| `set_title` | Change the title and summary |
| `check_lean` | Run Lean on a file; with `block`, mark that block verified if Lean accepts it |
| `check_graph` | Parse graph code and report what each line draws and any errors |
| `search_literature` | Search arXiv and Crossref, for whether a result is known |
| `add_reference` | Add a paper to the document's references by arXiv id or DOI, and get its key to `\cite` |

How it's built, and why:

- **The loop runs in the webview, not in Rust.** The tools act on documents, and documents
  belong to the interface (Rust keeps them opaque). So Rust stays a streaming client that
  now also passes tool definitions, tool calls and results through `chat_stream`.
- **Blocks get short handles** (`B1`, `B2`, …) fixed for the run (`Handles`), because models
  copy `B3` reliably and UUIDs less so. The document in the prompt is shown with them, as is
  every `read_document`.
- **Every tool is a function from the latest document to the next.** It runs through
  `transactDocument` (in `useWorkspace`), a single read-modify-write that works whether or
  not the document is open. The person can keep typing, or switch documents, mid-run without
  losing anything. Each change records the block before and after (`AgentChange`).
- **Undo replays the changes backwards** (`undoRun`): insertions are removed, deletions put
  back where they were, and edits and statuses restored. Blocks the person added meanwhile
  are left alone. Retry is hidden while a reply's changes are still in the document, so a
  fresh attempt can't silently stack on top of them.
- **Verified stays earned.** `set_status` refuses verified, proved and adopted. `check_lean`
  marks a block verified only when Lean accepts every proof with no `sorry`, the file
  declares a named theorem, and no theorem rests on axioms beyond Mathlib's standard three.
  The note says "checked in Lean (Auto)" so it reads differently from a person's own check.
  The remaining risk is a formalization that states something other than the block. The
  prompt forbids weakening a statement, and the reply shows the Lean file for review.
- **Edits undo earlier checks.** Rewriting a proved or verified block moves it back to
  draft, since the check was of the old text.
- **Provenance is visible.** Blocks the agent writes carry `byAgent` and an AUTO tag in the
  gutter until the person edits them. The reply shows each step (with Lean's errors under
  Details) and ends with how many changes it made and an **Undo all** button.
- **Bounded.** A reply may take 24 rounds of tool calls; Stop cancels the request in flight
  and ends the loop after the current tool. Tool failures (bad arguments, a missing block,
  Lean errors) go back to the model as results rather than ending the run.
- **Later turns know what happened.** The history sends each past Auto reply's text plus a
  one-line list of what it did (`describeRun`), not the raw tool traffic.

Auto needs a model that calls tools (`callsTools` in `lib/types.ts`): every ChatGPT model, and
Ollama models whose `/api/show` capabilities include `tools`. With any other model, Auto
works like Manual and the composer says so.

### Research sessions: Seminar and Council

A Seminar or Council reply is a research session (`runResearch` in
`lib/research/orchestrator.ts`, started by `runSession` in `useCollaborator`). The Chair
assesses the request and recruits the smallest team that is sufficient; there is no fixed
number of members. The team works through a runtime that owns everything deterministic, and a
Synthesizer writes the reply.

```
the Chair assesses the request (plan_research) ──► recruits a team: for each agent a role, a
   │                    specialization, one objective, its blocks, and whose results it needs
   ▼
the scheduler runs the team: so many at once, each after the results it waits for
   │      agents share findings (record_finding, assess_finding); the runtime decides standing
   ▼
the Chair reassesses as results come in (steer_research): recruit, redirect, retire, suspend,
   │      resume, say what a finding must have, take it to the Council, conclude
   │      the Council sits on the plan (Council mode), on conflicts, significant claims or
   │      stagnation (if escalation is on), and on the result
   ▼
the Synthesizer writes the reply from the findings and their standing
```

The rule that shapes it: **anything deterministic belongs to the runtime, never to a model.**
Scheduling, dependencies, budgets, routing, a finding's standing and verification bookkeeping
are code with tests. Agents do the mathematics and the judging; the runtime keeps the books.

#### Roles and faces

`lib/research/roles.ts` holds 42 roles in eight families: orchestration (Generalist, Chair,
Strategist, Synthesizer), discovery (Prover, Conjecturer, Lemma Builder and four more),
critical reasoning (Skeptic, Counterexample Hunter, Proof Auditor and three more), formal
mathematics (Formalizer, Statement Auditor and three more), computation (six), academic
research (five), communication (four), and the Council (Research Director, Methodologist,
Chief Skeptic, Chief Verifier, Adjudicator). Each role has a description, instructions, the
tools it may use, what it needs from this computer (Lean, the literature search: required or
preferred), a reasoning tier with its rounds, and who brings it in (`recruitedBy`): the app
runs the Generalist and the Chair, the Chair recruits 35 roles, and the runtime convenes the
Council's five.

- **A role is a function, not a person.** The Chair pairs it with a specialization ("a Prover
  in analytic number theory") when it recruits an instance. Two instances of one role are told
  apart by name ("Prover 2"), and only for genuinely different approaches or replication.
- **Critics and the Council don't write.** Their tools read, record findings and assess; only
  roles whose work is the document may change it (`registry.test.ts` holds this).
- **Every role has a permanent face** (`lib/research/identity.ts`): one of seven shapes in one
  of six colours, the 42 pairs one each, the same whatever the conversation, model or order of
  recruitment. The faces are bot-avatars' plush bodies (Libraries.dev's fabric avatars);
  pentagon, diamond and trapezoid are outlines drawn the way the library draws its own, and the
  library gives them its eyes and every motion, as it does its own shapes. Each outline is
  solid round the face, so the eyes always show (`registry.test.ts` holds this). The
  Generalist is the blue circle. A face only represents a role: a name always goes with it,
  and nothing about recruitment depends on it (`components/ai/AgentAvatar.tsx`).
- **Older names still read.** Roles models or older seminars named differently ("Librarian",
  "Critic") map to the registry through `roleFromName`.

#### Inference, budgets and usage

Every request in the app, in every mode, goes through one `InferenceManager`
(`lib/inference.ts`):

- **Queues per provider.** ChatGPT serves four requests at once, a local Ollama model one; a
  session's own limit on agents at once applies within that.
- **Reserves before it sends.** A research request reserves its share of the session's budget
  (`BudgetLedger` in `lib/research/budget.ts`) before it goes out, so agents working at once
  can't together overshoot a limit. Requests, the Chair's and the Council's share of them, and
  tool calls are exact. Tokens are reserved on a conservative estimate and settled with the
  provider's count, so the only possible overshoot is a reply longer than its reservation.
  The ledger holds one request and one coordination request back for the synthesis.
- **Enforces the daily caps** set in Settings, per provider, for every reply in every mode.
- **Retries what is transient** with backoff, and tells a rate limit, an exhausted plan
  allowance and a fatal error apart (`classifyFailure`). An allowance or a rate limit that
  outlasts the retries suspends the session rather than failing it.
- **Measures every request** and attributes it to the provider, model, effort, role and
  instance, mode, project and session. Counts the provider reported are kept apart from
  estimates made from the text; a number the provider didn't give stays missing, never made
  up. Rust keeps the totals by day in `usage.json` (`usage.rs`); Settings, Usage shows them by
  role, model, mode, effort or provider, with the plan's windows when ChatGPT reports them.

When a limit is reached the session stops, keeps everything it found, and writes it up:
with a synthesis if the reserve allows, otherwise with a report the runtime writes itself
(`plainReport` in `lib/research/describe.ts`). **Continue** resumes from where it stopped with
a fresh allowance. The limits are in Settings, Seminar and Council, kept in `settings.json` and
checked in `settings.rs`.

#### The runtime

- **The session is the record.** `ResearchSession` (`lib/research/types.ts`) holds the team,
  the findings, the Council's sittings, an event log and what was spent. It is written into
  the reply as it changes, so a session stopped by the person, a budget, the provider or a
  restart (`interrupted`) resumes without repeating work.
- **The scheduler** (`lib/research/scheduler.ts`) queues agents whose dependencies are met
  and holds the rest. A dependency that failed or was retired still releases its dependents,
  who are told what happened; a suspended one holds them. `headroom` keeps room for each
  recruit's minimum (three requests) and for the Chair's next reassessment, and `allocate`
  shares rounds by what each role asks for. The scheduler runs only the team: the Chair, the
  Council's members and the Synthesizer are the runtime's (`recruitedBy: "runtime"`) and run
  when it needs them.
- **Routing** (`lib/research/routing.ts`) gives each agent a model and effort. The person's
  choice is the ceiling: no agent gets a stronger effort, or another provider. Within it,
  effort follows the work (deep for proofs, audits and formalization; less for lookups and
  edits), steps up after a failure and down as the budget runs low, and light work may go to
  a smaller model of the same provider when the person allows it.
- **Agents don't overwrite each other.** Each remembers every block as it last saw it
  (`AgentEnv.seen`); an edit to a block that has changed since is refused with a result
  telling the agent to read it again. All changes go into one list, so one Undo takes back the
  whole session, newest first.
- **No team, no stall.** A plan that names nobody, or only roles that can't be recruited here,
  falls back to one Generalist who takes the request as a whole, and says why. A round in
  which nothing moves convenes the Council on the stagnation if it can; a second ends the
  session with no-progress rather than spend the budget going round.
- **Stop reaches everyone.** Every request in flight is cancelled; at a time limit, requests
  still running get a short grace before they are.

#### Shared research state

Agents share findings (`lib/research/findings.ts`) instead of each re-reading everything: a
claim, lemma, proof, counterexample, computation, formal statement, reference, strategy,
failed approach or question, with who recorded it, its evidence and what it depends on. The
runtime alone decides a finding's standing, by fixed rules; no agent and no number of agents
can assert it:

| Standing | When |
| --- | --- |
| Verified | Lean accepted its formal statement with no axioms beyond the standard ones, and an auditor other than whoever ran the check confirmed the Lean statement says what the finding claims |
| Established | An independent reviewer of a critical role supported it, no objection is open, and everything it rests on is established or verified; or a proof recorded about it is established |
| Disproved | A counterexample recorded about it is itself established or verified. An argument alone never disproves |
| Challenged | An objection is open, or something it rests on was disproved |
| Proposed, conjectured | Nobody has checked it yet |

- **Evidence is the runtime's own.** An assessment cites Lean checks and computations by the
  ids the runtime gave them when they ran, so nobody can cite a check that didn't happen.
- **Objections stay open until answered.** Only whoever raised one, or an independent Proof
  Auditor, Chief Verifier or Adjudicator, can resolve it. Supporting your own finding, or
  recording the same claim again, changes nothing.
- **Exact computation** (`lib/research/compute.ts`): rational arithmetic with BigInt wherever
  the expression allows, double precision where it doesn't, and the result says which. A check
  over finitely many cases is reported as evidence about those cases, never as a proof.
- **Each agent sees what its objective needs** (`lib/research/prompts.ts`): the request, its
  own blocks whole and the rest in outline, the most relevant findings with their statements
  unshortened, and the team's direction.

#### The Council

The Council advises; it never decides what is true. Its members are runtime agents, and each
sitting is composed for its reason (`COMPOSITION` in the orchestrator):

| Sitting | Members |
| --- | --- |
| Council mode, on the plan | Research Director, Methodologist, Chief Skeptic, and the Chief Verifier when the request has a formal side |
| Conflicting findings | Adjudicator, Chief Skeptic, Chief Verifier |
| A significant claim established | Chief Verifier, Chief Skeptic |
| Stagnation | Research Director, Methodologist |
| The Chair asks | Research Director, Methodologist, Chief Skeptic |
| On the result | Chief Verifier, Chief Skeptic, and the Adjudicator if findings conflict |

Each member forms a position on its own (`advise`: an assessment, concerns and
recommendations), then, if the budget allows, reviews the others' before the Chair acts.
Agents recruited on its advice are marked as the Council's. A sitting the coordination share
can't pay for is made smaller or declined, and the decline is logged. In Council mode the
Council sits on the plan, on the result, and whenever a conflict, a significant claim or
stagnation calls for it. In a Seminar it sits only for those, or when the Chair asks it to
review the plan, and only with **Call the Council when needed** on.

#### What the person sees

`ResearchView` (`components/ai/ResearchView.tsx`) shows, concisely and with detail a click
away: who was recruited, by the Chair or on the Council's advice, and why; each agent's face,
role, specialization, objective, model, effort and state, with the reason when it is waiting,
suspended, retired or failed; the findings by standing, with who recorded and who reviewed
them, their evidence and the blocks they concern; the Council's sittings and positions; the
event log; and what the session spent against its limits (counted tokens apart from estimated
ones) and why it stopped. A thinking orb beside each working agent says what kind of work it
is doing.

#### Measuring it

Whether more agents do better mathematics is measured, not assumed: `lib/research/benchmark.ts`
runs five set-ups (a Generalist alone, three independent Provers, a Prover and a Skeptic, the
Seminar, the Seminar with the Council) on claims whose answers are known, under the same
limits. Settings, Benchmark runs it with a real model. See `docs/BENCHMARK.md`.

#### Coming from the four-member Seminar

Before research sessions, a Seminar reply was a chair that convened one to four members with a
single `convene` tool, each running an Auto loop of up to twelve rounds, three at a time.

- **Old replies still read.** They carry `seminar` (`SeminarRun`) rather than `research`, and
  are shown by `SeminarView` and described to later turns by `describeSeminar` (`lib/seminar.ts`,
  kept for them alone). Documents need no migration: Rust stores them opaquely, and both fields
  stay readable.
- **Settings gain fields with defaults.** `settings.json` gains `council` (Council mode, which
  takes precedence over `seminar`) and `research` (the limits, the daily caps, escalation and
  light-task routing); `serde(default)` fills them in for older files.
- **Usage is new.** `usage.json` starts empty; clearing it in Settings also restarts the day's
  counts for the daily caps. Benchmark runs are recorded with the mode `benchmark` and the
  project `benchmark`, so they can be told apart from work on documents.
- **What replaced what.** The member cap (`MAX_MEMBERS`), the round cap (`MEMBER_ROUNDS`) and
  `concurrency` gave way to the budget, the scheduler and the provider queues; the chair's
  prompt gave way to the role registry and `plan_research`/`steer_research`.
- **`recruitedBy` on an instance** says who brought it in: `chair`, `council` (the Chair, on
  the Council's advice), or `runtime` (the Chair itself, the Council's members and the
  Synthesizer, which the scheduler never runs). On a role, `recruitedBy` says who may bring it
  in: `app`, `chair` or `council`.

Seminar and Council need a model that calls tools, as Auto does, and work like Manual without
one.

### Is it known?

A sixth way to ask, for the question mathematicians ask most: has this been done?

```
question ──► the model writes one or two keyword searches (buildQueryMessages, readQueries)
   │
   ▼
Rust searches arXiv (Atom, with abstracts) and Crossref (published work) at once ──► papers
   │                                           a preprint Crossref also found is listed once
   ▼
the reply is given the numbered results and asked to cite them by number ──► the reply
```

- **Searching is in Rust** (`references.rs`), like everything that leaves the computer. Only
  the searches go out, never the document. Both services are free and need no account; one
  that doesn't answer is named rather than failing the search.
- **The model is held to the results.** It is told to tell the same result from a stronger,
  weaker or merely related one, to cite by number, never to invent a reference, and to say
  plainly when the search doesn't settle it (`MODE_INSTRUCTIONS.literature`).
- **The reply shows its sources** (`components/ai/Sources.tsx`), numbered as it cites them, each
  opening in the browser and added to the references in one click. Later turns are told what
  [1], [2]… were (`describeSources`).
- **Agents have it as tools.** In Auto and research sessions, `search_literature` and
  `add_reference` do the same, and an added reference is a recorded change
  (`kind: "bibliography"`) that Undo takes back. The Chair may recruit a Literature Researcher,
  a Novelty Assessor or a Citation Auditor for it.

zbMATH Open isn't searched yet: its API couldn't be reached while this was built, so its
answers' shape couldn't be checked. Adding it means a third function beside `search_arxiv`
and `search_crossref`.

### How the collaborator looks

The collaborator's surfaces live in `components/ai/`. They are plain on purpose: sentences, a
thinking orb while something runs, and the editor's blue for what the collaborator proposes.

| Piece | Shows |
| --- | --- |
| `Working` | What is running now, as a sentence beside a thinking orb for that kind of work (@yogesharc/thinking-orbs): "Thinking…", "Checking with Lean…" |
| `EffortMenu` | How hard the model thinks, chosen in the composer from the efforts the model offers, each with what it costs |
| `Reasoning` | What the model thought. It opens while the model thinks, folds a second after the answer starts, and then says how long it thought (`thoughtSeconds`) |
| `AgentTimeline` | An Auto reply: its text, with each tool on a rail between. Lean's errors open under Details. It ends with what changed, Undo, and how long the run took (`finishedAt`) |
| `Sources` | What an "Is it known?" reply searched for and found, numbered as it cites them, with Add to references |
| `ResearchView` | A Seminar or Council reply: the team with each agent's face, role, specialization, objective, model, effort and state; the findings by standing; the Council's sittings; what was spent and why it stopped; then the synthesis, what changed, Undo and Continue |
| `AgentAvatar` | A role's permanent face, a bot-avatars plush body, always with the agent's name. It hops and spins while the agent works, blinks and looks about while it waits, and holds still with its eyes open once the agent is suspended or done. Only the large lone face of an empty conversation dozes: beside a name, closed eyes are too small to see |
| `SeminarView` | A Seminar reply from before research sessions: a row for each member with its role, objective, report and steps, then the chair's summary |

- **Patterns, not packages.** The reasoning, chain-of-thought, scroll-to-latest and suggestion
  patterns follow Vercel AI Elements and Prompt Kit, reimplemented in plain CSS (the app has no
  Tailwind). Licenses are in `THIRD_PARTY_NOTICES.md`.
- **Agents Kit's own components aren't used.** They carry a non-commercial license, which
  doesn't fit an MIT app. Only the MIT and Apache-2.0 work it collects is used.
- **Motion answers actions.** Menus and disclosures open with a short transition, and orbs
  and faces move only while something runs. All of it stops under `prefers-reduced-motion`.

### How the app looks

`styles.css` sets the whole interface from a short list of tokens at its top, with a light and
a dark value for each; the window follows the system's appearance. The document is set in
Computer Modern (KaTeX's own `KaTeX_Main`), so its prose and its mathematics are one face, with
a paper's title block and abstract. The interface around it is set in Atkinson Hyperlegible
Next. One accent, the editor's blue (`--blue`), means one thing: something the collaborator
proposes, or something you can act on. A suggestion stays in that blue until you accept it.
Graphs are drawn on a canvas, so they ask `useDark` (`lib/useColorScheme.ts`) and redraw when
the appearance changes.

### Providers

Both providers implement the same thing: take `ChatMessage`s (role, content, images, tool
calls and results), emit `StreamEvent`s (text, reasoning, tool calls).

- **ChatGPT** (`chatgpt/`). Sign in with ChatGPT is an OAuth authorization-code flow with
  PKCE, a nonce and a loopback redirect to `127.0.0.1`. The first sign-in registers the
  installation dynamically and keeps the issued client id. Tokens are refreshed a minute
  before they expire. The whole connection is sealed with AES-256-GCM using a key kept in
  the OS credential store (Keychain, Credential Manager, Secret Service), with deliberately
  no plaintext fallback. Requests go to the Responses API with `store: false`; images are
  sent as `input_image` parts. Tools are `function` tools; tool calls arrive as finished
  `function_call` output items, and results go back as `function_call_output`. Because
  nothing is stored server-side, Auto requests ask for encrypted reasoning
  (`include: ["reasoning.encrypted_content"]`) and pass every output item back verbatim
  (`StreamEvent::Opaque`), so the model keeps its train of thought between tool calls. A model
  that refuses encrypted reasoning is asked again without it, and its turns are written out
  from their text and calls.
- **Ollama** (`providers/ollama.rs`). `GET /api/tags` lists models; `POST /api/chat` streams
  NDJSON. Whether a model can see, call tools or think comes from `/api/show` capabilities. Tool
  arguments go to Ollama as JSON objects and results as `tool` messages naming the tool;
  calls Ollama doesn't number are numbered on arrival. `num_ctx` is raised for large
  requests (transcriptions), since Ollama's default context silently truncates.

Model lists are fetched by `list_models`, which reports each provider's availability and a
message to show when it isn't (Ollama not running, not signed in).

**Effort.** Each model lists the efforts it takes, least first (`ModelInfo.efforts`), and the
composer offers them on a menu. The choice is kept per model (`efforts` in settings, keyed
`provider:model`) and sent with every request; `resolveEffort` in `lib/effort.ts` falls back to
the model's default when a remembered choice is no longer offered.

| Provider | Where the efforts come from | What is sent |
| --- | --- | --- |
| ChatGPT | The catalog's `supported_reasoning_levels` and `default_reasoning_level` (`none` … `xhigh`, shown as Instant … Max) | `reasoning: { effort, summary: "auto" }`, so the reply also streams summaries of its reasoning. A 400 naming `reasoning.summary` or `reasoning.effort` is retried without it (`Options::without_refused`) |
| Ollama | `thinking` in the model's capabilities: gpt-oss takes `low`, `medium` or `high`; other thinking models take `none` (Instant) or `think` | `think: false`, `think: true`, or the level |

Models that offer no choice show no effort menu and get no effort.

## Macros and references

A paper has a preamble of macros and a bibliography; so does a document.

- **Macros** (`doc.macros`, `lib/macros.ts`): whatever is pasted, a whole preamble included.
  `readMacros` reads out the `\newcommand`, `\renewcommand`, `\providecommand`,
  `\DeclareMathOperator` and `\def` definitions and gives each to KaTeX (with `globalGroup`, so
  they fill a macros object every render then copies). LaTeX lacks some commands KaTeX has
  (`\R`, `\N`), so a `\newcommand` KaTeX calls a redefinition is retried as `\renewcommand`;
  `\DeclareMathOperator` becomes `\operatorname`. A definition KaTeX can't take, like an
  optional argument with a default, is named with the reason and still exported.
- **References** (`doc.bibliography`, `lib/bibtex.ts`): BibTeX, kept as written, so the export
  writes it back unchanged. `parseBibtex` reads entries, `@string`s and `#` concatenation.
  An entry is added by arXiv id or DOI (`lookup_reference`: arXiv's API turned into a `@misc`
  with `howpublished` and `eprint`; doi.org's BibTeX by content negotiation), from a .bib file,
  or pasted. A looked-up title is braced so styles keep its capitals.
- **Citations** are LaTeX: `\cite{key}`, `\cite{a,b}`, `\cite[Thm. 2]{key}`. For showing,
  `linkCitations` turns each into a `cite:` link the Markdown component draws as "[3, Thm. 2]",
  with the reference in its tooltip; an unknown key is a red "[?]". The LaTeX export passes
  them through.
- **The numbers are the paper's.** The export uses amsplain, so the app numbers, names and
  titles references as amsplain does (`citationNumbers`, `formatEntry`, `sentenceCase`): only
  cited entries, sorted by author, full first names, titles in sentence case except what's
  braced. The cited references are listed at the end of the document and of a print.
- **The collaborator is told both** (`notationForPrompt`, after the document in every request),
  and asked to use the macros and cite only the listed references.

`lib/notation.ts` reads both once for the open document; App provides them to every Markdown
through `NotationContext`. The citation signature (the sorted cited keys) is what the context
depends on, so typing doesn't re-render every equation.

## Export and print

**LaTeX** (`lib/latexExport.ts`, `lib/exportDocument.ts`). `documentToLatex` turns a document
into an amsart source for pdfLaTeX, walking each block's Markdown as an mdast tree (remark with
GFM and math):

- Statements become amsthm environments that keep their names and numbers:
  `\begin{statement}{Theorem 2.1}`, plain style when the statement's text is italic (the
  italics are then dropped), definition style (`statement*`) when it isn't. Proofs use amsthm's
  `proof`, without a second end-of-proof box.
- Display equations are numbered by LaTeX exactly where `numberEquations` numbers them
  (`displayMath`), so LaTeX's counter gives the same sequence and "(3)" in the prose still
  points at (3).
- Graphs become PNGs drawn afresh from their code for paper (`graphPicture`): a 2D graph with
  `drawPlane` in `PAPER` colours, a 3D graph by `picture3d`, which builds the same scene as the
  graph on screen (`scene3d.ts`) offscreen on white, frames it to fill the picture and draws the
  axes' names and numbers into it. Neither depends on the graph on screen, which may never have
  been drawn. Figures are copied, converted to PNG when pdfLaTeX can't include their format.
- Unicode pdfLaTeX doesn't know (Lean's ℕ, ∑, ∈, Greek, arrows) is declared with
  `\DeclareUnicodeCharacter`; macros KaTeX has but LaTeX doesn't get `\providecommand`s after
  the document's own; packages are added for what the source uses; statuses stay as comments.

With figures or references, the export is a ZIP (`lib/zip.ts`, written in the browser) with the
`.tex`, `figures/` and `references.bib`, ready for Overleaf or arXiv; otherwise a `.tex`. It's
saved through `save_file`, which runs the save dialog in Rust (`tauri-plugin-dialog`) and writes
where the person chose, so the interface never names a path.

**Print and PDF.** Printing makes a copy of the document as it is (`PrintJob`: the blocks, their
equation numbers, the author and the references) and `PrintDocument` renders it into the page:
black on white, the title, author and summary, every block but pending suggestions, graphs as
paper pictures with a key, and the references. `print_page` then opens the system print dialog
through the webview (wry prints on all three platforms), whose Save as PDF makes the PDF.

- **The copy is ready before the dialog opens.** It is first laid out off screen at the
  paper's width (170 mm, A4's text width, the narrower of A4 and Letter), each graph asks for
  its picture and gets it (`graphPicture`, after the fonts load), images are decoded, and then
  `lib/printLayout.ts` fits it to the page. Only then does `print_page` run.
- **The copy stays.** It is left in the page unchanged until the next print or until another
  document opens, never taken down on `afterprint`: dialogs read the page while they're open,
  and macOS's preview reads it again later. Being a snapshot, it doesn't change under the
  dialog when the document reloads from disk or a run edits it.
- **Pages.** Blocks flow from page to page like a paper's paragraphs, with at least three lines
  of a paragraph or of code at the foot or head of a page. Only short things are kept whole: a
  block shorter than a quarter of a page, a heading with a short block after it (a heading is
  always kept with what follows), a figure, an equation. So a long proof or a Lean file runs on
  across pages, and moving something to the next page never leaves much of a page empty.
- **Equations.** Nothing in the copy scrolls or clips. A displayed equation too wide for the
  column is shrunk a little (to 80%), or has its number set on its own line under it, or is
  broken at its top-level relations and operators as inline math is, or as a last resort
  shrunk until it fits (`planEquation`); its number never overlaps it.
- **Code** wraps at the column and continues across pages.
- **Text stays text.** Common ligatures are off in the copy: WebKitGTK writes "fi" and "Th"
  into PDFs without the letters they stand for, which would make a saved PDF unsearchable.

## Working with co-authors

- **A shared folder.** Settings → Workspace keeps the workspace in another folder, usually one
  Dropbox, iCloud Drive or OneDrive shares (`choose_workspace_folder`, kept as `workspaceDir` in
  settings; a `Theoremis` folder inside the one picked). Moving copies the workspace in beside
  what the folder has, without overwriting, merging the project lists, and leaves the
  original (`copy_workspace`); opening a shared folder uses it as it is. Theoremis restarts to
  use it. A chosen folder missing at launch isn't created; the app's own is used and the app
  says so.
- **No lost changes.** See [Saving](#saving): a save never goes over a change made elsewhere;
  both are kept. The open document is checked when the window comes back and every 20 seconds;
  changed elsewhere with no edits here, it reloads, and new projects and documents appear.
  The sync services do the syncing; Theoremis only makes sure it doesn't destroy what they bring.
- **Shared files.** "Share a copy as a file" writes a `.theoremis` file, a ZIP of the document
  (`document.json`), its media and a manifest, leaving out the sender's own: collaborator
  threads, suggestions awaiting a decision, Auto marks and history (`lib/share.ts`). Opening one
  adds it as a new document with its media.

## Lean 4

`lean/mod.rs` installs Lean with elan (its official installer scripts) and creates a Lake
project in the app's data directory from Mathlib's template. It then fills that project from
Mathlib's cache of prebuilt files, so nothing is compiled on the person's machine (about
5 GB).

A check (`lean_check`):

1. **Screens** the file (`lean/check.rs`, `refusal`). Lean can run programs at elaboration
   time, so files using `#eval`, `run_cmd`, `IO`, `unsafe`, custom syntax, macros or
   elaborators, code-running attributes, or imports outside Lean and Mathlib are refused.
   Comments are stripped first so prose can't trip the checks, while strings are kept
   because interpolated strings hold code. This is a precaution, not a sandbox.
2. **Runs** `lake env lean --json` on the file with `#print axioms` appended for every
   declared theorem, with a 10-minute timeout.
3. **Interprets** the result: errors; compiles but rests on `sorry`; or accepted, with any
   axioms beyond `propext`, `Classical.choice` and `Quot.sound` reported.

Only an accepted check can mark a block _verified_, and it records "checked in Lean" as its
note. Lean's errors can be sent back to the collaborator in one click.

## Imports

Importing turns files into a Theoremis document: statements, statuses, equations, figures.
The pipeline lives in the webview because pdf.js, canvas cropping and the model calls already
do, and Rust only needs to store the results.

```
files ──readImports (lib/sources.ts)──► ImportSource
          PDF      pdf.js: page renders, text layer, figure regions (lib/pdf.ts, figures.ts)
          photos   decoded to canvases
          LaTeX / Markdown / text   kept as text, plus a direct conversion
          Word, HTML, notebooks, CSV, code   converted directly (convert.ts, docx.ts)
                │
                ▼
        ImportDialog: new document or append, which pages, with or without the model
                │
                ▼
useImport ── split into parts (3 pages with images, 6 without; ~14k chars of text)
                │
      with a model:  transcribePrompt → streamChat → transcript.ts parses "@@" sections
                     as they stream → importDoc.ts puts blocks into the document
      without:       layout.ts (PDF text in reading order) or the direct conversion
                │
                ▼
        figures cropped from the rendered page and saved as media; blocks get `page`
```

Key choices:

- **Figures are copied, not redrawn.** Figures are found from what the page's content stream
  actually draws. `pdf.ts` walks pdf.js's operator list, tracking the transformation matrix,
  to get the box of every path and image. `figures.ts` then clusters vector paths (plots,
  diagrams), images and their nearby labels, and keeps clusters that look like figures rather
  than rules or framed equations. Each is
  cropped from the page rendered at 180 dpi. A model sees the page with figures boxed and
  numbered (`F1`, `F2`, …) and places them by reference, so the image in the document is
  exactly what the PDF drew. For photos, the model gives crop boxes instead.
- **Transcribing in parts.** Long papers don't fit one reply, and a failure halfway shouldn't
  lose the rest. Each part's blocks replace the previous reading of that part, so the reply
  can be re-parsed on every delta and shown live. `DocOrigin.done` records how far it got,
  and **Continue** resumes from there. A paragraph cut by a page break is marked `continues`
  and joined to the previous one.
- **The original stays.** The imported file is kept in the document's media, and blocks
  carry their page, so the gutter's "p. 3" opens the original beside the transcription
  (`SourceViewer`).
- **Models are optional.** Every format has a direct path, so imports work offline and
  without an account, just less cleverly (one-column PDF layout, no handwriting).

pdf.js and its worker are loaded only with the first PDF; its fonts, character maps and
decoders are copied into the build by `vite.config.ts`.

## Graphs

` ```graph ` and ` ```graph3d ` fences are a graphing calculator inside documents and replies.
The fence's text is the source of truth: dragging a slider, picking a colour or saving the
window rewrites the fence, so graphs survive copy and paste, export as text, and are what
the model reads and writes.

```
fence text ──parseGraph (lib/graph/spec.ts)──► GraphSpec: items, sliders, view
                  │ each line → parse() → AST (lib/graph/expr.ts) → compile() → closure
                  │ toLatex() for the typeset expression list
                  ▼
   2D: Graph2D (canvas)        plot2d.ts: adaptive sampling for curves, marching squares
                                for implicit curves, masks for regions, asymptote breaks
   3D: Graph3D (three.js)      plot3d.ts: grids for surfaces, marching tetrahedra for
                                implicit surfaces, polylines for curves
```

- **Our own expression language.** It reads both plain input (`y = a x^2 + sin 2x`) and the
  LaTeX models write (`\frac{1}{2}\sin^2 x`), with Desmos's conventions: implicit
  multiplication, subscripted variables, piecewise braces, `f'(x)`, sums, products and
  integrals. It compiles to JavaScript closures, because the content security policy rules
  out `eval` and `new Function`, and closures are fast enough to sample hundreds of
  thousands of points.
- **What a line means** is decided by its shape: `y = …` is explicit, `r = …` polar, a pair
  or triple of expressions in `t` (or `u, v`) parametric, an equation in both variables
  implicit, an inequality a region, `a = 1` a slider, `f(x) = …` a function. Names used but
  not defined get an **Add a slider** button rather than silently becoming zero.
- **Canvas for 2D, WebGL for 3D.** The plane is drawn on a 2D canvas, which is crisp and needs
  no dependencies. three.js (with orbit controls, fat lines and CSS labels) is about 600 kB,
  so `Graph3D` is lazy-loaded with the first 3D graph.

## Media

Images, figure crops, attachments and imported originals live in
`workspace/assets/<document id>/` and are deleted with the document.

- **Writing** uses `save_asset`, which takes the raw bytes as the IPC body (names in headers)
  so a 20 MB PDF isn't base64'd into JSON.
- **Reading** uses a custom URI scheme, `theoremis://localhost/<document>/<file>`
  (`http://theoremis.localhost/…` on Windows), registered in `lib.rs`. The webview loads
  figures like any image, with no IPC round trip.
- File names are generated (`fig-<uuid>.png`) and validated in Rust against a known list of
  extensions, so a document can't name a path outside its folder. Responses carry their own
  CSP, so an SVG is shown as an image and never runs as a document.

## The IPC surface

Every command is in `lib.rs` and typed in `lib/api.ts`:

| Area | Commands |
| --- | --- |
| Settings | `get_settings`, `update_settings` |
| Models | `list_models`, `chat_stream` (with a channel, and tools in Auto mode), `chat_cancel` |
| ChatGPT | `chatgpt_session`, `chatgpt_sign_in`, `chatgpt_cancel_sign_in`, `chatgpt_sign_out` |
| Lean | `lean_status`, `lean_setup`, `lean_cancel_setup`, `lean_check` |
| Workspace | `load_workspace`, `save_projects`, `load_document`, `save_document` (nothing when the file changed elsewhere), `delete_document`, `changed_documents`, `workspace_folder`, `choose_workspace_folder`, `reset_workspace_folder` |
| Versions | `list_versions`, `load_version`, `snapshot_document` |
| Media | `save_asset` (raw body), `delete_asset`, `list_assets`, `copy_assets`, and the `theoremis://` scheme for reads |
| Files | `save_file` (raw body; Rust runs the save dialog), `print_page` |
| References | `lookup_reference` (arXiv id or DOI to BibTeX), `search_literature` (arXiv and Crossref) |

Errors cross the boundary as one serialized string (`error.rs`), written to be shown to a
person as they are.

## Security model

- Tokens and the vault key never leave Rust; the frontend sees only a `Session`: whether and
  as whom the person is signed in, and whether the account shares its plan with Theoremis.
- The CSP allows scripts only from the app (plus WebAssembly for pdf.js), connections only to
  IPC and the media scheme, and images from the app, data/blob URLs, HTTPS and the media
  scheme.
- Lean files are screened before they run; the screening is a precaution, not a sandbox.
- In Manual mode collaborator output can't change a document without a click, and accepted
  changes can be undone. In Auto, Seminar and Council modes it changes only the document it was asked about (other
  documents are read-only to it), every change is recorded and undoable, and it can't give
  the statuses that mean a person or Lean checked something.
- The model never runs code itself. The only thing Auto can run is a Lean check, which goes
  through the same screening as a check the person starts.
- Files are written only where the person chooses: `save_file` runs the save dialog itself
  and takes no path from the interface. The workspace folder is chosen the same way.
- Looking up and searching for references sends only the id or the search words to arXiv,
  Crossref and doi.org, never the document.

What it doesn't protect against: a malicious Mathlib, a compromised model provider, or
someone with access to the unlocked user account. The vault's key is in that user's keychain.

## The site

`site/` is theoremis.com: one static page built with Vite. `index.html` is the page and
`src/site.css` its styles, on the app's own tokens: the same colours, Computer Modern headings
and Atkinson Hyperlegible Next text, light or dark as the system is. Its pictures of the app are
screenshots in `src/images`, each at twice its displayed size with a 1x copy, in light and dark;
when the app's interface changes, they should be retaken. The page's mathematics is typeset by
KaTeX when the site is built (`vite.config.ts`), so visitors load no script for it. The Download
buttons (`download.ts`) ask GitHub's API for the latest release and pick the installer for the
visitor's OS and architecture, falling back to the releases page. Vercel builds it from
`vercel.json` on every push to `main`. It shares no code with the app.

## Build, release and updates

- **CI** (`.github/workflows/ci.yml`) runs on every push: typecheck, unit tests and a build
  for the interface; `cargo fmt`, `clippy -D warnings` and `cargo test` for the backend, on
  Linux, macOS and Windows; a build for the site.
- **Release** (`release.yml`) runs after CI succeeds on `main`, only if something under `app/`
  changed. The version is the major.minor from `tauri.conf.json` with the workflow's run
  number as the patch, so every release is newer than the last. It builds installers for
  macOS (Apple silicon and Intel), Windows and Linux, and signs update bundles and
  `latest.json` with the updater key.
- **Updates.** Installed apps check `latest.json` 10 seconds after launch and every six hours
  (`useUpdates`), download a verified update in the background, and offer **Restart to
  update**.

Merging app changes to `main` therefore ships them to every user within hours. Treat `main`
as production.

## Testing

- **Pure logic is tested in isolation** with Vitest: equation numbering, proposals, prompt
  assembly, transcript parsing, figure detection, converters, the expression language, graph
  specs and geometry, and every Auto-mode tool and Undo, run against plain documents with a
  fake Lean. Research sessions are tested the same way, end to end, against a scripted
  provider (`lib/research/scripted.ts`) that answers the Chair, each agent, the Council and the
  Synthesizer as written: recruitment, dependencies and agents at once, every limit and how a
  session stops and resumes, provider failures and retries, the standing rules, the Council's
  sittings and escalation, and the benchmark's scoring. So are the LaTeX export (and
  its equation numbering against Theoremis's), ZIP writing, macros, BibTeX, citations and
  their numbering, the literature tools and their Undo, and what a shared copy leaves out.
  Most of the app's intelligence lives in `lib/` precisely so it can be tested without a
  browser. Exports were also compiled with pdfLaTeX and BibTeX while this was built.
- **Rust** has unit tests for every module, including token handling, the vault (with a fake
  key store), Lean screening and verdicts (with Lean's real output), storage (versions,
  conflicts with a file a co-author's sync replaced, copying a workspace into a shared one),
  arXiv and Crossref answers, and streaming
  clients, including tool calls and the encrypted-reasoning fallback, against a local HTTP
  server that replays recorded responses (`providers/test_server.rs`).
- **The interface** is exercised by driving the built frontend in a browser with Tauri's IPC
  mocked (`@tauri-apps/api/mocks`), which covers imports, graphs and the collaborator,
  including a scripted Auto run with Lean, graphs, Undo and Stop,
  exports and print, macros and references, version history, "Is it known?", and
  co-authors (a shared file, a conflict kept both ways, a change picked up from elsewhere),
  without a model or a desktop window.
- **Print** is checked end to end by `e2e/print-check.mjs` (`npm run test:print`, in CI):
  a long document heavy with theorems, piecewise and wide numbered equations, a 2D and a 3D
  graph and a 170-line Lean file with prose after it (`lib/fixtures/quartic.ts`) is printed to
  PDF on A4 and Letter in Chromium and WebKitGTK, and every page is read back: every block once
  and in order, every Lean line, the Lean file across pages, the prose after it, both graphs,
  no equation outside the column or under its number, nothing clipped, no page left mostly
  empty. The PDFs are kept as a CI artifact. macOS's WKWebView isn't in CI; WebKitGTK shares
  its layout engine.

## Where to make a change

| To… | Look at |
| --- | --- |
| Change what the collaborator is told | `lib/prompts.ts` |
| Give the collaborator a new tool in Auto mode | `AGENT_TOOLS` and `runTool` in `lib/agent.ts` (a document-to-document function, with a test), and its working label in `components/ai/AgentTimeline.tsx` |
| Name or describe a new effort | `LABELS` and `NOTES` in `lib/effort.ts`, and its place in `sort_efforts` (`providers/mod.rs`) |
| Change the app's colours, type or spacing | The tokens at the top of `styles.css`, each with its light and dark value; graphs' colours in `Graph2D.tsx` and `scene3d.ts` |
| Add or change a research role | `ROLE_IDS` and `ROLES` in `lib/research/roles.ts`, its face in `MATRIX` in `lib/research/identity.ts` (the 42 shape-and-colour pairs are taken: a 43rd role needs a new shape or colour), and `registry.test.ts` |
| Change what a research session may spend by default | `DEFAULT_RESEARCH` in `lib/research/budget.ts` and `ResearchSettings::default` in `settings.rs`, together |
| Change when a finding is established, verified or disproved | `lib/research/findings.ts`, with `findings.test.ts` |
| Change who sits on the Council, and when | `COMPOSITION` and `convene` in `lib/research/orchestrator.ts`; the escalation checks after each round there |
| Add a benchmark problem or set-up | `PROBLEMS` and `ARCHITECTURES` in `lib/research/benchmark.ts`; a problem needs a settled answer and the reason for it |
| Change the LaTeX export | `documentToLatex` in `lib/latexExport.ts` (pure, with tests); the files around it in `lib/exportDocument.ts` |
| Change how documents print | `PrintDocument.tsx` (what prints and when it's ready), `lib/printLayout.ts` (pages and equations, with tests), the print rules in `styles.css`; run `npm run test:print` |
| Change how a graph looks on paper | `graphPicture.ts` and `PAPER` in `Graph2D.tsx`; `picture3d.ts` and `scene3d.ts` for 3D |
| Change how references are shown or numbered | `formatEntry`, `sentenceCase` and `citationNumbers` in `lib/bibtex.ts`, together with the export's `\bibliographystyle` |
| Search another source for "Is it known?" | A function beside `search_arxiv` and `search_crossref` in `references.rs`, joined in `search` |
| Change how often versions are kept, or how many | `VERSION_EVERY_MS` and `MAX_VERSIONS` in `storage.rs` |
| Add a collaborator mode | `Mode` in `lib/types.ts`, `MODE_INSTRUCTIONS` in `lib/prompts.ts`, the composer in `Collaborator.tsx` |
| Add a model provider | `providers/` (stream `StreamEvent`s from `ChatMessage`s), `Provider` in both `providers/mod.rs` and `lib/types.ts`, `list_models` and `run_chat` in `lib.rs` |
| Add a block field | `Block` in `lib/types.ts`. Rust needs no change |
| Support a new import format | `fileKind` and `readImports` in `lib/sources.ts`, a converter in `lib/convert.ts` |
| Change how transcripts are written | `lib/transcribePrompt.ts` and `lib/transcript.ts`, together |
| Add a graph feature | `lib/graph/spec.ts` (what a line means), `expr.ts` (syntax), `plot2d.ts`/`plot3d.ts` (geometry) |
| Allow a new media type | `ASSET_TYPES` in `storage.rs` and `EXTENSIONS` in `lib/media.ts` |
| Loosen or tighten Lean screening | `refusal` in `lean/check.rs`, with a test |
