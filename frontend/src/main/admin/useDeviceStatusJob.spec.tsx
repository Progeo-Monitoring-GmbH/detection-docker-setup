// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axiosConfig from '../../axiosConfig';
import useDeviceStatusJob, {
  DEVICE_STATUS_URL,
  POLL_MS,
  progressPercent,
  type DeviceStatusJob,
} from './useDeviceStatusJob';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const JOB_ID = 'a'.repeat(32);

const job = (fields: Partial<DeviceStatusJob>): DeviceStatusJob => ({
  job_id: JOB_ID,
  status: 'running',
  progress: null,
  result: null,
  error: null,
  ...fields,
});

const row = {
  device: { id: 7, raw_hash: '9301-01', type: 'smartbox' },
  model: 'smartex dm',
  location: { id: 3, project_id: 9301, name: 'Testhalle Nord' },
  ip: '192.168.10.7',
  online: true,
  last_alarm: null,
};

let container: HTMLDivElement;
let root: Root;
const hook = {} as { state: ReturnType<typeof useDeviceStatusJob> };
let errors: unknown[];

const Harness = () => {
  const state = useDeviceStatusJob({} as never, (error) => errors.push(error));
  useEffect(() => {
    hook.state = state;
  });
  return null;
};

/** perform_get answering the given jobs in turn (the last one repeated). */
const answerPolls = (...jobs: DeviceStatusJob[]) => {
  let call = 0;
  return vi
    .spyOn(axiosConfig, 'perform_get')
    .mockImplementation(async (_auth, url, onSuccess) => {
      expect(url).toBe(`${DEVICE_STATUS_URL}${JOB_ID}/`);
      onSuccess({ data: { job: jobs[Math.min(call, jobs.length - 1)] } });
      call += 1;
    });
};

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  root = createRoot(container);
  errors = [];
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const startJob = () => {
  const post = vi
    .spyOn(axiosConfig, 'perform_post')
    .mockImplementation(async (_auth, url, _data, onSuccess) => {
      expect(url).toBe(DEVICE_STATUS_URL);
      onSuccess({ data: { job_id: JOB_ID, status: 'queued', reused: false } });
    });
  act(() => {
    void hook.state.start();
  });
  return post;
};

describe('useDeviceStatusJob', () => {
  it('starts the job and polls every 2 s until it is done', () => {
    const reading = job({
      progress: {
        stage: 'reading',
        databases: 4,
        databases_read: 2,
        devices: 30,
        to_ping: 0,
        pinged: 0,
      },
    });
    const done = job({
      status: 'done',
      result: { devices: [row], databases: 4, ping_limit_reached: false },
    });
    const get = answerPolls(reading, done);
    const post = startJob();

    expect(post).toHaveBeenCalledTimes(1);
    expect(hook.state.job?.status).toBe('queued');
    expect(hook.state.running).toBe(true);
    expect(get).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(POLL_MS));
    expect(hook.state.job?.progress?.databases_read).toBe(2);
    expect(hook.state.percent).toBe(25);

    act(() => vi.advanceTimersByTime(POLL_MS));
    expect(hook.state.job?.result?.devices).toEqual([row]);
    expect(hook.state.running).toBe(false);
    expect(hook.state.percent).toBe(100);

    // Done: no more polls.
    act(() => vi.advanceTimersByTime(POLL_MS * 5));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('stops on a job that is gone, keeps polling after other errors', () => {
    let status = 500;
    const get = vi
      .spyOn(axiosConfig, 'perform_get')
      .mockImplementation(async (_auth, _url, _onSuccess, onError) => {
        onError?.({ response: { status } });
      });
    startJob();

    act(() => vi.advanceTimersByTime(POLL_MS));
    expect(hook.state.running).toBe(true);
    expect(errors).toEqual([]);

    status = 404;
    act(() => vi.advanceTimersByTime(POLL_MS));
    expect(hook.state.job?.status).toBe('failed');
    expect(errors).toHaveLength(1);

    act(() => vi.advanceTimersByTime(POLL_MS * 3));
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe('progressPercent', () => {
  it('counts reading as the first half and pinging as the second', () => {
    expect(progressPercent(null)).toBe(0);
    expect(progressPercent(job({ status: 'queued' }))).toBe(0);
    expect(
      progressPercent(
        job({
          progress: {
            stage: 'reading',
            databases: 10,
            databases_read: 10,
            devices: 80,
            to_ping: 0,
            pinged: 0,
          },
        }),
      ),
    ).toBe(50);
    expect(
      progressPercent(
        job({
          progress: {
            stage: 'pinging',
            databases: 10,
            databases_read: 10,
            devices: 80,
            to_ping: 40,
            pinged: 10,
          },
        }),
      ),
    ).toBe(63);
    // Nothing to ping: that half is complete.
    expect(
      progressPercent(
        job({
          progress: {
            stage: 'pinging',
            databases: 1,
            databases_read: 1,
            devices: 2,
            to_ping: 0,
            pinged: 0,
          },
        }),
      ),
    ).toBe(100);
    expect(progressPercent(job({ status: 'failed' }))).toBe(100);
  });
});
