// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  send: vi.fn(),
  toast: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

const answer = (data: unknown, ok: Ok, fail: Fail) =>
  data && typeof data === 'object' && 'fail' in data ? fail((data as { fail: unknown }).fail) : ok({ data });

vi.mock('../../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail, config?: { params?: object }) =>
      answer(api.get(url, config?.params), ok, fail),
    perform_post: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) =>
      answer(api.send('post', url, body), ok, fail),
    perform_put: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) =>
      answer(api.send('put', url, body), ok, fail),
    perform_patch: (_auth: unknown, url: string, body: unknown, ok: Ok, fail: Fail) =>
      answer(api.send('patch', url, body), ok, fail),
  },
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: api.toast }) }));
vi.mock('../../../components/ui/kit/BoldTrans', () => ({
  default: ({ i18nKey, values }: { i18nKey: string; values?: object }) => `${i18nKey} ${JSON.stringify(values)}`,
}));
const auth = vi.hoisted(() => ({ user: { username: 'werk.tester' } }));
vi.mock('../../../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));

const { default: ProductionView } = await import('./ProductionView');

const ORDER_ID = 'recORDER000000097';
const ME = { benutzer: 'werk.tester', name: 'Wera Tester', kuerzel: 'WT', werk: true };
const sensor = (n: number) => ({
  id: `recSENSOR00000${n}`,
  nr: `dm ${1129 + n}`,
  sensor: String(1129 + n).padStart(6, '0'),
  laenge_m: 29.5,
  vorlauf_gesamt_m: 26.85,
  blatt_nr: 1,
  produktionsstatus: 'zu Produzieren',
});
const SENSORS = [sensor(1), sensor(2), sensor(3)];
const ROW = {
  id: ORDER_ID,
  auftrag_id: 'PA_dm_97',
  nr: 97,
  projekt: '24017',
  objekt: 'Neubau Musterhalle',
  dm_typ: 'Breitband',
  anzahl_sensoren: 3,
  liefertermin: '2026-12-18',
  eintraege_erfasst: 0,
  produziert_papier: 0,
};
const DETAIL = { ...ROW, blaetter: 1, freigegebene_blaetter: [], geraet: null, sensoren: SENSORS };
const TAPE = {
  nummer: 'MB-0142',
  typ: 'messband',
  nennlaenge_m: 200,
  start_metrierung_m: null,
  metrierung_m: null,
  rest_m: 52.5,
  leer: false,
};
const LEAD = {
  nummer: 'VL-0031',
  typ: 'vorlauf',
  nennlaenge_m: 1000,
  start_metrierung_m: 0,
  metrierung_m: 412,
  rest_m: 588,
  leer: false,
};

const reading = (ohm: number) => ({ ohm, status: 'ok' });
const entry = (n: number, platine = 99_870) => ({
  sensor_record_id: sensor(n).id,
  sensor: sensor(n).sensor,
  r_platine: reading(platine),
  r_aufgespult: reading(100_120),
  r_kurzschluss: reading(90),
  metrierung_m: 412 + n * 26.85,
  metrierung_manuell: false,
  messband_rolle: 'MB-0142',
  vorlauf_rolle: 'VL-0031',
  erfasst_von: 'werk.tester',
  erfasst_am: '2026-12-14T08:00:00.000Z',
  quelle: 'manuell',
});

let entries: unknown[] = [];
let me: unknown = ME;

let container: HTMLDivElement;
let root: Root;

const Location = () => {
  const location = useLocation();
  return <span data-testid="location">{location.pathname + location.search}</span>;
};

const flush = async (ms = 0) => {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
    if (ms) {
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
  });
};

const render = async (path: string) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <ProductionView />
        <Location />
      </MemoryRouter>,
    ),
  );
  await flush();
};

/** Also in the modals (portals in document.body). */
const byTestId = (id: string, key?: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`);

const click = async (element: HTMLElement | null) => {
  expect(element).not.toBeNull();
  await act(async () => element!.click());
  await flush();
};

const choose = async (element: HTMLElement | null, value: string) => {
  const select = element as HTMLSelectElement;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
};

const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

/** Types `text` into the cell and presses Enter. */
const typeInto = async (key: string, text: string) => {
  const input = byTestId('production-cell', key) as HTMLInputElement;
  expect(input).not.toBeNull();
  await act(async () => input.focus());
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await flush();
};

const focusedKey = () => (document.activeElement as HTMLElement | null)?.getAttribute('data-test-key');

const sent = (method: string, part: string) =>
  api.send.mock.calls.filter(([m, url]) => m === method && String(url).includes(part)).map(([, , body]) => body);

beforeEach(() => {
  localStorage.clear();
  entries = [];
  me = ME;
  api.get.mockReset();
  api.send.mockReset();
  api.toast.mockReset();
  api.get.mockImplementation((url: string) => {
    if (url === '/v1/werk/ich/') {
      return me;
    }
    if (url === '/v1/werk/auftraege/') {
      return { auftraege: [ROW] };
    }
    if (url === `/v1/werk/auftraege/${ORDER_ID}/`) {
      return DETAIL;
    }
    if (url === `/v1/werk/auftraege/${ORDER_ID}/eintraege/`) {
      return { eintraege: entries };
    }
    if (url === '/v1/werk/rollen/') {
      return { rollen: [TAPE, LEAD] };
    }
    throw new Error(`unexpected GET ${url}`);
  });
  api.send.mockImplementation((method: string, url: string, body: { eintraege?: { sensor_record_id: string }[] }) => {
    if (url.endsWith('/eintraege/')) {
      return {
        ergebnisse: (body.eintraege ?? []).map((e) => ({ sensor_record_id: e.sensor_record_id, ergebnis: 'gespeichert' })),
      };
    }
    if (url.endsWith('/fortschritt/')) {
      return { ok: true, anderes_geraet: null };
    }
    if (url.includes('/freigabe/')) {
      return { blatt: 1, sensoren: 3, auftrag_fertig: true };
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

describe('ProductionView', () => {
  it('tells an account without factory rights that Produktion is not for it', async () => {
    me = { fail: { response: { status: 403, data: { fehler: 'kein_werk', meldung: 'Kein Werk-Konto.' } } } };
    await render('/manusensor/produktion/');

    expect(byTestId('production-not-factory')).not.toBeNull();
    expect(byTestId('production-orders')).toBeNull();
  });

  it('lists the orders to produce and opens one', async () => {
    await render('/manusensor/produktion/');

    expect(api.get).toHaveBeenCalledWith('/v1/werk/auftraege/', { status: 'zu Produzieren' });
    const table = byTestId('production-orders-table');
    expect(table?.textContent).toContain('97 · 24017 · Neubau Musterhalle');
    expect(table?.textContent).toContain('mp_sensors_done {"done":0,"total":3}');

    await click(table!.querySelector<HTMLElement>('.rdt_TableCell'));

    expect(byTestId('location')?.textContent).toBe(`/manusensor/produktion/?auftrag=${ORDER_ID}`);
    expect(byTestId('production-order')).not.toBeNull();
  });

  it('starts with the rolls, takes the typed values and sends them with the counted Metrierung', async () => {
    await render(`/manusensor/produktion/?auftrag=${ORDER_ID}`);

    // No rolls in this browser yet: the choice comes first.
    expect(byTestId('production-roll-dialog')).not.toBeNull();
    await choose(byTestId('production-roll-pick', 'messband'), 'MB-0142');
    await choose(byTestId('production-roll-pick', 'vorlauf'), 'VL-0031');
    await click(byTestId('production-roll-confirm'));
    expect(byTestId('production-roll-dialog')).toBeNull();
    expect(byTestId('production-bar-tape')?.textContent).toContain('52,50 / 200,00 m');
    // Counted ahead from the lead roll's marking (412 m) before anything is typed.
    const meteringOfRow = (nr: string) => (byTestId('production-cell', `${nr}:metrierung`) as HTMLInputElement).value;
    expect(['001130', '001131', '001132'].map(meteringOfRow)).toEqual(['438,85', '465,70', '492,55']);
    expect(byTestId('production-metering-start-missing')).toBeNull();

    await typeInto('001130:r_platine', '99,87k');
    expect(focusedKey()).toBe('001130:r_aufgespult');
    await typeInto('001130:r_aufgespult', '100120');
    await typeInto('001130:r_kurzschluss', '90');
    // Complete (the Metrierung is counted): on with the next band.
    expect(focusedKey()).toBe('001131:r_platine');
    const metering = byTestId('production-cell', '001130:metrierung') as HTMLInputElement;
    expect(metering.value).toBe('438,85');
    expect(metering.className).toContain('mp-metering--auto');
    // The band is booked on the tape roll.
    expect(byTestId('production-bar-tape')?.textContent).toContain('23,00 / 200,00 m');

    await flush(600);
    const bodies = sent('put', '/eintraege/') as { geraet_id: string; eintraege: Record<string, unknown>[] }[];
    expect(bodies.length).toBeGreaterThan(0);
    const last = bodies[bodies.length - 1];
    expect(last.geraet_id).toMatch(/^WEB/);
    expect(last.eintraege).toEqual([
      expect.objectContaining({
        sensor_record_id: sensor(1).id,
        sensor: '001130',
        r_platine: reading(99_870),
        r_aufgespult: reading(100_120),
        r_kurzschluss: reading(90),
        metrierung_m: 438.85,
        metrierung_manuell: false,
        messband_rolle: 'MB-0142',
        vorlauf_rolle: 'VL-0031',
        erfasst_von: 'werk.tester',
        quelle: 'manuell',
        // Typed only: no measuring module.
        messmodul: null,
      }),
    ]);
    // The progress report names this browser and the rolls.
    const reports = sent('post', '/fortschritt/') as { benutzer: string; rollen: unknown[] }[];
    expect(reports[0]).toEqual(
      expect.objectContaining({ benutzer: 'werk.tester', aktives_blatt: 1, freigegebene_blaetter: [] }),
    );
  });

  it('counts ahead from rolls kept in the browser without a start, as the app', async () => {
    localStorage.setItem(`progeo_werk_auftrag_${ORDER_ID}`, JSON.stringify({ tape: TAPE, lead: LEAD }));
    await render(`/manusensor/produktion/?auftrag=${ORDER_ID}`);
    expect((byTestId('production-cell', '001130:metrierung') as HTMLInputElement).value).toBe('438,85');
  });

  it('says so when the lead roll has no marking - and counts on from a typed Metrierung', async () => {
    localStorage.setItem(
      `progeo_werk_auftrag_${ORDER_ID}`,
      JSON.stringify({ tape: TAPE, lead: { ...LEAD, start_metrierung_m: null, metrierung_m: null } }),
    );
    await render(`/manusensor/produktion/?auftrag=${ORDER_ID}`);
    expect((byTestId('production-cell', '001130:metrierung') as HTMLInputElement).value).toBe('');
    expect(byTestId('production-metering-start-missing')).not.toBeNull();

    await typeInto('001130:metrierung', '500');
    expect((byTestId('production-cell', '001131:metrierung') as HTMLInputElement).value).toBe('526,85');
    expect(byTestId('production-metering-start-missing')).toBeNull();
  });

  it('marks a value it cannot read and stores "o" as open', async () => {
    localStorage.setItem(
      `progeo_werk_auftrag_${ORDER_ID}`,
      JSON.stringify({ tape: TAPE, lead: LEAD, leadStarts: [{ before: sensor(1).id, startM: 412, roll: 'VL-0031' }] }),
    );
    await render(`/manusensor/produktion/?auftrag=${ORDER_ID}`);
    expect(byTestId('production-roll-dialog')).toBeNull();

    await typeInto('001130:r_platine', '99x');
    const cell = byTestId('production-cell', '001130:r_platine') as HTMLInputElement;
    expect(cell.className).toContain('is-invalid');
    expect(focusedKey()).toBe('001130:r_platine');

    await typeInto('001130:r_platine', 'o');
    expect(cell.value).toBe('mp_open');
    expect(cell.className).toContain('mp-flag-bad');
  });

  it('asks before releasing a sheet with noticeable values and sends who confirmed them', async () => {
    entries = [entry(1), entry(2, 70_000), entry(3)];
    localStorage.setItem(`progeo_werk_auftrag_${ORDER_ID}`, JSON.stringify({ tape: TAPE, lead: LEAD }));
    await render(`/manusensor/produktion/?auftrag=${ORDER_ID}`);

    expect(byTestId('production-cell', '001131:r_platine')?.className).toContain('mp-flag-warn');
    await click(byTestId('production-release'));
    const dialog = byTestId('production-release-confirm');
    expect(dialog?.textContent).toContain('dm 1131');
    expect(sent('post', '/freigabe/')).toEqual([]);

    await click(byTestId('production-release-confirm-confirm'));
    await flush();

    expect(api.send).toHaveBeenCalledWith(
      'post',
      `/v1/werk/auftraege/${ORDER_ID}/blaetter/1/freigabe/`,
      expect.objectContaining({
        sensor_record_ids: SENSORS.map((s) => s.id),
        freigegeben_von: 'werk.tester',
        auffaellig_bestaetigt: [sensor(2).id],
      }),
    );
    expect(api.toast).toHaveBeenCalledWith('mp_released {"sheet":1}', { variant: 'success' });
    expect(byTestId('production-sheet-released')).not.toBeNull();
    // Released: the rows are locked until the sheet is unlocked.
    expect((byTestId('production-cell', '001130:r_platine') as HTMLInputElement).readOnly).toBe(true);
  });
});
