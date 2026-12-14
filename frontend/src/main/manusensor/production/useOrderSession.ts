import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../hooks/CoreAuthProvider';
import { loadLocal, saveLocal, type LeadStart, type OrderLocal, type RollChange } from './orderLocal';
import {
  flagOf,
  isBlank,
  isComplete,
  leadRestM,
  markingOf,
  meteringOf,
  round2,
  sensorsLeft,
  sheetsOf,
  type Flag,
} from './sheetRules';
import { refused, werkCall } from './werkCall';
import {
  deviceId,
  entriesUrl,
  MEASURES,
  orderUrl,
  progressUrl,
  releaseUrl,
  STATUS_PRODUCED,
  type DeviceHolder,
  type Entry,
  type EntryResult,
  type Measure,
  type ProgressReport,
  type Reading,
  type Roll,
  type RollReport,
  type RollType,
  type WerkMe,
  type WerkOrder,
  type WerkSensor,
} from './werkApi';

/** Every 2 minutes while the order is open, and after a finished row (at most every 15 s). */
const PROGRESS_EVERY_MS = 120_000;
const PROGRESS_MIN_GAP_MS = 15_000;
const SEND_DELAY_MS = 500;
const RESEND_MS = 15_000;

/** One row of the sheet as shown. */
export type SheetRow = {
  id: string;
  sensor: WerkSensor;
  entry: Entry | null;
  /** The Metrierung shown (typed or counted on); null: nothing yet / must be typed. */
  meteringM: number | null;
  meteringAuto: boolean;
  flags: Record<Measure, Flag>;
  /** "Produziert" in Airtable without values here (e.g. made on paper). */
  producedElsewhere: boolean;
  /** On a released sheet or produced elsewhere - changed only after unlocking the sheet. */
  locked: boolean;
  rollChanges: RollChange[];
  /** Changed here, not yet in the backend. */
  unsent: boolean;
  /** The backend refused it (its message). */
  rejected: string | null;
};

export type ReleaseOutcome =
  | { kind: 'done' }
  | { kind: 'incomplete' }
  | { kind: 'confirm' }
  | { kind: 'unsent' }
  | { kind: 'error'; meldung: string };

type Data = { entries: Record<string, Entry>; local: OrderLocal };

const producedElsewhere = (sensor: WerkSensor, entries: Record<string, Entry>) =>
  sensor.produktionsstatus === STATUS_PRODUCED && isBlank(entries[sensor.id]);

/** Where lead rolls were put in: sensor id -> its marking then (a later change wins). */
const leadStartsOf = (starts: LeadStart[]) => new Map(starts.map((start) => [start.before, start.startM]));

/** The Metrierung of every sensor of the order (typed, of a made band or counted on). */
const meteringById = (sensors: WerkSensor[], entries: Record<string, Entry>, starts: LeadStart[]) => {
  const byBefore = leadStartsOf(starts);
  const values = meteringOf(
    sensors.map((sensor) => {
      const entry = entries[sensor.id];
      const manual = entry?.metrierung_manuell ? entry.metrierung_m : null;
      return {
        manualM: manual,
        fixedM: isComplete(entry) && !entry?.metrierung_manuell ? (entry?.metrierung_m ?? null) : null,
        leadTotalM: sensor.vorlauf_gesamt_m,
        leadStart: byBefore.has(sensor.id) ? { startM: byBefore.get(sensor.id) ?? null } : undefined,
        storedM: entry && !entry.metrierung_manuell ? (entry.metrierung_m ?? null) : null,
      };
    }),
  );
  return new Map(sensors.map((sensor, index) => [sensor.id, values[index]]));
};

const withPending = (pending: Entry[], changed: Entry[]) => {
  const ids = new Set(changed.map((entry) => entry.sensor_record_id));
  return [...pending.filter((entry) => !ids.has(entry.sensor_record_id)), ...changed];
};

/** A row got its three values: its band is booked on the tape roll, its Metrierung on the lead roll. */
const booked = (local: OrderLocal, sensor: WerkSensor, meteringM: number | null): OrderLocal => ({
  ...local,
  tape: local.tape && {
    ...local.tape,
    rest_m: round2((local.tape.rest_m ?? local.tape.nennlaenge_m) - (sensor.laenge_m ?? 0)),
  },
  lead: local.lead && meteringM != null ? { ...local.lead, metrierung_m: meteringM } : local.lead,
});

const rollReports = (local: OrderLocal): RollReport[] => [
  ...(local.tape ? [{ nummer: local.tape.nummer, typ: 'messband' as const, ...(local.tape.rest_m != null ? { rest_m: local.tape.rest_m } : {}) }] : []),
  ...(local.lead
    ? [{ nummer: local.lead.nummer, typ: 'vorlauf' as const, ...(local.lead.metrierung_m != null ? { metrierung_m: local.lead.metrierung_m } : {}) }]
    : []),
];

/**
 * One opened production order, as the app's OrderSession: the sheets, typing
 * ①②③ and the Metrierung, the rolls, sheet release and the progress report.
 * Every change is kept in this browser first (orderLocal) and sent right
 * after (PUT /eintraege/); what could not be sent is sent again.
 */
export const useOrderSession = (orderId: string, me: WerkMe) => {
  const auth = useAuth();
  const device = useMemo(() => deviceId(), []);
  const [order, setOrder] = useState<WerkOrder | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Data>(() => ({ entries: {}, local: loadLocal(orderId) }));
  const dataRef = useRef(data);
  const [rejected, setRejected] = useState<Record<string, string>>({});
  const rejectedRef = useRef(rejected);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [unlocked, setUnlocked] = useState<ReadonlySet<number>>(new Set());
  const [otherDevice, setOtherDevice] = useState<DeviceHolder | null>(null);

  const update = useCallback(
    (change: (data: Data) => Data) => {
      const next = change(dataRef.current);
      dataRef.current = next;
      setData(next);
      saveLocal(orderId, next.local);
    },
    [orderId],
  );

  const sensors = useMemo(() => order?.sensoren ?? [], [order]);
  const byId = useMemo(() => new Map(sensors.map((sensor) => [sensor.id, sensor])), [sensors]);
  const sheets = useMemo(() => sheetsOf(sensors), [sensors]);
  const sheetNumberAt = useCallback(
    (index: number) => sheets[index]?.[0]?.blatt_nr ?? index + 1,
    [sheets],
  );
  const { entries, local } = data;
  const released = useMemo(
    () => new Set([...(order?.freigegebene_blaetter ?? []), ...local.released]),
    [order, local.released],
  );
  const metering = useMemo(() => meteringById(sensors, entries, local.leadStarts), [sensors, entries, local.leadStarts]);

  // ------------------------------------------------------------------ sending

  const flushing = useRef<Promise<void> | null>(null);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sendOnce = useCallback(async (): Promise<boolean> => {
    const batch = dataRef.current.local.pending.filter((entry) => !(entry.sensor_record_id in rejectedRef.current));
    if (!batch.length) {
      return false;
    }
    const answer = await werkCall<{ ergebnisse: EntryResult[] }>(auth, 'put', entriesUrl(orderId), {
      geraet_id: device,
      eintraege: batch,
    });
    if (answer.ok) {
      const sent = new Map(batch.map((entry) => [entry.sensor_record_id, entry.erfasst_am]));
      update((d) => ({
        ...d,
        local: {
          ...d.local,
          // Changed again while on its way: it stays pending.
          pending: d.local.pending.filter((entry) => sent.get(entry.sensor_record_id) !== entry.erfasst_am),
        },
      }));
      setSendError(null);
      // A newer value in the backend (another device): it wins - shown from there.
      const stale = new Set(
        (answer.data.ergebnisse ?? []).filter((r) => r.ergebnis === 'veraltet').map((r) => r.sensor_record_id),
      );
      if (stale.size) {
        const remote = await werkCall<{ eintraege: Entry[] }>(auth, 'get', entriesUrl(orderId));
        if (remote.ok) {
          update((d) => {
            const next = { ...d.entries };
            for (const entry of remote.data.eintraege) {
              if (stale.has(entry.sensor_record_id)) {
                next[entry.sensor_record_id] = entry;
              }
            }
            return { ...d, entries: next };
          });
        }
      }
      return true;
    }
    if (refused(answer.status)) {
      // Nothing stored; "feld" names the entry ("eintraege[3].sensor") - only that one waits, the rest goes again.
      const index = /^eintraege\[(\d+)\]/.exec(answer.feld ?? '')?.[1];
      const ids = index != null && batch[Number(index)] ? [batch[Number(index)]] : batch;
      const next = { ...rejectedRef.current };
      for (const entry of ids) {
        next[entry.sensor_record_id] = answer.meldung;
      }
      rejectedRef.current = next;
      setRejected(next);
      return index != null;
    }
    setSendError(answer.meldung);
    return false;
  }, [auth, device, orderId, update]);

  const flush = useCallback(() => {
    if (!flushing.current) {
      flushing.current = (async () => {
        while (await sendOnce()) {
          // On with what came in meanwhile.
        }
      })().finally(() => {
        flushing.current = null;
      });
    }
    return flushing.current;
  }, [sendOnce]);

  const scheduleFlush = useCallback(() => {
    if (sendTimer.current) {
      clearTimeout(sendTimer.current);
    }
    sendTimer.current = setTimeout(() => void flush(), SEND_DELAY_MS);
  }, [flush]);

  // Not sent (no network, server error): again every 15 s.
  useEffect(() => {
    if (!sendError) {
      return undefined;
    }
    const timer = setInterval(() => void flush(), RESEND_MS);
    return () => clearInterval(timer);
  }, [sendError, flush]);

  useEffect(
    () => () => {
      if (sendTimer.current) {
        clearTimeout(sendTimer.current);
      }
    },
    [],
  );

  const retryRejected = useCallback(() => {
    rejectedRef.current = {};
    setRejected({});
    void flush();
  }, [flush]);

  // ------------------------------------------------------------------ loading

  /** The order and its entries - or why not. */
  const fetchOrder = useCallback(async () => {
    const detail = await werkCall<WerkOrder>(auth, 'get', orderUrl(orderId));
    if (!detail.ok) {
      return { ok: false as const, meldung: detail.meldung };
    }
    const remote = await werkCall<{ eintraege: Entry[] }>(auth, 'get', entriesUrl(orderId));
    return { ok: true as const, order: detail.data, entries: remote.ok ? remote.data.eintraege : [] };
  }, [auth, orderId]);

  const show = useCallback(
    (loaded: Awaited<ReturnType<typeof fetchOrder>>) => {
      if (!loaded.ok) {
        setError(loaded.meldung);
        setPhase('error');
        return;
      }
      const merged: Record<string, Entry> = {};
      for (const entry of loaded.entries) {
        merged[entry.sensor_record_id] = entry;
      }
      const backendReleased = new Set(loaded.order.freigegebene_blaetter ?? []);
      update((d) => {
        // Not sent yet: kept unless the backend has a newer value.
        const pending = d.local.pending.filter((entry) => {
          const there = merged[entry.sensor_record_id];
          // As times: the backend answers in its own zone.
          return !there || Date.parse(entry.erfasst_am) > Date.parse(there.erfasst_am);
        });
        for (const entry of pending) {
          merged[entry.sensor_record_id] = entry;
        }
        // Rolls chosen without a known start (or before there were starts): the Metrierung counts on
        // from the lead roll's marking from the first open band on (the app's startLeadCountingIfMissing).
        const marking = d.local.lead ? markingOf(d.local.lead) : null;
        const first =
          marking != null && !d.local.leadStarts.length
            ? (loaded.order.sensoren ?? []).find(
                (sensor) => !producedElsewhere(sensor, merged) && !isComplete(merged[sensor.id]),
              )
            : undefined;
        const leadStarts =
          first && d.local.lead
            ? [{ before: first.id, startM: marking, roll: d.local.lead.nummer }]
            : d.local.leadStarts;
        return {
          entries: merged,
          local: {
            ...d.local,
            leadStarts,
            pending,
            released: d.local.released.filter((n) => !backendReleased.has(n)),
          },
        };
      });
      const loadedSheets = sheetsOf(loaded.order.sensoren ?? []);
      const firstOpenSheet = loadedSheets.findIndex((rows) =>
        rows.some((sensor) => !producedElsewhere(sensor, merged) && !isComplete(merged[sensor.id])),
      );
      setSheetIndex(firstOpenSheet >= 0 ? firstOpenSheet : Math.max(0, loadedSheets.length - 1));
      const holder = loaded.order.geraet;
      setOtherDevice(holder && holder.id !== device ? holder : null);
      setOrder(loaded.order);
      setError(null);
      setPhase('ready');
      void flush();
    },
    [device, flush, update],
  );

  useEffect(() => {
    let alive = true;
    void fetchOrder().then((loaded) => {
      if (alive) {
        show(loaded);
      }
    });
    return () => {
      alive = false;
    };
  }, [fetchOrder, show]);

  /** Loads the order again (the button, a sheet that changed in Airtable). */
  const reload = useCallback(() => {
    setPhase('loading');
    void fetchOrder().then(show);
  }, [fetchOrder, show]);

  // ------------------------------------------------------------------ derived state

  const rows: SheetRow[] = useMemo(() => {
    const sheetNumber = sheetNumberAt(sheetIndex);
    const sheetReleased = released.has(sheetNumber);
    const free = unlocked.has(sheetNumber);
    return (sheets[sheetIndex] ?? []).map((sensor) => {
      const entry = entries[sensor.id];
      const elsewhere = producedElsewhere(sensor, entries);
      return {
        id: sensor.id,
        sensor,
        entry: isBlank(entry) ? null : entry,
        meteringM: metering.get(sensor.id) ?? null,
        meteringAuto: !entry?.metrierung_manuell,
        flags: {
          r_platine: flagOf(false, entry?.r_platine),
          r_aufgespult: flagOf(false, entry?.r_aufgespult),
          r_kurzschluss: flagOf(true, entry?.r_kurzschluss),
        },
        producedElsewhere: elsewhere,
        locked: !free && (sheetReleased || elsewhere),
        rollChanges: local.rollChanges.filter((change) => change.before === sensor.id),
        unsent: local.pending.some((p) => p.sensor_record_id === sensor.id),
        rejected: rejected[sensor.id] ?? null,
      };
    });
  }, [entries, local, metering, rejected, released, sheetIndex, sheetNumberAt, sheets, unlocked]);

  const open = useMemo(
    () => sensors.filter((sensor) => !producedElsewhere(sensor, entries) && !isComplete(entries[sensor.id])),
    [entries, sensors],
  );
  const captured = sensors.filter((sensor) => isComplete(entries[sensor.id])).length;
  const producedOnPaper = sensors.filter(
    (sensor) => sensor.produktionsstatus === STATUS_PRODUCED && !isComplete(entries[sensor.id]),
  ).length;
  const tapeLeft = local.tape
    ? sensorsLeft(local.tape.rest_m ?? local.tape.nennlaenge_m, open.map((s) => s.laenge_m ?? 0))
    : null;
  const leadRest = local.lead ? leadRestM(local.lead) : null;
  const leadLeft = leadRest != null ? sensorsLeft(leadRest, open.map((s) => s.vorlauf_gesamt_m ?? 0)) : null;
  const sheetNumber = sheetNumberAt(sheetIndex);
  const sheetComplete = rows.length > 0 && rows.every((row) => isComplete(row.entry));
  const flagged = rows.filter((row) => MEASURES.some((m) => row.flags[m] === 'warn' || row.flags[m] === 'bad'));
  const completeSheets = useMemo(
    () =>
      new Set(
        sheets
          .map((sheet, index) => (sheet.every((s) => isComplete(entries[s.id])) ? index : -1))
          .filter((index) => index >= 0),
      ),
    [entries, sheets],
  );

  // ------------------------------------------------------------------ progress

  const latest = useRef({ sheetNumber, captured, released });
  useLayoutEffect(() => {
    latest.current = { sheetNumber, captured, released };
  });
  const lastReport = useRef(0);
  const reportTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const report = useCallback(async () => {
    lastReport.current = Date.now();
    const d = dataRef.current;
    const body: ProgressReport = {
      geraet_id: device,
      benutzer: me.benutzer,
      zeitpunkt: new Date().toISOString(),
      aktives_blatt: latest.current.sheetNumber,
      erfasst: latest.current.captured,
      ungesendet: d.local.pending.length,
      freigegebene_blaetter: [...latest.current.released].sort((a, b) => a - b),
      rollen: rollReports(d.local),
    };
    const answer = await werkCall<{ anderes_geraet: DeviceHolder | null }>(auth, 'post', progressUrl(orderId), body);
    if (answer.ok && answer.data.anderes_geraet) {
      setOtherDevice(answer.data.anderes_geraet);
    }
  }, [auth, device, me.benutzer, orderId]);

  /** After a finished row: soon, but not more often than every 15 s. */
  const reportSoon = useCallback(() => {
    if (reportTimer.current) {
      return;
    }
    const wait = Math.max(0, lastReport.current + PROGRESS_MIN_GAP_MS - Date.now());
    reportTimer.current = setTimeout(() => {
      reportTimer.current = null;
      void report();
    }, wait);
  }, [report]);

  useEffect(() => {
    if (phase !== 'ready') {
      return undefined;
    }
    void report();
    const timer = setInterval(() => void report(), PROGRESS_EVERY_MS);
    return () => {
      clearInterval(timer);
      if (reportTimer.current) {
        clearTimeout(reportTimer.current);
        reportTimer.current = null;
      }
    };
  }, [phase, report]);

  // ------------------------------------------------------------------ input

  const edit = useCallback(
    (id: string, change: (entry: Entry) => Entry, source: Entry['quelle'], messmodul: string | null = null) => {
      const sensor = byId.get(id);
      if (!sensor) {
        return;
      }
      let completed = false;
      update((d) => {
        const now = new Date().toISOString();
        const before = d.entries[id];
        const base: Entry = before ?? {
          sensor_record_id: id,
          sensor: sensor.sensor,
          r_platine: null,
          r_aufgespult: null,
          r_kurzschluss: null,
          metrierung_m: null,
          metrierung_manuell: false,
          messband_rolle: d.local.tape?.nummer ?? null,
          vorlauf_rolle: d.local.lead?.nummer ?? null,
          erfasst_von: me.benutzer,
          erfasst_am: now,
          quelle: source,
        };
        const next: Record<string, Entry> = {
          ...d.entries,
          [id]: {
            ...change(base),
            erfasst_von: me.benutzer,
            erfasst_am: now,
            quelle: source,
            // A typed value keeps the module of the measured ones.
            messmodul: messmodul ?? base.messmodul ?? null,
          },
        };
        const changed = [id];
        // The Metrierung stored with each entry follows the counted one (not of made bands).
        const counted = meteringById(sensors, next, d.local.leadStarts);
        for (const [entryId, entry] of Object.entries(next)) {
          const m = counted.get(entryId) ?? null;
          if (
            !entry.metrierung_manuell &&
            entry.metrierung_m !== m &&
            (entryId === id || !isComplete(entry) || entry.metrierung_m == null)
          ) {
            next[entryId] = { ...entry, metrierung_m: m, erfasst_am: now };
            if (entryId !== id) {
              changed.push(entryId);
            }
          }
        }
        let nextLocal = d.local;
        if (!isComplete(before) && isComplete(next[id])) {
          completed = true;
          nextLocal = booked(nextLocal, sensor, next[id].metrierung_m);
        }
        return {
          entries: next,
          local: { ...nextLocal, pending: withPending(nextLocal.pending, changed.map((key) => next[key])) },
        };
      });
      // A changed value is a new try for a refused entry.
      if (id in rejectedRef.current) {
        const { [id]: _dropped, ...rest } = rejectedRef.current;
        rejectedRef.current = rest;
        setRejected(rest);
      }
      scheduleFlush();
      if (completed) {
        reportSoon();
      }
    },
    [byId, me.benutzer, reportSoon, scheduleFlush, sensors, update],
  );

  /** A resistance (null: cleared) for ①, ② or ③ of sensor `id` - `messmodul`: the module that measured it. */
  const setReading = useCallback(
    (
      id: string,
      measure: Measure,
      reading: Reading | null,
      source: Entry['quelle'] = 'manuell',
      messmodul: string | null = null,
    ) => {
      if (reading == null && !dataRef.current.entries[id]?.[measure]) {
        return;
      }
      edit(id, (entry) => ({ ...entry, [measure]: reading }), source, messmodul);
    },
    [edit],
  );

  /** A typed Metrierung (its end on the lead roll); null: counted on again. */
  const setMetering = useCallback(
    (id: string, meters: number | null) => {
      if (meters == null && !dataRef.current.entries[id]?.metrierung_manuell) {
        return;
      }
      edit(id, (entry) => ({ ...entry, metrierung_m: meters, metrierung_manuell: meters != null }), 'manuell');
    },
    [edit],
  );

  const firstOpen = useCallback(
    () => sensors.find((s) => !producedElsewhere(s, dataRef.current.entries) && !isComplete(dataRef.current.entries[s.id])),
    [sensors],
  );

  /** The rolls the order starts with (or goes on with here): counting starts at the first open band. */
  const chooseRolls = useCallback(
    (tape: Roll, lead: Roll) => {
      const first = firstOpen();
      update((d) => ({
        ...d,
        local: {
          ...d.local,
          tape,
          lead,
          // As the app: only a known marking starts the counting (else it goes on from the
          // band before, or the first Metrierung is typed).
          leadStarts:
            first && !d.local.leadStarts.length && markingOf(lead) != null
              ? [{ before: first.id, startM: markingOf(lead), roll: lead.nummer }]
              : d.local.leadStarts,
        },
      }));
      reportSoon();
    },
    [firstOpen, reportSoon, update],
  );

  /** A new roll from `beforeId` on (or the next open band): shown in its row, the Metrierung counts from its marking. */
  const changeRoll = useCallback(
    (type: RollType, roll: Roll, beforeId?: string | null) => {
      const target = beforeId && !isComplete(dataRef.current.entries[beforeId]) ? beforeId : firstOpen()?.id;
      update((d) => {
        const from = (type === 'messband' ? d.local.tape : d.local.lead)?.nummer ?? null;
        const local = {
          ...d.local,
          ...(type === 'messband' ? { tape: roll } : { lead: roll }),
        };
        if (!target) {
          return { ...d, local };
        }
        return {
          ...d,
          local: {
            ...local,
            rollChanges: [...local.rollChanges, { before: target, typ: type, from, to: roll.nummer }],
            leadStarts:
              type === 'vorlauf'
                ? [...local.leadStarts.filter((s) => s.before !== target), { before: target, startM: markingOf(roll), roll: roll.nummer }]
                : local.leadStarts,
          },
        };
      });
      reportSoon();
    },
    [firstOpen, reportSoon, update],
  );

  const goToSheet = useCallback(
    (index: number) => setSheetIndex(Math.min(Math.max(0, index), Math.max(0, sheets.length - 1))),
    [sheets.length],
  );

  /** Lets the rows of a released sheet (and those made on paper) be changed - the UI asks first. */
  const unlockSheet = useCallback((sheet: number) => setUnlocked((current) => new Set([...current, sheet])), []);

  /** Releases the sheet shown: its sensors count as produced (POST .../freigabe/). */
  const release = useCallback(
    async (confirmFlagged: boolean): Promise<ReleaseOutcome> => {
      if (!sheetComplete) {
        return { kind: 'incomplete' };
      }
      if (flagged.length && !confirmFlagged) {
        return { kind: 'confirm' };
      }
      const ids = rows.map((row) => row.id);
      await flush();
      if (dataRef.current.local.pending.some((entry) => ids.includes(entry.sensor_record_id))) {
        return { kind: 'unsent' };
      }
      const answer = await werkCall(auth, 'post', releaseUrl(orderId, sheetNumber), {
        geraet_id: device,
        sensor_record_ids: ids,
        freigegeben_von: me.benutzer,
        freigegeben_am: new Date().toISOString(),
        auffaellig_bestaetigt: flagged.map((row) => row.id),
      });
      if (!answer.ok) {
        if (answer.fehler === 'blatt_abweichend') {
          reload();
        }
        return { kind: 'error', meldung: answer.meldung };
      }
      update((d) => ({ ...d, local: { ...d.local, released: [...new Set([...d.local.released, sheetNumber])] } }));
      reportSoon();
      return { kind: 'done' };
    },
    [auth, device, flagged, flush, me.benutzer, orderId, reload, reportSoon, rows, sheetComplete, sheetNumber, update],
  );

  return {
    phase,
    error,
    order,
    rows,
    sheetIndex,
    sheetCount: sheets.length,
    sheetNumber,
    sheetReleased: released.has(sheetNumber),
    sheetUnlocked: unlocked.has(sheetNumber),
    sheetComplete,
    completeSheets,
    flagged,
    released,
    tape: local.tape,
    lead: local.lead,
    needsRolls: !local.tape || !local.lead,
    /** The next band's Metrierung can't be counted (no marking of the lead roll): the first one is typed. */
    meteringStartMissing: Boolean(local.lead && open.length && metering.get(open[0].id) == null),
    tapeLeft,
    lastTapeNr: tapeLeft ? (open[tapeLeft - 1]?.nr ?? null) : null,
    leadRest,
    leadLeft,
    captured,
    producedOnPaper,
    total: sensors.length,
    unsent: local.pending.length,
    rejectedCount: Object.keys(rejected).length,
    sendError,
    otherDevice,
    dismissOtherDevice: () => setOtherDevice(null),
    setReading,
    setMetering,
    chooseRolls,
    changeRoll,
    goToSheet,
    unlockSheet,
    release,
    retryRejected,
    reload,
  };
};

export type OrderSession = ReturnType<typeof useOrderSession>;
