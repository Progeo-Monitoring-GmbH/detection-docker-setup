import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../../hooks/CoreAuthProvider';
import { formatMeters2, leadRestM, markingOf, parseMeters } from './sheetRules';
import { werkCall } from './werkCall';
import { NOMINAL_M, ROLLS_URL, type Roll, type RollType } from './werkApi';

const NEW = '__neu__';

type Choice = { pick: string; nummer: string; meters: string };

const EMPTY: Choice = { pick: '', nummer: '', meters: '' };

/** "MB-0142 · 52,50 m" (Messband: rest) / "VL-0031 · bei 569,40 m" (Vorlauf: its marking). */
const rollLabel = (roll: Roll, locale: string, t: TFunction) =>
  roll.typ === 'messband'
    ? t('mp_roll_option_tape', { nummer: roll.nummer, rest: formatMeters2(roll.rest_m ?? roll.nennlaenge_m, locale) })
    : t('mp_roll_option_lead', {
        nummer: roll.nummer,
        marking: formatMeters2(markingOf(roll), locale),
        rest: formatMeters2(leadRestM(roll), locale),
      });

type RollDialogProps = {
  /** Both rolls (the order starts) or the one to change. */
  types: RollType[];
  current: { messband: Roll | null; vorlauf: Roll | null };
  onCancel: () => void;
  onChosen: (rolls: Partial<Record<RollType, Roll>>) => void;
};

/**
 * Which rolls are in the machine (mounted while open): a roll of the register (GET /v1/werk/rollen/)
 * or a new one - Messband with its number and what is left on it, Vorlauf with
 * its number and the marking at its start (the Metrierung counts on from there).
 */
const RollDialog = ({ types, current, onCancel, onChosen }: RollDialogProps) => {
  const { t, i18n } = useTranslation();
  const auth = useAuth();
  const [rolls, setRolls] = useState<Roll[] | null>(null);
  // The rolls in use: preselected.
  const [choices, setChoices] = useState<Record<RollType, Choice>>(() => ({
    messband: { ...EMPTY, pick: current.messband?.nummer ?? '' },
    vorlauf: { ...EMPTY, pick: current.vorlauf?.nummer ?? '' },
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void werkCall<{ rollen: Roll[] }>(auth, 'get', ROLLS_URL, undefined, { leer: '0' }).then((answer) => {
      if (!alive) {
        return;
      }
      if (answer.ok) {
        setRolls(answer.data.rollen);
      } else {
        setRolls([]);
        setError(answer.meldung);
      }
    });
    return () => {
      alive = false;
    };
  }, [auth]);

  const set = (type: RollType, change: Partial<Choice>) =>
    setChoices((all) => ({ ...all, [type]: { ...all[type], ...change } }));

  /** The new roll of `type` as typed - null (with a message) if something is missing. */
  const newRoll = (type: RollType) => {
    const choice = choices[type];
    const nummer = choice.nummer.trim();
    const meters = choice.meters.trim() ? parseMeters(choice.meters) : type === 'messband' ? NOMINAL_M.messband : null;
    if (!nummer || meters == null) {
      return null;
    }
    return type === 'messband'
      ? { nummer, typ: type, nennlaenge_m: NOMINAL_M.messband, rest_m: meters }
      : { nummer, typ: type, nennlaenge_m: NOMINAL_M.vorlauf, start_metrierung_m: meters };
  };

  const ready = types.every((type) =>
    choices[type].pick === NEW ? newRoll(type) != null : Boolean(choices[type].pick),
  );

  const confirm = async () => {
    setBusy(true);
    setError(null);
    const chosen: Partial<Record<RollType, Roll>> = {};
    for (const type of types) {
      const choice = choices[type];
      if (choice.pick !== NEW) {
        const roll = rolls?.find((candidate) => candidate.nummer === choice.pick) ?? current[type];
        if (roll) {
          chosen[type] = roll;
        }
        continue;
      }
      const answer = await werkCall<Roll>(auth, 'post', ROLLS_URL, newRoll(type));
      if (answer.ok) {
        chosen[type] = answer.data;
      } else if (answer.fehler === 'rolle_vorhanden') {
        // The number (or code) exists: that roll.
        chosen[type] = (answer.body as { rolle: Roll }).rolle;
      } else {
        setError(answer.meldung);
        setBusy(false);
        return;
      }
    }
    setBusy(false);
    onChosen(chosen);
  };

  const section = (type: RollType) => {
    const choice = choices[type];
    const own = (rolls ?? []).filter((roll) => roll.typ === type);
    const shown = current[type] && !own.some((roll) => roll.nummer === current[type]?.nummer) ? [current[type] as Roll, ...own] : own;
    return (
      <fieldset key={type} className="mp-roll-section" data-testid="production-roll-section" data-test-key={type}>
        <legend>{t(type === 'messband' ? 'mp_roll_tape' : 'mp_roll_lead')}</legend>
        <Form.Select
          value={choice.pick}
          onChange={(event) => set(type, { pick: event.target.value })}
          aria-label={t(type === 'messband' ? 'mp_roll_tape' : 'mp_roll_lead')}
          data-testid="production-roll-pick"
          data-test-key={type}
        >
          <option value="">{t('mp_roll_pick')}</option>
          {shown.map((roll) => (
            <option key={roll.nummer} value={roll.nummer}>
              {rollLabel(roll, i18n.language, t)}
            </option>
          ))}
          <option value={NEW}>{t('mp_roll_new')}</option>
        </Form.Select>
        {choice.pick === NEW && (
          <div className="mp-roll-new">
            <Form.Group>
              <Form.Label>{t('mp_roll_number')}</Form.Label>
              <Form.Control
                value={choice.nummer}
                maxLength={32}
                onChange={(event) => set(type, { nummer: event.target.value })}
                data-testid="production-roll-number"
                data-test-key={type}
              />
            </Form.Group>
            <Form.Group>
              <Form.Label>{t(type === 'messband' ? 'mp_roll_rest' : 'mp_roll_start')}</Form.Label>
              <Form.Control
                value={choice.meters}
                inputMode="decimal"
                placeholder={type === 'messband' ? formatMeters2(NOMINAL_M.messband, i18n.language) : ''}
                onChange={(event) => set(type, { meters: event.target.value })}
                data-testid="production-roll-meters"
                data-test-key={type}
              />
            </Form.Group>
          </div>
        )}
      </fieldset>
    );
  };

  return (
    <Modal show onHide={onCancel} centered dialogClassName="mp-roll-modal" data-testid="production-roll-dialog">
      <Modal.Header closeButton>
        <Modal.Title>{t(types.length > 1 ? 'mp_roll_title' : 'mp_roll_change_title')}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="mp-muted">{t(types.length > 1 ? 'mp_roll_hint' : 'mp_roll_change_hint')}</p>
        {rolls == null ? <Spinner size="sm" /> : types.map(section)}
        {error && <div className="ms-notice ms-notice--error">{error}</div>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onCancel}>
          {t('mp_cancel')}
        </Button>
        <Button
          variant="primary"
          disabled={!ready || busy}
          onClick={() => void confirm()}
          data-testid="production-roll-confirm"
        >
          {busy ? <Spinner size="sm" /> : t('mp_roll_confirm')}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default RollDialog;
