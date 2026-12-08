// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOCUMENTS,
  MAPPING,
  MEA_DOCS,
  MEA_LISTS,
  MEA_UNITS,
  MPLE,
  OLD_LIST,
  PREVIEW,
  PROJECT_URL,
  RENUMBER,
  ROWS,
  UNITS,
} from './LageplanKlemmliste.fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// DataTable follows the colour scheme; jsdom has no matchMedia.
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList;

type Ok =(response: unknown) => void;
type Job = { job_id: string; status: string; source_name?: string; result: unknown; log: string[]; error: null };

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  download: vi.fn(),
  // The job view's / dropbox's finish callbacks, to end a job by hand.
  finishJob: null as null | ((job: Job) => void),
  finishUpload: null as null | ((result: unknown, job: Job) => void),
  // Per job id - several Klemmlisten from Airtable are followed side by side.
  finishJobs: {} as Record<string, (job: Job) => void>,
}));

vi.mock('../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok) => ok({ data: api.get(url) }),
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: (error: unknown) => void) =>
      api.post(url, body, ok, fail),
  },
}));
vi.mock('../helper', () => ({ downloadResponse: (...args: unknown[]) => api.download(...args) }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));
vi.mock('../components/form/CadUploadDropbox', () => ({
  default: ({ callBackProcessing }: { callBackProcessing: (result: unknown, job: Job) => void }) => {
    api.finishUpload = callBackProcessing;
    return <div data-testid="upload-stub" />;
  },
  CadJobView: ({ jobId, onFinished }: { jobId: string; onFinished: (job: Job) => void }) => {
    api.finishJob = onFinished;
    api.finishJobs[jobId] = onFinished;
    return <div data-testid="job-stub" data-job={jobId} />;
  },
}));

const { default: LageplanKlemmliste, withJob } = await import('./LageplanKlemmliste');

let container: HTMLDivElement;
let root: Root;
const onNamesApplied = vi.fn();

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.download.mockReset();
  onNamesApplied.mockReset();
  api.get.mockImplementation(() => ({ project_found: true, project_url: PROJECT_URL, documents: DOCUMENTS }));
  api.post.mockImplementation((url: string, body: Record<string, unknown>, ok: Ok) => {
    if (url.endsWith('/klemmliste/')) {
      ok({ data: { job_id: 'job-airtable' } });
    } else if (body.dry_run) {
      ok({ data: { result: PREVIEW } });
    } else {
      ok({ data: { result: { ...PREVIEW, updated: 2 }, applied: true } });
    }
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = async (props: Partial<React.ComponentProps<typeof LageplanKlemmliste>> = {}) => {
  await act(async () => {
    root.render(
      <LageplanKlemmliste
        auth={{} as never}
        locationId={7078}
        devices={[]}
        staff
        airtable
        onNamesApplied={onNamesApplied}
        {...props}
      />,
    );
  });
};

const byTestId = (id: string, key?: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`);
/** The table row of a line or a measuring unit - its test id sits on a cell of the data table. */
const rowOf = (id: string, key: string) => byTestId(id, key)!.closest<HTMLElement>('.rdt_TableRow')!;
const cellsOf = (row: HTMLElement) => [...row.querySelectorAll('.rdt_TableCell')];
/** The body of the latest POST. */
const lastPost = () => api.post.mock.calls[api.post.mock.calls.length - 1][1];
const click = (id: string, key?: string) =>
  act(async () => {
    byTestId(id, key)!.click();
  });

/** Types a project number into the field (React sees the input). */
const typeProjectNumber = async (value: string) => {
  const field = byTestId('lageplan-wizard-mea-project-number') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return field;
};
const choose = (id: string, key: string | undefined, value: string) => {
  const select = byTestId(id, key) as HTMLSelectElement;
  return act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
/** Ends the dropbox's upload job with these rows. */
const finishUpload = (rows: unknown[], jobId: string) =>
  act(async () =>
    api.finishUpload!({ rows, warnings: [] }, { job_id: jobId, status: 'done', result: null, log: [], error: null }),
  );

describe('LageplanKlemmliste', () => {
  it("lists the project's MEA documents and downloads one through the backend", async () => {
    await render();

    expect(api.get).toHaveBeenCalledWith('/v1/status/measure_points/airtable_documents/?location_id=7078');
    const names = [...container.querySelectorAll('[data-testid="lageplan-wizard-mea-document"]')].map(
      (row) => row.getAttribute('data-test-key'),
    );
    expect(names).toEqual(['recDwg', 'recRouter', 'recKlemm', 'recModel', 'recLayoutDwg', 'recLayoutPdf']);
    // MEA-Dokumente and Zeichnungen (Verlegplan) - one list each.
    const drawings = byTestId('lageplan-wizard-mea-group', 'drawings')!;
    expect(drawings.textContent).toContain('Zeichnungen (Verlegplan)');
    expect(drawings.querySelectorAll('[data-testid="lageplan-wizard-mea-document"]')).toHaveLength(2);
    // A Verlegplan PDF is no Klemmliste - downloadable, not readable.
    expect(byTestId('lageplan-wizard-mea-read', 'recLayoutPdf')).toBeNull();
    expect(byTestId('lageplan-wizard-mea-download', 'recLayoutPdf')).not.toBeNull();
    // The project opens in Airtable, in a new tab.
    const link = byTestId('lageplan-wizard-mea-airtable-link') as HTMLAnchorElement;
    expect(link.href).toBe(PROJECT_URL);
    expect(link.target).toBe('_blank');
    // Every PDF can be read - a Klemmliste isn't always named so; the plan and the router data can't.
    expect(byTestId('lageplan-wizard-mea-read', 'recDwg')).toBeNull();
    expect(byTestId('lageplan-wizard-mea-read', 'recRouter')).toBeNull();
    expect(byTestId('lageplan-wizard-mea-read', 'recModel')).not.toBeNull();
    // When the record was last changed in Airtable - its creation until it was; nothing without either.
    expect(byTestId('lageplan-wizard-mea-changed', 'recDwg')!.textContent).toMatch(/^changed .*2026/);
    expect(byTestId('lageplan-wizard-mea-changed', 'recRouter')!.textContent).toMatch(/^added .*2026/);
    expect(byTestId('lageplan-wizard-mea-changed', 'recModel')).toBeNull();

    await click('lageplan-wizard-mea-download', 'recDwg');

    expect(api.download.mock.calls[0].slice(1)).toEqual([
      '/v1/status/measure_points/airtable_documents/download/?location_id=7078&document=recDwg',
      'FCX_403018_B.dwg',
    ]);
  });

  it('shows no Airtable documents to non-staff and asks nothing', async () => {
    await render({ staff: false });

    expect(api.get).not.toHaveBeenCalled();
    expect(byTestId('lageplan-wizard-mea-documents')).toBeNull();
    expect(byTestId('upload-stub')).not.toBeNull();
  });

  it('shows no Airtable documents without Airtable configured and asks nothing', async () => {
    await render({ airtable: false });

    expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('airtable_documents'));
    expect(byTestId('lageplan-wizard-mea-documents')).toBeNull();
    expect(byTestId('upload-stub')).not.toBeNull();
  });
});

describe('LageplanKlemmliste - another project number', () => {
  it("reads the documents of another project number - a merged project's source", async () => {
    await render();
    expect((byTestId('lageplan-wizard-mea-project-number') as HTMLInputElement).placeholder).toBe('7078');

    const field = await typeProjectNumber('51a80');
    // Digits only.
    expect(field.value).toBe('5180');
    await click('lageplan-wizard-mea-project-load');

    expect(api.get).toHaveBeenLastCalledWith(
      '/v1/status/measure_points/airtable_documents/?location_id=7078&project_number=5180',
    );
    // Download and reading name the same project; the names still go onto location 7078.
    await click('lageplan-wizard-mea-download', 'recDwg');
    expect(api.download.mock.calls[0][1]).toBe(
      '/v1/status/measure_points/airtable_documents/download/?location_id=7078&document=recDwg&project_number=5180',
    );
    await click('lageplan-wizard-mea-read', 'recKlemm');
    expect(api.post.mock.calls[0][1]).toEqual({ location_id: 7078, documents: ['recKlemm'], project_number: '5180' });

    // Back to the location's own project.
    await click('lageplan-wizard-mea-project-own');
    expect(api.get).toHaveBeenLastCalledWith('/v1/status/measure_points/airtable_documents/?location_id=7078');
    expect(byTestId('lageplan-wizard-mea-project-own')).toBeNull();
  });

  it('names the other project number when Airtable has no such project', async () => {
    await render();
    api.get.mockImplementation(() => ({ project_found: false, project_url: null, documents: [] }));
    await typeProjectNumber('9999');
    await click('lageplan-wizard-mea-project-load');

    expect(byTestId('lageplan-wizard-mea-no-project')!.textContent).toBe('No Airtable project with the number 9999.');
  });
});

describe('LageplanKlemmliste - reading a Klemmliste', () => {
  it('reads the Klemmliste from Airtable, previews and applies the names', async () => {
    await render();

    await click('lageplan-wizard-mea-read', 'recKlemm');
    expect(api.post.mock.calls[0].slice(0, 2)).toEqual([
      '/v1/status/measure_points/klemmliste/',
      { location_id: 7078, documents: ['recKlemm'] },
    ]);
    expect(byTestId('job-stub')!.dataset.job).toBe('job-airtable');

    await act(async () =>
      api.finishJob!({ job_id: 'job-airtable', status: 'done', source_name: 'Klemmliste.pdf',
        result: { rows: ROWS, warnings: ['Page 1: one twice'] }, log: [], error: null }),
    );

    const dry = api.post.mock.calls[1];
    expect(dry[0]).toBe('/v1/status/measure_points/klemmliste/apply/');
    expect(dry[1]).toEqual({
      location_id: 7078, job_ids: ['job-airtable'], device_id: null, strategy: 'points', dry_run: true,
    });
    const states = [...container.querySelectorAll('[data-testid="lageplan-wizard-klemmliste-line"]')].map(
      (cell) => [
        cell.getAttribute('data-test-key'),
        cell.closest('.rdt_TableRow')!.className.replace(/.*lageplan-klemmliste-line--(\w+).*/, '$1'),
      ],
    );
    expect(states).toEqual([['1', 'change'], ['2', 'same'], ['17', 'missing']]);
    expect(byTestId('lageplan-wizard-klemmliste-warnings')!.textContent).toContain('one twice');
    expect(byTestId('lageplan-wizard-klemmliste-unnamed')!.textContent).toContain('3');
    // A missing position keeps its MUX / PIN - and the numbering mismatch is explained.
    const missing = rowOf('lageplan-wizard-klemmliste-line', '17');
    expect(cellsOf(missing)[1].textContent).toBe('2 / 1');
    const mismatch = byTestId('lageplan-wizard-klemmliste-mismatch')!.textContent;
    expect(mismatch).toContain('numbered 1–104');
    expect(mismatch).toContain('numbered by their plan label');
    expect(byTestId('lageplan-wizard-klemmliste-apply')!.textContent).toContain('Apply 1 change(s)');

    await click('lageplan-wizard-klemmliste-apply');

    expect(api.post.mock.calls[2][1]).toMatchObject({ job_ids: ['job-airtable'], dry_run: false });
    expect(onNamesApplied).toHaveBeenCalledTimes(1);
    expect((byTestId('lageplan-wizard-klemmliste-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('previews again for another device of the location', async () => {
    await render({ devices: [{ id: 5, label: 'Controller A' }, { id: 6, label: 'Controller B', first_sensor_order: 26 }] });

    await finishUpload(ROWS, 'job-upload');
    await choose('lageplan-wizard-klemmliste-device', undefined, '6');

    const last = api.post.mock.calls[api.post.mock.calls.length - 1];
    expect(last[1]).toEqual({
      location_id: 7078, job_ids: ['job-upload'], device_id: 6, strategy: 'points', dry_run: true,
    });
  });
});

// The MEA Klemmlisten are read in one job each; every preview names the units of the lists read so far.
const mockMeaApi = () => {
  api.get.mockImplementation(() => ({ project_found: true, project_url: PROJECT_URL,
    documents: [MEA_DOCS[1], OLD_LIST, MEA_DOCS[0], MEA_DOCS[2]] }));
  api.post.mockImplementation((url: string, body: Record<string, unknown>, ok: Ok) => {
    if (url.endsWith('/klemmliste/')) {
      ok({ data: { jobs: MEA_DOCS.map((doc, index) => ({ job_id: `job-${index + 1}`, source_name: doc.name })) } });
    } else {
      const ids = body.job_ids as string[];
      ok({ data: { result: { ...PREVIEW, units: MEA_UNITS.slice(0, ids.length), lists: MEA_LISTS.slice(0, ids.length),
        device_assignments: [{ sensor_order: 2, device_id: 11, points: 1 }], updated: 1, devices_assigned: 1 } } });
    }
  });
};
// Ticks the three MEA lists (and the old one on and off again), then reads them.
const tickAndReadMeaLists = async () => {
  await click('lageplan-wizard-mea-select', 'recMea1');
  await click('lageplan-wizard-mea-select', 'recMx');
  await click('lageplan-wizard-mea-select', 'recMea2');
  await click('lageplan-wizard-mea-select', 'recMea3');
  await click('lageplan-wizard-mea-select', 'recMx');
  expect(byTestId('lageplan-wizard-mea-read-selected')!.textContent).toContain('Read 3 selected');
  await click('lageplan-wizard-mea-read-selected');
};
// They finish one after another.
const finishMeaJobs = async () => {
  for (const [index, doc] of MEA_DOCS.entries()) {
    await act(async () =>
      api.finishJobs[`job-${index + 1}`]({ job_id: `job-${index + 1}`, status: 'done', source_name: doc.name,
        result: { rows: ROWS.slice(0, 2), warnings: [] }, log: [], error: null }),
    );
  }
};

describe('LageplanKlemmliste - several Klemmlisten', () => {
  it('reads the Klemmlisten ticked by hand together and applies them as one measuring unit each', async () => {
    mockMeaApi();
    await render({ devices: [11, 12, 13].map((id) => ({ id, label: 'smartex mx', first_sensor_order: 1 })) });

    // Nothing ticked: nothing to read together. Ticked by hand - one Klemmliste per measuring unit.
    expect(byTestId('lageplan-wizard-mea-read-selected')).toBeNull();
    expect(byTestId('lageplan-wizard-mea-select', 'recDwg')).toBeNull();
    await tickAndReadMeaLists();
    // Each in its own job, in the order of the documents - the backend sorts them by their MEA number.
    expect(api.post.mock.calls[0][1]).toEqual({ location_id: 7078, documents: ['recMea2', 'recMea1', 'recMea3'] });
    expect(byTestId('lageplan-wizard-mea-read-selected')).toBeNull();
    expect((byTestId('lageplan-wizard-mea-select', 'recMea1') as HTMLInputElement).checked).toBe(false);
    expect([...container.querySelectorAll('[data-testid="job-stub"]')].map((job) => (job as HTMLElement).dataset.job))
      .toEqual(['job-1', 'job-2', 'job-3']);

    // Each adds its list, none replaces another.
    await finishMeaJobs();

    const previews = api.post.mock.calls.filter(([url]) => url.endsWith('/apply/'));
    expect(previews.map(([, body]) => body.job_ids)).toEqual([['job-1'], ['job-1', 'job-2'], ['job-1', 'job-2', 'job-3']]);
    const chips = [...container.querySelectorAll('[data-testid="lageplan-wizard-klemmliste-list"]')];
    expect(chips.map((chip) => chip.getAttribute('data-test-key'))).toEqual(MEA_DOCS.map((doc) => doc.name));
    expect(byTestId('lageplan-wizard-klemmliste-result')!.textContent).toContain('6 sensor name(s) from');
    // One device per list - no single device to pick for all of them.
    expect(byTestId('lageplan-wizard-klemmliste-device')).toBeNull();
    expect(byTestId('lageplan-wizard-klemmliste-units-note')!.textContent).toContain('3 Klemmlisten, one measuring unit');
    expect(byTestId('lageplan-wizard-klemmliste-unit', 'MEA 3')).not.toBeNull();
    expect(byTestId('lageplan-wizard-klemmliste-device-assignments')!.textContent).toContain('1 sensor(s) named right');
    // A name change and a device to assign.
    expect(byTestId('lageplan-wizard-klemmliste-apply')!.textContent).toContain('Apply 2 change(s)');

    // Another device for MEA 2: the request names it for that list, the others keep theirs.
    await choose('lageplan-wizard-klemmliste-unit-device', 'MEA 2', '13');
    expect(lastPost()).toMatchObject({
      job_ids: ['job-1', 'job-2', 'job-3'], unit_devices: { 'MEA 1': 11, 'MEA 2': 13, 'MEA 3': 13 }, dry_run: true,
    });

    await click('lageplan-wizard-klemmliste-apply');
    expect(lastPost()).toMatchObject({ job_ids: ['job-1', 'job-2', 'job-3'], dry_run: false });
    expect(onNamesApplied).toHaveBeenCalledTimes(1);

    // A list taken out again: the others are previewed alone.
    await click('lageplan-wizard-klemmliste-list-remove', 'Klemmliste_MEA2_7011.pdf');
    expect(lastPost()).toMatchObject({ job_ids: ['job-1', 'job-3'], dry_run: true });
    expect(container.querySelectorAll('[data-testid="lageplan-wizard-klemmliste-list"]')).toHaveLength(2);
  });

  it('a list read again replaces the one of its name', () => {
    const job = (id: string, name: string) => ({ id, name, rows: [], warnings: [] });
    expect(withJob([job('a', 'MEA1.pdf'), job('b', 'MEA2.pdf')], job('c', 'MEA1.pdf')).map((entry) => entry.id))
      .toEqual(['b', 'c']);
  });
});

describe('LageplanKlemmliste - sensor mapping', () => {
  it('takes the suggested sensor mapping once the location has measurements', async () => {
    api.post.mockImplementation((url: string, body: Record<string, unknown>, ok: Ok) => {
      if (url.endsWith('/klemmliste/')) {
        ok({ data: { job_id: 'job-map' } });
      } else if (body.strategy === 'map') {
        ok({ data: { result: body.dry_run ? MAPPING : { ...MAPPING, updated: 1 }, applied: !body.dry_run } });
      } else {
        ok({ data: { result: { ...PREVIEW, strategy: 'points', suggested_strategy: 'map' } } });
      }
    });
    await render();
    await click('lageplan-wizard-mea-read', 'recKlemm');
    await act(async () =>
      api.finishJob!({ job_id: 'job-map', status: 'done', source_name: 'k.pdf', result: { rows: ROWS, warnings: [] },
        log: [], error: null }),
    );

    // Asked as "points" first, then again with the suggestion.
    expect(api.post.mock.calls.slice(1).map((call) => (call[1] as { strategy: string }).strategy)).toEqual(['points', 'map']);
    expect((byTestId('lageplan-wizard-klemmliste-strategy-map') as HTMLInputElement).checked).toBe(true);
    expect(byTestId('lageplan-wizard-klemmliste-mapping', '8')!.textContent).toContain('1 differ from the formula');
    expect(byTestId('lageplan-wizard-klemmliste-unmapped')!.textContent).toContain('2');
    // Set by hand in step 8 - the list replaces it.
    expect(byTestId('lageplan-wizard-klemmliste-manual-replaced')!.textContent).toContain(
      'replaced by the list: input 4 sensor none → 3');

    await click('lageplan-wizard-klemmliste-apply');

    expect(api.post.mock.calls[api.post.mock.calls.length - 1][1]).toMatchObject({ strategy: 'map', dry_run: false });
    expect(onNamesApplied).toHaveBeenCalledTimes(1);

    // Back to renumbering on request.
    await click('lageplan-wizard-klemmliste-strategy-points');
    expect(api.post.mock.calls[api.post.mock.calls.length - 1][1]).toMatchObject({ strategy: 'points', dry_run: true });
  });
});

describe('LageplanKlemmliste - renumber mode', () => {
  it('moves label-numbered points to their input (renumber mode) and names the conflicts', async () => {
    api.post.mockImplementation((_url: string, body: Record<string, unknown>, ok: Ok) =>
      ok({ data: { result: body.dry_run ? RENUMBER : { ...RENUMBER, updated: 2 } } }),
    );
    await render();

    await finishUpload(ROWS, 'job-upload');

    const move = rowOf('lageplan-wizard-klemmliste-line', '1');
    expect(move.className).toContain('--move');
    expect(cellsOf(move)[3].textContent).toBe('#124 → #1');
    expect(cellsOf(move)[1].textContent).toBe('1 / 1');
    expect(rowOf('lageplan-wizard-klemmliste-line', '17').className).toContain('--conflict');
    expect(byTestId('lageplan-wizard-klemmliste-renumber')).not.toBeNull();
    expect(byTestId('lageplan-wizard-klemmliste-mple')).toBeNull();
    expect(byTestId('lageplan-wizard-klemmliste-conflicts')!.textContent).toContain('1 sensor(s)');
    // In renumber mode the numbers are explained above - no "no measure point" hint.
    expect(byTestId('lageplan-wizard-klemmliste-mismatch')).toBeNull();
    expect(byTestId('lageplan-wizard-klemmliste-apply')!.textContent).toContain('Apply 2 change(s)');

    await click('lageplan-wizard-klemmliste-apply');

    expect(onNamesApplied).toHaveBeenCalledTimes(1);
    expect(rowOf('lageplan-wizard-klemmliste-line', '1').className).toContain('--same');
  });

  it('explains an MPLE list: its sensors are the points of their name', async () => {
    api.post.mockImplementation((_url: string, _body: Record<string, unknown>, ok: Ok) => ok({ data: { result: MPLE } }));
    await render();

    await finishUpload([{ sensor: '2-1', mux: 1, pin: 1, position: 1, page: 1 }], 'job-mple');

    expect(byTestId('lageplan-wizard-klemmliste-mple')!.textContent).toContain('That point moves to its input.');
    // The plan-label explanation (D_124 is point 124) is not for MPLE lists.
    expect(byTestId('lageplan-wizard-klemmliste-renumber')).toBeNull();
  });
});

describe('LageplanKlemmliste - measuring units', () => {
  it('puts the measuring units on the devices, checks their sensor counts and lets one be changed', async () => {
    api.post.mockImplementation((_url: string, _body: Record<string, unknown>, ok: Ok) => ok({ data: { result: UNITS } }));
    await render({ devices: [{ id: 5, label: 'Controller A' }, { id: 6, label: 'Controller B', first_sensor_order: 201 }] });

    await finishUpload([{ ...ROWS[0], unit: 'Area A' }, { ...ROWS[0], sensor: '107', unit: 'Area B' }], 'job-units');

    // One picker per unit instead of the single device picker.
    expect(byTestId('lageplan-wizard-klemmliste-device')).toBeNull();
    expect(rowOf('lageplan-wizard-klemmliste-unit', 'Area B').className).toContain('--warning');
    expect(rowOf('lageplan-wizard-klemmliste-unit', 'Area B').textContent).toContain('80 ≠ 82');
    expect(byTestId('lageplan-wizard-klemmliste-unit-warnings')!.textContent).toContain('Controller B measures 80');
    expect(byTestId('lageplan-wizard-klemmliste-total')!.textContent).toContain('187 sensor(s) in the list, 187');
    expect(byTestId('lageplan-wizard-klemmliste-device-update', '6')!.textContent).toBe(
      'Area B → Controller B: first sensor 1 → 106',
    );
    // 2 name changes + 1 device update.
    expect(byTestId('lageplan-wizard-klemmliste-apply')!.textContent).toContain('Apply 3 change(s)');
    // Positions repeat per unit - the lines are told apart by it.
    expect(byTestId('lageplan-wizard-klemmliste-line', 'Area A-1')).not.toBeNull();
    expect(byTestId('lageplan-wizard-klemmliste-line', 'Area B-1')).not.toBeNull();

    await choose('lageplan-wizard-klemmliste-unit-device', 'Area A', '6');

    const last = api.post.mock.calls[api.post.mock.calls.length - 1];
    expect(last[1]).toMatchObject({ job_ids: ['job-units'], unit_devices: { 'Area A': 6, 'Area B': 6 }, dry_run: true });
  });
});
