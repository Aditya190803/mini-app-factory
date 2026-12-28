import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Id } from '@/convex/_generated/dataModel';

const convex = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));

vi.mock('@/lib/convex-server', () => ({
  getAuthedConvexClient: vi.fn(async () => convex),
}));

import {
  appendProjectMessage,
  cancelProjectRun,
  createProjectRun,
  createRunEventWriter,
  finishProjectRun,
  watchRunCancellation,
} from '@/lib/project-runs';

const projectId = 'proj-1' as Id<'projects'>;
const runId = 'run-1' as Id<'generationRuns'>;

beforeEach(() => {
  convex.query.mockReset();
  convex.mutation.mockReset();
});

describe('project runs', () => {
  test('refuses to start or cancel a run for a project the caller cannot see', async () => {
    convex.query.mockResolvedValue(null);
    await expect(createProjectRun('missing', 'build', 'go')).rejects.toThrow('Project not found');
    await expect(cancelProjectRun('missing', runId)).rejects.toThrow('Project not found');
    expect(convex.mutation).not.toHaveBeenCalled();
  });

  test('creates, cancels, and finishes a run on the resolved project', async () => {
    convex.query.mockResolvedValue({ _id: projectId });
    convex.mutation.mockResolvedValueOnce(runId);
    await expect(createProjectRun('demo', 'initial', 'build it')).resolves.toEqual({ runId, projectId });

    await cancelProjectRun('demo', runId);
    expect(convex.mutation).toHaveBeenCalledWith(expect.anything(), { projectId, runId });

    await finishProjectRun({
      projectId,
      runId,
      status: 'failed',
      errorCode: 'AI_ERROR',
      errorMessage: 'nope',
      usage: { inputTokens: 3, outputTokens: 4, calls: 1, model: 'm' },
    });
    expect(convex.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
      status: 'failed',
      inputTokens: 3,
      outputTokens: 4,
      model: 'm',
    });
    expect(convex.mutation.mock.calls.at(-1)?.[1]).not.toHaveProperty('calls');

    await appendProjectMessage('demo', 'user', 'hello');
    expect(convex.mutation.mock.calls.at(-1)?.[1]).toMatchObject({ role: 'user', content: 'hello', status: 'completed' });
  });

  test('batches events in order, flushes on a timer, and keeps going when a batch fails', async () => {
    vi.useFakeTimers();
    convex.mutation.mockRejectedValueOnce(new Error('convex down')).mockResolvedValue(undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const writer = createRunEventWriter(projectId, runId, 'build');
    writer.write('progress', 'one');
    writer.write('progress', 'two');
    expect(convex.mutation).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_200);
    await writer.flush();
    expect(convex.mutation).toHaveBeenCalledTimes(1);
    expect(convex.mutation.mock.calls[0]?.[1].events.map((event: { message: string }) => event.message)).toEqual(['one', 'two']);
    expect(error).toHaveBeenCalled();

    writer.write('progress', 'three');
    await writer.flush();
    expect(convex.mutation.mock.calls[1]?.[1].events.map((event: { message: string }) => event.message)).toEqual(['three']);
    error.mockRestore();
    vi.useRealTimers();
  });

  test('flushes a terminal event without waiting for the interval', async () => {
    vi.useFakeTimers();
    convex.mutation.mockResolvedValue(undefined);
    const writer = createRunEventWriter(projectId, runId, 'build');
    writer.write('progress', 'one');
    writer.write('completed', 'done');
    await writer.flush();
    expect(convex.mutation).toHaveBeenCalledTimes(1);
    expect(convex.mutation.mock.calls[0]?.[1].events.map((event: { type: string }) => event.type)).toEqual(['progress', 'completed']);
    vi.useRealTimers();
  });

  test('aborts the model call when another request cancels the run', async () => {
    vi.useFakeTimers();
    convex.query.mockResolvedValue('cancelled');
    const controller = new AbortController();
    const stop = watchRunCancellation(projectId, runId, controller, 20);
    await vi.advanceTimersByTimeAsync(20);
    expect(controller.signal.aborted).toBe(true);
    stop();

    convex.query.mockResolvedValue('running');
    const still = new AbortController();
    const stopStill = watchRunCancellation(projectId, runId, still, 20);
    await vi.advanceTimersByTimeAsync(20);
    expect(still.signal.aborted).toBe(false);
    stopStill();
    vi.useRealTimers();
  });
});
