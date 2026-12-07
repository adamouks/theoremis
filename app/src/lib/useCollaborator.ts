import { useCallback, useRef, useState } from "react";
import { api, errorMessage } from "./api";
import { splitProposals } from "./doc";
import { AGENT_TOOLS, Handles, MAX_ROUNDS, runTool, undoRun, type AgentEnv } from "./agent";
import { agentLoop, type LoopEnd, type Mind } from "./agentLoop";
import { roundsFor } from "./effort";
import { inference } from "./inference";
import { loadAttachmentImages } from "./attachments";
import { buildAgentMessages, buildMessages, buildQueryMessages, DEFAULT_REQUESTS, history, instructionsFor, latestRequest, readQueries, threadImages } from "./prompts";
import { limitsFrom, type ResearchSettings } from "./research/budget";
import { interrupted, newSession } from "./research/session";
import { READ_ONLY_TOOLS } from "./research/roles";
import { LIVE_STAGES, type AgentInstance, type ResearchSession } from "./research/types";
import { deriveTitle, newId } from "./text";
import type { AgentRun, Attachment, Block, ChatMessage, Context, Doc, Literature, Mode, ModelInfo, ModelRef, StoredLeanCheck, Thread, ThreadMessage, Work } from "./types";
import type { WorkspaceApi } from "./useWorkspace";

function patchThread(doc: Doc, threadId: string, fn: (thread: Thread) => Thread): Doc {
  return { ...doc, threads: doc.threads.map((t) => (t.id === threadId ? fn(t) : t)) };
}

function patchMessage(doc: Doc, threadId: string, messageId: string, patch: Partial<ThreadMessage>): Doc {
  return patchThread(doc, threadId, (t) => ({
    ...t,
    updatedAt: Date.now(),
    messages: t.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
  }));
}

function findMessage(doc: Doc, threadId: string, messageId: string) {
  return doc.threads.find((t) => t.id === threadId)?.messages.find((m) => m.id === messageId);
}

/** Search results an "Is it known?" reply reads, at most. */
const MAX_SOURCES = 12;

/** A search from the question itself, when the model gave none: its words, without math or markup. */
function plainQuery(thread: Thread): string {
  const asked = [...thread.messages].reverse().find((m) => m.role === "user");
  const text = `${asked?.context?.text ?? ""} ${asked?.content ?? ""}`
    .replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$/g, " ")
    .replace(/[*_#`>[\]()]/g, " ");
  return text.split(/\s+/).filter((w) => w.length > 3).slice(0, 8).join(" ") || "known result";
}

/** Whole seconds a model reasoned, at least one, or nothing if it didn't. */
function seconds(ms: number): number | undefined {
  return ms > 0 ? Math.max(1, Math.round(ms / 1000)) : undefined;
}

const THREAD_VERBS: Record<Mode, string> = {
  ask: "About",
  explore: "Exploring",
  gaps: "Review of",
  challenge: "Challenging",
  formalize: "Formalizing",
  literature: "Is it known:",
};

export function createThread(): Thread {
  const now = Date.now();
  return { id: newId(), title: "New thread", createdAt: now, updatedAt: now, messages: [] };
}

interface Streaming {
  requestId: string;
  docId: string;
  threadId: string;
  messageId: string;
}

/** What a research session runs with, read when it starts. */
export interface ResearchEnvironment {
  settings: ResearchSettings;
  models: ModelInfo[];
  leanReady: boolean;
}

/** How an Auto reply's loop ending reads on the reply. */
function runStatus(end: LoopEnd): AgentRun["status"] {
  return end === "done" ? "done" : end === "stopped" ? "stopped" : end === "refused" || end === "provider" ? "failed" : "limit";
}

/** A copy of a session to write: the orchestrator keeps changing the original in place. */
function snapshot(session: ResearchSession): ResearchSession {
  return {
    ...session,
    agents: session.agents.map((a) => ({ ...a, steps: a.steps.map((step) => ({ ...step })), dependsOn: [...a.dependsOn], blocks: [...a.blocks] })),
    findings: session.findings.map((f) => ({ ...f, assessments: [...f.assessments], corroborations: [...f.corroborations], history: [...f.history] })),
    evidence: [...session.evidence],
    help: session.help.map((h) => ({ ...h })),
    council: session.council.map((c) => ({ ...c, positions: [...c.positions], members: [...c.members] })),
    events: [...session.events],
    direction: [...session.direction],
    calls: [...session.calls],
    changes: [...session.changes],
  };
}

/** A session read back from the document, to run again: its own copy, and interrupted if the app closed under it. */
function revive(session: ResearchSession): ResearchSession {
  const copy = structuredClone(session);
  return LIVE_STAGES.has(copy.stage) ? interrupted(copy) : copy;
}

/** How often a running session is written while text streams. */
const RESEARCH_FRAME_MS = 120;

/**
 * The collaborator side of a document: asking in a mode, streaming replies into the
 * document's threads, and turning replies into revisions or suggestions.
 */
export function useCollaborator(workspace: WorkspaceApi, systemPrompt: string, canSee: (model: ModelRef) => boolean, research: () => ResearchEnvironment) {
  const { updateDoc, mutateDocument, transactDocument, currentDocId, flush: flushWorkspace } = workspace;
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const busy = useRef(false);
  const sees = useRef(canSee);
  sees.current = canSee;
  const researching = useRef(research);
  researching.current = research;
  const summaries = useRef(workspace.summaries);
  summaries.current = workspace.summaries;
  /** The Auto reply asked to stop; it finishes the tool it is running, then stops. */
  const stopping = useRef<string | null>(null);

  /** Requests in flight for each reply, so Stop reaches every member of a seminar. */
  const inFlight = useRef(new Map<string, Set<string>>());
  const track = useCallback((replyId: string, requestId: string, active: boolean) => {
    const ids = inFlight.current.get(replyId) ?? new Set<string>();
    if (active) ids.add(requestId);
    else ids.delete(requestId);
    if (ids.size) inFlight.current.set(replyId, ids);
    else inFlight.current.delete(replyId);
    if (active) setStreaming((s) => (s && s.messageId === replyId ? { ...s, requestId } : s));
  }, []);

  /** What the tools act through, for a reply working on `doc`. */
  const environment = useCallback(
    (doc: Doc, thread: Thread, replyId: string, seen?: Map<string, string>): AgentEnv => ({
      transact: (fn) => transactDocument(doc.id, fn, "content"),
      read: (id) => transactDocument(id, (d) => ({ doc: d, result: d }), "meta"),
      documents: summaries.current.filter((d) => d.projectId === doc.projectId && d.id !== doc.id),
      lean: (code) => api.leanCheck(code),
      origin: { threadId: thread.id, messageId: replyId },
      search: (query) => api.searchLiterature(query),
      lookup: (id) => api.lookupReference(id),
      ...(seen ? { seen } : {}),
    }),
    [transactDocument],
  );

  /** Auto mode: rounds of reply and tool calls, each tool run on the document as it is then. */
  const runAgent = useCallback(
    async (doc: Doc, thread: Thread, model: ModelRef, effort: string | undefined, replyId: string, images: Map<string, string>) => {
      const handles = new Handles(doc.blocks);
      const history: ChatMessage[] = buildAgentMessages(doc, thread, instructionsFor(systemPrompt, effort), handles, images);
      const run: AgentRun = { status: "running", steps: [], changes: [] };
      const leanChecks: StoredLeanCheck[] = [];
      const mind: Mind = { reasoning: "", thought: 0 };
      let frame = 0;
      const content = () =>
        run.steps
          .flatMap((step) => (step.kind === "text" && step.text.trim() ? [step.text.trim()] : []))
          .join("\n\n");
      const publish = (error?: string) => {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        mutateDocument(doc.id, (d) =>
          patchMessage(d, thread.id, replyId, {
            content: content(),
            reasoning: mind.reasoning || undefined,
            thoughtSeconds: seconds(mind.thought),
            agent: { ...run, steps: run.steps.map((step) => ({ ...step })), changes: [...run.changes] },
            ...(leanChecks.length ? { leanChecks: [...leanChecks] } : {}),
            ...(error ? { error } : {}),
          }),
        );
      };
      // Deltas repaint once a frame, and only for the open document; tool steps are written at once.
      const soon = () => {
        if (!frame && currentDocId() === doc.id) frame = requestAnimationFrame(() => publish());
      };

      const env = environment(doc, thread, replyId);
      try {
        const { end, reason } = await agentLoop({
          model,
          effort,
          history,
          tools: AGENT_TOOLS,
          run: (call) => runTool(env, handles, call),
          readOnly: READ_ONLY_TOOLS,
          attribution: { role: "generalist", mode: "auto", project: doc.projectId, document: doc.id, session: replyId },
          steps: run.steps,
          record: (changes) => run.changes.push(...changes) - changes.length,
          leanChecks,
          mind,
          maxRounds: roundsFor(MAX_ROUNDS, effort),
          stopped: () => stopping.current === replyId,
          onRequest: (requestId, active) => track(replyId, requestId, active),
          onStream: soon,
          onStep: () => publish(),
        });
        run.status = runStatus(end);
        run.finishedAt = Date.now();
        publish(reason?.detail);
      } catch (err) {
        run.status = "failed";
        run.finishedAt = Date.now();
        publish(errorMessage(err));
      }
    },
    [systemPrompt, mutateDocument, currentDocId, environment, track],
  );

  /**
   * Seminar and Council modes: a research session. The Chair recruits a team as large as the
   * request needs and the budget allows; the team works on the document at the same time, each
   * agent only overwriting blocks as it last saw them; the Synthesizer writes the reply. The
   * session is written into the reply as it runs, so it can be resumed after any stop.
   */
  const runSession = useCallback(
    async (doc: Doc, thread: Thread, replyId: string, session: ResearchSession, images: Map<string, string>) => {
      const { settings, models, leanReady } = researching.current();
      const handles = new Handles(doc.blocks);
      const leanChecks: StoredLeanCheck[] = [...(findMessage(doc, thread.id, replyId)?.leanChecks ?? [])];
      let content = findMessage(doc, thread.id, replyId)?.content ?? "";
      let timer: ReturnType<typeof setTimeout> | undefined;
      const publish = () => {
        if (timer) clearTimeout(timer);
        timer = undefined;
        mutateDocument(doc.id, (d) =>
          patchMessage(d, thread.id, replyId, {
            content: content.trim(),
            research: snapshot(session),
            ...(leanChecks.length ? { leanChecks: [...leanChecks] } : {}),
          }),
        );
      };
      const soon = () => {
        if (!timer) timer = setTimeout(publish, currentDocId() === doc.id ? RESEARCH_FRAME_MS : 1000);
      };
      const seenBy = new Map<string, Map<string, string>>();
      const envOf = (agent: AgentInstance): AgentEnv => {
        let seen = seenBy.get(agent.id);
        if (!seen) seenBy.set(agent.id, (seen = new Map()));
        return environment(doc, thread, replyId, seen);
      };
      const asked = latestRequest(thread, images, systemPrompt);
      try {
        // The runtime loads when a session first runs, not with the interface.
        const { runResearch } = await import("./research/orchestrator");
        await runResearch({
          session,
          doc: () => transactDocument(doc.id, (d) => ({ doc: d, result: d }), "meta"),
          handles,
          environment: envOf,
          transact: (fn) => transactDocument(doc.id, fn, "content"),
          conversation: history(thread, images),
          request: asked.text,
          images: asked.images,
          facilities: { lean: leanReady, literature: true },
          models,
          settings,
          attribution: { project: doc.projectId, document: doc.id },
          record: (changes) => session.changes.push(...changes) - changes.length,
          leanChecks,
          stopped: () => stopping.current === replyId,
          onRequest: (requestId, active) => track(replyId, requestId, active),
          cancelActive: () => {
            for (const id of inFlight.current.get(replyId) ?? []) void api.cancelChat(id);
          },
          onChange: soon,
          onReply: (text) => {
            content = text;
            soon();
          },
        });
      } catch (err) {
        session.stage = "failed";
        session.stop = { kind: "error", detail: errorMessage(err) };
      }
      publish();
    },
    [systemPrompt, mutateDocument, currentDocId, transactDocument, environment, track],
  );

  const run = useCallback(
    async (doc: Doc, thread: Thread, model: ModelRef, work: Work, effort: string | undefined) => {
      const reply: ThreadMessage = {
        id: newId(),
        role: "assistant",
        content: "",
        mode: thread.messages[thread.messages.length - 1]?.mode ?? "ask",
        model,
        ...(effort ? { effort } : {}),
        ...(work === "auto" ? { agent: { status: "running", steps: [], changes: [] } } : {}),
        createdAt: Date.now(),
      };
      if (work === "seminar" || work === "council") {
        const { settings, leanReady } = researching.current();
        reply.research = newSession({ mode: work, model, effort, limits: limitsFrom(settings), leanReady });
      }
      const context = [...thread.messages].reverse().find((m) => m.role === "user")?.context;
      const requestId = newId();
      busy.current = true;
      setStreaming({ requestId, docId: doc.id, threadId: thread.id, messageId: reply.id });
      mutateDocument(
        doc.id,
        (d) => patchThread(d, thread.id, (t) => ({ ...t, updatedAt: Date.now(), messages: [...t.messages, reply] })),
        "meta",
      );
      const names = sees.current(model) ? threadImages(thread) : [];
      const images = names.length ? await loadAttachmentImages(doc.id, names) : new Map<string, string>();
      if (work !== "manual") {
        stopping.current = null;
        // A version to go back to, whatever the reply does. The first reply on a new document has none.
        try {
          await flushWorkspace();
          await api.snapshotDocument(doc.id, reply.research ? (work === "council" ? "Before a Council session" : "Before a seminar") : "Before an Auto reply");
        } catch {
          // Undo still takes back what the reply changes.
        }
        if (reply.research) await runSession(doc, thread, reply.id, reply.research, images);
        else await runAgent(doc, thread, model, effort, reply.id, images);
        busy.current = false;
        setStreaming(null);
        return;
      }
      // Is it known? The model writes the searches, Theoremis runs them on arXiv and Crossref,
      // and the reply reads the results.
      let literature: Literature | undefined;
      if (reply.mode === "literature") {
        const found: Literature = { status: "searching", queries: [], papers: [] };
        literature = found;
        const show = () => mutateDocument(doc.id, (d) => patchMessage(d, thread.id, reply.id, { literature: { ...found, papers: [...found.papers] } }), "meta");
        show();
        try {
          let said = "";
          await inference.infer({
            model,
            effort,
            messages: buildQueryMessages(doc, thread),
            attribution: { role: "literature-researcher", mode: "manual", project: doc.projectId, document: doc.id, session: reply.id },
            onRequest: (id, active) => track(reply.id, id, active),
            stopped: () => stopping.current === reply.id,
            onRetry: () => (said = ""),
            onEvent: (event) => {
              if (event.type === "delta") said += event.text;
            },
          });
          found.queries = readQueries(said);
          if (!found.queries.length) found.queries = [plainQuery(thread)];
          show();
          const seen = new Set<string>();
          const unavailable = new Set<string>();
          for (const query of found.queries) {
            if (stopping.current === reply.id) break;
            const result = await api.searchLiterature(query);
            for (const paper of result.papers) {
              if (seen.has(paper.id)) continue;
              seen.add(paper.id);
              found.papers.push(paper);
            }
            for (const name of result.unavailable) unavailable.add(name);
          }
          found.papers = found.papers.slice(0, MAX_SOURCES);
          found.unavailable = [...unavailable];
          found.status = "done";
        } catch (err) {
          found.status = "failed";
          found.error = errorMessage(err);
        }
        show();
        if (stopping.current === reply.id) {
          busy.current = false;
          setStreaming(null);
          return;
        }
      }
      const messages = buildMessages(doc, thread, instructionsFor(systemPrompt, effort), images, literature);

      let content = "";
      let reasoning = "";
      const asked = performance.now();
      let reasoned = 0;
      let frame = 0;
      const flush = () => {
        frame = 0;
        mutateDocument(doc.id, (d) =>
          patchMessage(d, thread.id, reply.id, { content, reasoning: reasoning || undefined, thoughtSeconds: reasoned ? seconds(reasoned - asked) : undefined }),
        );
      };
      let error: string | undefined;
      try {
        await inference.infer({
          model,
          effort,
          messages,
          attribution: { role: "generalist", mode: "manual", project: doc.projectId, document: doc.id, session: reply.id },
          onRequest: (id, active) => track(reply.id, id, active),
          stopped: () => stopping.current === reply.id,
          onRetry: () => {
            content = "";
            reasoning = "";
          },
          onEvent: (event) => {
            if (event.type === "delta") content += event.text;
            else if (event.type === "reasoning") {
              reasoning += event.text;
              reasoned = performance.now();
            }
            // Only the open document re-renders while streaming; others are written at the end.
            if (!frame && currentDocId() === doc.id) frame = requestAnimationFrame(flush);
          },
        });
      } catch (err) {
        error = errorMessage(err);
      }
      if (frame) cancelAnimationFrame(frame);

      const proposed = content && context?.blockId ? splitProposals(content).revision : null;
      mutateDocument(doc.id, (d) =>
        patchMessage(d, thread.id, reply.id, {
          content,
          reasoning: reasoning || undefined,
          thoughtSeconds: reasoned ? seconds(reasoned - asked) : undefined,
          error,
          revision:
            proposed && context?.blockId && d.blocks.some((b) => b.id === context.blockId)
              ? { blockId: context.blockId, text: proposed, state: "pending" }
              : undefined,
        }),
      );
      busy.current = false;
      setStreaming(null);
    },
    [mutateDocument, currentDocId, systemPrompt, runAgent, runSession, flushWorkspace, track],
  );

  /** Asks in `mode` about `context`, in the document's active thread (or a new one). */
  const send = useCallback(
    (
      docId: string,
      model: ModelRef,
      mode: Mode,
      text: string,
      context: Context | null,
      newThread = false,
      attachments: Attachment[] = [],
      work: Work = "manual",
      effort?: string,
    ) => {
      if (busy.current) return;
      const content = text.trim() || DEFAULT_REQUESTS[mode];
      if (!content && !context && !attachments.length) return;
      const out: { doc?: Doc; thread?: Thread } = {};
      updateDoc((d) => {
        if (d.id !== docId) return d;
        const existing = newThread ? undefined : d.threads.find((t) => t.id === d.activeThreadId);
        const base = existing ?? createThread();
        const message: ThreadMessage = {
          id: newId(),
          role: "user",
          content,
          mode,
          ...(context ? { context } : {}),
          ...(attachments.length ? { attachments } : {}),
          createdAt: Date.now(),
        };
        const title =
          base.messages.length > 0
            ? base.title
            : context
              ? `${THREAD_VERBS[mode]} ${context.label}`
              : deriveTitle(content, 48) || (attachments[0] ? `About ${attachments[0].name}` : "New thread");
        const thread: Thread = { ...base, title, updatedAt: Date.now(), messages: [...base.messages, message] };
        out.thread = thread;
        out.doc = {
          ...d,
          activeThreadId: thread.id,
          threads: existing ? d.threads.map((t) => (t.id === thread.id ? thread : t)) : [...d.threads, thread],
        };
        return out.doc;
      }, "meta");
      if (out.doc && out.thread) void run(out.doc, out.thread, model, work, effort);
    },
    [run, updateDoc],
  );

  /** Replaces the last reply in a thread with a fresh one. */
  const retry = useCallback(
    (threadId: string, model: ModelRef, work: Work = "manual", effort?: string) => {
      if (busy.current) return;
      const out: { doc?: Doc; thread?: Thread } = {};
      updateDoc((d) => {
        const thread = d.threads.find((t) => t.id === threadId);
        if (!thread) return d;
        const messages = [...thread.messages];
        while (messages.length && messages[messages.length - 1].role === "assistant") messages.pop();
        if (!messages.length) return d;
        out.thread = { ...thread, messages };
        out.doc = patchThread(d, threadId, () => out.thread!);
        return out.doc;
      }, "meta");
      if (out.doc && out.thread) void run(out.doc, out.thread, model, work, effort);
    },
    [run, updateDoc],
  );

  const stop = useCallback(() => {
    if (!streaming) return;
    stopping.current = streaming.messageId;
    void api.cancelChat(streaming.requestId);
    for (const id of inFlight.current.get(streaming.messageId) ?? []) void api.cancelChat(id);
  }, [streaming]);

  /** Takes back every change an Auto or Seminar reply made. */
  const undoAgent = useCallback(
    (threadId: string, messageId: string) =>
      updateDoc((d) => {
        const message = findMessage(d, threadId, messageId);
        const agent = message?.agent;
        if (agent && !agent.undone && agent.status !== "running" && agent.changes.length) {
          return patchMessage(undoRun(d, agent), threadId, messageId, { agent: { ...agent, undone: true } });
        }
        const seminar = message?.seminar;
        const settled = seminar && ["done", "stopped", "failed"].includes(seminar.status);
        if (seminar && settled && !seminar.undone && seminar.changes.length) {
          return patchMessage(undoRun(d, seminar), threadId, messageId, { seminar: { ...seminar, undone: true } });
        }
        const session = message?.research;
        const running = streaming?.messageId === messageId;
        if (session && !running && !session.undone && session.changes.length) {
          return patchMessage(undoRun(d, session), threadId, messageId, { research: { ...session, undone: true } });
        }
        return d;
      }),
    [updateDoc, streaming],
  );

  /**
   * Continues a research session that stopped (by the person, a budget, the provider or a
   * restart) in place: what was interrupted is queued again, with a fresh run budget, and the
   * reply is rewritten when it ends.
   */
  const continueResearch = useCallback(
    async (docId: string, threadId: string, messageId: string) => {
      if (busy.current) return;
      const doc = await transactDocument(docId, (d) => ({ doc: d, result: d }), "meta");
      const thread = doc.threads.find((t) => t.id === threadId);
      const message = findMessage(doc, threadId, messageId);
      if (!thread || !message?.research || message.research.undone) return;
      const session = revive(message.research);
      const { settings } = researching.current();
      session.runs += 1;
      session.limits = limitsFrom(settings);
      session.stage = "investigating";
      session.finishedAt = undefined;
      busy.current = true;
      stopping.current = null;
      setStreaming({ requestId: newId(), docId, threadId, messageId });
      try {
        await flushWorkspace();
        await api.snapshotDocument(docId, "Before continuing a session");
      } catch {
        // Undo still takes back what the session changes.
      }
      const upTo = thread.messages.findIndex((m) => m.id === messageId);
      const earlier = { ...thread, messages: thread.messages.slice(0, upTo) };
      const model = message.model && researching.current().models.some((m) => m.provider === message.model!.provider && m.id === message.model!.model) ? message.model : session.model;
      const names = sees.current(model) ? threadImages(earlier) : [];
      const images = names.length ? await loadAttachmentImages(docId, names) : new Map<string, string>();
      await runSession(doc, earlier, messageId, session, images);
      busy.current = false;
      setStreaming(null);
    },
    [transactDocument, flushWorkspace, runSession],
  );

  const acceptRevision = useCallback(
    (threadId: string, messageId: string) =>
      updateDoc((d) => {
        const revision = findMessage(d, threadId, messageId)?.revision;
        const target = revision && d.blocks.find((b) => b.id === revision.blockId);
        if (!revision || !target) return d;
        const withBlock = { ...d, blocks: d.blocks.map((b) => (b.id === target.id ? { ...b, source: revision.text } : b)) };
        return patchMessage(withBlock, threadId, messageId, {
          revision: { ...revision, state: "accepted", previous: target.source },
        });
      }),
    [updateDoc],
  );

  const rejectRevision = useCallback(
    (threadId: string, messageId: string) =>
      updateDoc((d) => {
        const revision = findMessage(d, threadId, messageId)?.revision;
        return revision ? patchMessage(d, threadId, messageId, { revision: { ...revision, state: "rejected" } }) : d;
      }, "meta"),
    [updateDoc],
  );

  const undoRevision = useCallback(
    (threadId: string, messageId: string) =>
      updateDoc((d) => {
        const revision = findMessage(d, threadId, messageId)?.revision;
        if (!revision) return d;
        const restored =
          revision.state === "accepted" && revision.previous !== undefined
            ? {
                ...d,
                blocks: d.blocks.map((b) => (b.id === revision.blockId ? { ...b, source: revision.previous! } : b)),
              }
            : d;
        return patchMessage(restored, threadId, messageId, {
          revision: { blockId: revision.blockId, text: revision.text, state: "pending" },
        });
      }),
    [updateDoc],
  );

  /** Puts a reply into the document as a suggestion block, right after what it was about. */
  const insertSuggestion = useCallback(
    (threadId: string, messageId: string) =>
      updateDoc((d) => {
        const message = findMessage(d, threadId, messageId);
        if (!message?.content.trim()) return d;
        const thread = d.threads.find((t) => t.id === threadId);
        const question = [...(thread?.messages ?? [])]
          .slice(0, thread?.messages.findIndex((m) => m.id === messageId))
          .reverse()
          .find((m) => m.role === "user");
        const block: Block = {
          id: newId(),
          source: (() => {
            const parts = splitProposals(message.content);
            return parts.addition ?? parts.revision ?? message.content.trim();
          })(),
          suggestion: { threadId, messageId },
        };
        const anchor = question?.context?.blockId ? d.blocks.findIndex((b) => b.id === question.context!.blockId) : -1;
        const blocks = [...d.blocks];
        blocks.splice(anchor >= 0 ? anchor + 1 : blocks.length, 0, block);
        return patchMessage({ ...d, blocks }, threadId, messageId, { insertedBlockId: block.id });
      }),
    [updateDoc],
  );

  /** Keeps Lean's verdict with the reply it checked, replacing any earlier check of the same code. */
  const recordLeanCheck = useCallback(
    (threadId: string, messageId: string, check: StoredLeanCheck) =>
      updateDoc((d) => {
        const message = findMessage(d, threadId, messageId);
        if (!message) return d;
        const leanChecks = [...(message.leanChecks ?? []).filter((c) => c.code !== check.code), check];
        return patchMessage(d, threadId, messageId, { leanChecks });
      }, "meta"),
    [updateDoc],
  );

  return {
    streaming,
    send,
    recordLeanCheck,
    retry,
    stop,
    undoAgent,
    continueResearch,
    acceptRevision,
    rejectRevision,
    undoRevision,
    insertSuggestion,
  };
}

export type CollaboratorApi = ReturnType<typeof useCollaborator>;
