import 'server-only';

import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import type { AIUsage } from '@/lib/ai-usage';
import { getAuthedConvexClient } from '@/lib/convex-server';


async function resolveProject(projectName: string) {
  const convex = await getAuthedConvexClient();
  const project = await convex.query(api.projects.getProject, { projectName });
  if (!project) throw new Error('Project not found');
  return { convex, project };
}

export async function createProjectRun(
  projectName: string,
  kind: 'initial' | 'build' | 'discuss' | 'repair',
  prompt: string,
  knownProjectId?: Id<'projects'>,
) {
  const convex = await getAuthedConvexClient();
  const projectId = knownProjectId ?? (await resolveProject(projectName)).project._id;
  const runId = await convex.mutation(api.conversations.createRun, { projectId, kind, prompt });
  return { runId, projectId };
}

type RunEventInput = {
  type: string;
  message: string;
  path?: string;
  detailsJson?: string;
};

export async function appendProjectRunEvent(params: {
  projectId: Id<'projects'>;
  runId: Id<'generationRuns'>;
  type: string;
  message: string;
  path?: string;
  detailsJson?: string;
}) {
  const convex = await getAuthedConvexClient();
  await convex.mutation(api.conversations.appendRunEvent, params);
}

const RUN_EVENT_BATCH = 25;

export async function appendProjectRunEvents(params: {
  projectId: Id<'projects'>;
  runId: Id<'generationRuns'>;
  events: RunEventInput[];
}) {
  if (params.events.length === 0) return;
  const convex = await getAuthedConvexClient();
  for (let index = 0; index < params.events.length; index += RUN_EVENT_BATCH) {
    await convex.mutation(api.conversations.appendRunEvents, {
      projectId: params.projectId,
      runId: params.runId,
      events: params.events.slice(index, index + RUN_EVENT_BATCH),
    });
  }
}

const RUN_EVENT_FLUSH_MS = 1_200;
const TERMINAL_RUN_EVENTS = new Set(['completed', 'failed', 'cancelled', 'error']);

/**
 * Buffers run events and flushes them in order. A flush goes out about once a second, on a
 * terminal event, and when the caller awaits `flush` before finishing the run. One batch is one
 * Convex mutation, so a build no longer pays a round trip per progress line. A failed batch is
 * logged and does not stop later batches.
 */
export function createRunEventWriter(projectId: Id<'projects'>, runId: Id<'generationRuns'>, label: string) {
  const buffer: RunEventInput[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let tail: Promise<void> = Promise.resolve();

  const flushNow = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (buffer.length === 0) return tail;
    const events = buffer.splice(0, buffer.length);
    tail = tail
      .then(() => appendProjectRunEvents({ projectId, runId, events }))
      .catch((error) => console.error(`[${label}] failed to persist run event:`, error));
    return tail;
  };

  const write = (type: string, message: string, path?: string, detailsJson?: string) => {
    buffer.push({
      type,
      message,
      ...(path !== undefined ? { path } : {}),
      ...(detailsJson !== undefined ? { detailsJson } : {}),
    });
    if (TERMINAL_RUN_EVENTS.has(type)) {
      void flushNow();
      return;
    }
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        void flushNow();
      }, RUN_EVENT_FLUSH_MS);
    }
  };

  return { write, flush: () => flushNow() };
}

export async function finishProjectRun(params: {
  projectId: Id<'projects'>;
  runId: Id<'generationRuns'>;
  status: 'completed' | 'failed' | 'cancelled';
  errorCode?: string;
  errorMessage?: string;
  usage?: AIUsage;
}) {
  const convex = await getAuthedConvexClient();
  const { usage, ...rest } = params;
  await convex.mutation(api.conversations.finishRun, {
    ...rest,
    ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, model: usage.model } : {}),
  });
}

export async function appendProjectMessage(
  projectName: string,
  role: 'user' | 'assistant' | 'system',
  content: string,
  status: 'completed' | 'failed' = 'completed',
  detailsJson?: string,
  knownProjectId?: Id<'projects'>,
) {
  const convex = await getAuthedConvexClient();
  const projectId = knownProjectId ?? (await resolveProject(projectName)).project._id;
  return convex.mutation(api.conversations.appendMessage, { projectId, role, content, status, detailsJson });
}

export async function cancelProjectRun(projectName: string, runId: Id<'generationRuns'>) {
  const { convex, project } = await resolveProject(projectName);
  await convex.mutation(api.conversations.cancelRun, { projectId: project._id, runId });
}

export async function isProjectRunCancelled(projectId: Id<'projects'>, runId: Id<'generationRuns'>) {
  const convex = await getAuthedConvexClient();
  return await convex.query(api.conversations.getRunStatus, { projectId, runId }) === 'cancelled';
}

/**
 * Abort `controller` when the run is cancelled from another request (the Stop button). Model calls
 * receive the controller's signal, so cancelling now stops the in-flight call and its billing
 * instead of waiting for it to finish. Returns a function that stops watching.
 */
export function watchRunCancellation(
  projectId: Id<'projects'>,
  runId: Id<'generationRuns'>,
  controller: AbortController,
  intervalMs = 3_000
) {
  const timer = setInterval(() => {
    void isProjectRunCancelled(projectId, runId)
      .then((cancelled) => { if (cancelled) controller.abort(); })
      .catch(() => undefined);
  }, intervalMs);
  controller.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  return () => clearInterval(timer);
}

export async function createProjectVersion(
  projectName: string,
  summary: string,
  filesJson: string,
  messageId?: Id<'projectMessages'>,
  knownProjectId?: Id<'projects'>,
) {
  const convex = await getAuthedConvexClient();
  const projectId = knownProjectId ?? (await resolveProject(projectName)).project._id;
  return convex.mutation(api.conversations.createVersion, { projectId, summary, filesJson, messageId });
}
