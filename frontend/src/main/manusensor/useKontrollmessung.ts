import { useCallback, useRef, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import { buildRequest, type Position } from './manusensorApi';
import {
  type Identification,
  parseTagText,
  type RawMeasurement,
  sameSensor,
  tagIdentification,
  type Warning,
  warningsOf,
} from './moduleProtocol';
import { useMeasurementLog } from './useMeasurementLog';
import { type TagOnModule, useModule } from './useModule';
import { useSiteCatalog } from './useSiteCatalog';

/** The sensor the next measurement belongs to - chosen on the page or read from the tag on the module. */
export type Chosen = { id: Identification; source: 'manuell' | 'tag'; used: boolean };

/** A measurement that waits for the user (the app's PendingReason). */
export type Pending =
  /** No sensor known: it is assigned as soon as one is chosen. */
  | { reason: 'identifizieren'; raw: RawMeasurement }
  /** The tag on the band names another sensor than the one chosen. */
  | { reason: 'konflikt'; raw: RawMeasurement; tag: Identification; chosen: Identification }
  /** Outside 1-100 kΩ: send anyway? */
  | { reason: 'bestaetigen'; raw: RawMeasurement; id: Identification; warnings: Warning[] };

const LOCATION_TIMEOUT_MS = 2_000;

/** The phone's position for the measurement - null without one within 2 s. */
const currentPosition = () =>
  new Promise<Position | null>((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => resolve(null), LOCATION_TIMEOUT_MS);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        clearTimeout(timer);
        resolve({ lat: coords.latitude, lon: coords.longitude, genauigkeit_m: Math.round(coords.accuracy) });
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: LOCATION_TIMEOUT_MS, maximumAge: 60_000 },
    );
  });

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
        (Number(c) ^ (Math.floor(Math.random() * 16) >> (Number(c) / 4))).toString(16),
      );

/**
 * The Kontrollmessung of the manuSensor app in the browser (B1-B4 of its
 * SPEC): choose the sensor (or lay its tag on the module), measure with the
 * module, assign and send the measurement - the backend answers the verdict.
 */
export const useKontrollmessung = () => {
  const auth = useAuth();
  const user = (auth?.user as { username?: string } | null)?.username || null;
  const [project, setProjectState] = useState<string | null>(null);
  const [chosen, setChosenState] = useState<Chosen | null>(null);
  const [pending, setPendingState] = useState<Pending | null>(null);
  /** The newest measurement of the page (its mess_id) and the sensor it went to. */
  const [last, setLast] = useState<{ id: string; identification: Identification } | null>(null);
  const [tagNotice, setTagNotice] = useState<'unlesbar' | 'ohne_projekt' | null>(null);
  const catalog = useSiteCatalog(project);
  const log = useMeasurementLog(user);
  const addEntry = log.add;
  // What the module's events (outside React's render) need to know - kept
  // in step by the setters below, the only ones that change it.
  const chosenRef = useRef<Chosen | null>(null);
  const projectRef = useRef<string | null>(null);
  const pendingRef = useRef<Pending | null>(null);

  const setPending = useCallback((next: Pending | null) => {
    pendingRef.current = next;
    setPendingState(next);
  }, []);

  const updateChosen = useCallback((update: (c: Chosen | null) => Chosen | null) => {
    const next = update(chosenRef.current);
    chosenRef.current = next;
    setChosenState(next);
    return next;
  }, []);

  const changeProject = useCallback(
    (next: string | null) => {
      projectRef.current = next;
      setProjectState(next);
      // A sensor of another project no longer fits.
      updateChosen((c) => (c && c.id.projekt !== next ? null : c));
    },
    [updateChosen],
  );

  const complete = useCallback(
    async (raw: RawMeasurement, id: Identification, warnings: Warning[]) => {
      setPending(null);
      const messId = newId();
      // The sensor is used: a chosen one is gone (the next band needs its own),
      // a tag's stays while the tag lies on the module.
      updateChosen((c) => (c && sameSensor(c.id, id) ? (c.source === 'tag' ? { ...c, used: true } : null) : c));
      setLast({ id: messId, identification: id });
      const position = await currentPosition();
      addEntry({
        request: buildRequest(messId, id, raw, user, position),
        warnings,
        state: 'wartet',
        answer: null,
        error: null,
        attempts: 0,
      });
    },
    [addEntry, setPending, updateChosen, user],
  );

  /** An assigned measurement: a doubtful value waits for "send anyway". */
  const assign = useCallback(
    (raw: RawMeasurement, id: Identification) => {
      const warnings = warningsOf(raw);
      if (warnings.includes('unplausibel')) {
        setPending({ reason: 'bestaetigen', raw, id, warnings });
        return;
      }
      void complete(raw, id, warnings);
    },
    [complete, setPending],
  );

  /** The sensor of the next measurement - one that waits for it gets it now. */
  const choose = useCallback(
    (next: Chosen) => {
      updateChosen(() => next);
      const waiting = pendingRef.current;
      if (waiting?.reason === 'identifizieren') {
        assign(waiting.raw, next.id);
      }
    },
    [assign, updateChosen],
  );

  const onMeasurement = useCallback(
    (raw: RawMeasurement) => {
      if (raw.trigger === 'taster') {
        navigator.vibrate?.(120);
      }
      // A tag on the band when measured beats what was chosen before.
      const tag = tagIdentification(raw.tagUid, raw.tagText, projectRef.current);
      const current = chosenRef.current?.id ?? null;
      if (tag && current && !sameSensor(tag, current)) {
        setPending({ reason: 'konflikt', raw, tag, chosen: current });
        return;
      }
      const id = tag ?? current;
      if (!id) {
        setPending({ reason: 'identifizieren', raw });
        return;
      }
      // The tag's identification (method nfc, its UID) - with the band chosen if the tag has none.
      assign(raw, tag ? { ...tag, band: tag.band ?? current?.band ?? null } : id);
    },
    [assign, setPending],
  );

  /** A tag laid on the module names the sensor; taken off, a used one is gone. */
  const onTag = useCallback(
    (tag: TagOnModule | null) => {
      if (!tag) {
        setTagNotice(null);
        updateChosen((c) => (c?.source === 'tag' && c.used ? null : c));
        return;
      }
      const id = tagIdentification(tag.uid, tag.text, projectRef.current);
      if (!id) {
        setTagNotice(parseTagText(tag.text).kind === 'sensor' ? 'ohne_projekt' : 'unlesbar');
        return;
      }
      setTagNotice(null);
      if (id.projekt !== projectRef.current) {
        changeProject(id.projekt);
      }
      choose({ id, source: 'tag', used: false });
    },
    [changeProject, choose, updateChosen],
  );

  const module = useModule({ onMeasurement, onTag });

  const chooseSensor = useCallback(
    (sensor: string, band: string | null) => {
      const projekt = projectRef.current;
      if (projekt) {
        choose({
          id: { projekt, sensor, band, method: 'manuell', tagUid: null, tagText: null },
          source: 'manuell',
          used: false,
        });
      }
    },
    [choose],
  );

  /** "Gleichen Sensor nochmal messen". */
  const measureAgain = useCallback(() => {
    if (!last) {
      return;
    }
    changeProject(last.identification.projekt);
    choose({ id: { ...last.identification, method: 'manuell' }, source: 'manuell', used: false });
  }, [changeProject, choose, last]);

  const resolveConflict = useCallback(
    (use: 'tag' | 'chosen') => {
      if (pending?.reason === 'konflikt') {
        assign(pending.raw, use === 'tag' ? pending.tag : pending.chosen);
      }
    },
    [assign, pending],
  );

  const confirm = useCallback(() => {
    if (pending?.reason === 'bestaetigen') {
      void complete(pending.raw, pending.id, pending.warnings);
    }
  }, [complete, pending]);

  const discard = useCallback(() => setPending(null), [setPending]);
  const clearChosen = useCallback(() => updateChosen(() => null), [updateChosen]);

  return {
    module,
    catalog,
    log,
    project,
    setProject: changeProject,
    chosen,
    clearChosen,
    chooseSensor,
    pending,
    resolveConflict,
    confirm,
    discard,
    last,
    measureAgain,
    tagNotice,
  };
};
