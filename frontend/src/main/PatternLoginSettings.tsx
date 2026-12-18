import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';

import PatternPad from '../components/auth/PatternPad';
import LabeledInput from '../components/ui/kit/LabeledInput';
import PillButton from '../components/ui/kit/PillButton';
import { type PatternLogin, type PatternLoginStatus, type PatternStep, usePatternLogin } from './usePatternLogin';
import './TwoFactorSettings.css';

/** The panel's title per step. */
const STEP_TITLES: Record<Exclude<PatternStep, 'idle'>, string> = {
  draw: 'pattern_step_draw',
  repeat: 'pattern_step_repeat',
  confirm: 'pattern_step_confirm',
};

/** On or off, what the pattern login is for, and whether this server offers it. */
const PatternStatusHead = ({ status }: { status: PatternLoginStatus }) => {
  const { t } = useTranslation();
  return (
    <>
      <div className="tfa-status-row">
        <span className={status.set ? 'tfa-status tfa-status--on' : 'tfa-status'} data-testid="pattern-settings-status">
          {status.set ? t('pattern_status_on') : t('pattern_status_off')}
        </span>
      </div>
      <p className="tfa-hint">{t('pattern_intro', { min: status.min_points })}</p>
      {!status.available && (
        <p className="tfa-hint tfa-hint--alert" data-testid="pattern-settings-unavailable">{t('pattern_unavailable')}</p>
      )}
    </>
  );
};

/** Idle: set (or change) the pattern, or remove it. */
const PatternIdleOptions = ({ status, pattern }: { status: PatternLoginStatus; pattern: PatternLogin }) => {
  const { t } = useTranslation();
  return (
    <div className="tfa-options">
      {status.available && (
        <PillButton
          label={status.set ? t('pattern_change') : t('pattern_set')}
          onClick={() => pattern.setStep('draw')}
          disabled={pattern.busy}
          testId="pattern-settings-start"
        />
      )}
      {status.set && (
        <PillButton label={t('pattern_remove')} onClick={pattern.remove} disabled={pattern.busy} testId="pattern-settings-remove" />
      )}
    </div>
  );
};

/** Drawing the pattern twice on the pad, then the password and "save". */
const PatternPanel = ({
  pattern,
  step,
  needsPassword,
}: {
  pattern: PatternLogin;
  step: Exclude<PatternStep, 'idle'>;
  needsPassword: boolean;
}) => {
  const { t } = useTranslation();
  const { points, first, password, setPassword, error, busy } = pattern;
  const confirming = step === 'confirm';
  return (
    <div className="tfa-panel" data-testid="pattern-settings-panel" data-step={step}>
      <div className="tfa-title">{t(STEP_TITLES[step], { min: pattern.minPoints })}</div>
      <PatternPad
        points={confirming ? first : points}
        onChange={pattern.draw}
        onComplete={pattern.onComplete}
        disabled={confirming}
        tone={confirming ? 'ok' : 'idle'}
        testId="pattern-settings-pad"
      />
      {confirming && needsPassword && (
        <LabeledInput
          label={t('profile_current_password')}
          value={password}
          onChange={setPassword}
          type="password"
          autoComplete="current-password"
          testId="pattern-settings-password"
        />
      )}
      {error && <p className="tfa-error" data-testid="pattern-settings-error">{error}</p>}
      <div className="tfa-buttons">
        {confirming && (
          <PillButton
            label={t('pattern_save')}
            variant="accent"
            onClick={pattern.save}
            disabled={busy || (needsPassword && !password)}
            testId="pattern-settings-save"
          />
        )}
        <PillButton label={t('tfa_cancel')} onClick={() => pattern.restart()} disabled={busy} testId="pattern-settings-cancel" />
      </div>
    </div>
  );
};

/**
 * "Anmeldung per Muster" in "Mein Konto": draw a pattern twice, confirm with
 * the password, or remove it. Only where the installation offers the pattern
 * login (PATTERN_LOGIN_ENABLED) - it is meant for displays on site, not as a
 * replacement of the password. A pattern exists once: the backend refuses
 * one that is somebody's already.
 */
const PatternLoginSettings = ({
  needsPassword,
  onSetChange,
}: {
  /** The user has a password: it is asked before a pattern is stored. */
  needsPassword: boolean;
  onSetChange?: (set: boolean) => void;
}) => {
  const { t } = useTranslation();
  const pattern = usePatternLogin(needsPassword, onSetChange);
  const { status, step, error } = pattern;

  if (!status) {
    return (
      <div className="d-flex align-items-center gap-2 text-muted" data-testid="pattern-settings-loading">
        <Spinner animation="border" size="sm" /> {t('profile_loading')}
      </div>
    );
  }

  return (
    <div className="tfa-settings" data-testid="pattern-settings">
      <PatternStatusHead status={status} />
      {step === 'idle' ? (
        <PatternIdleOptions status={status} pattern={pattern} />
      ) : (
        <PatternPanel pattern={pattern} step={step} needsPassword={needsPassword} />
      )}
      {step === 'idle' && error && <p className="tfa-error" data-testid="pattern-settings-error">{error}</p>}
    </div>
  );
};

export default PatternLoginSettings;
