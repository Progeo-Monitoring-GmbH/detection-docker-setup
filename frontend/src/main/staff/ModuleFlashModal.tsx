import { Alert } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { FactorySensorModal } from './FactorySensorModalFrame';
import type { MeasuringModule } from './measuringModules';
import {
  FlashChipAlert,
  FlashChooseForm,
  FlashDoneAlert,
  FlashFooter,
  FlashLog,
  FlashStepList,
} from './ModuleFlashParts';
import { type FlashPhase, useModuleFlash } from './useModuleFlash';
import { useModuleFlashChoices } from './useModuleFlashChoices';

type Props = {
  /** The inventory - to name the module the chip turns out to be. */
  modules: MeasuringModule[];
  onHide: () => void;
  /** A module was flashed (or tried): the inventory is out of date. */
  onFlashed: () => void;
};

export const hasWebSerial = () => typeof navigator !== 'undefined' && 'serial' in navigator;

/** The phases that show the flash steps. */
const STEP_PHASES = new Set<FlashPhase>(['flashing', 'reconnect', 'failed', 'done']);

/**
 * Flash a display measuring module (ESP32S3_LCD349_Rx) over USB (Chrome/Edge,
 * Web Serial): connect - the chip names the module (ID from its MAC) -, pick
 * a configuration and the firmware, then: bundle checked, the backend makes
 * the module's token and config line, the images written, the module
 * rebooted and configured over its console, the result reported. The config
 * line (token, passwords) only lives in useModuleFlash's variables.
 */
const ModuleFlashModal = ({ modules, onHide, onFlashed }: Props) => {
  const { t } = useTranslation();
  const flow = useModuleFlash(onHide, onFlashed);
  const choices = useModuleFlashChoices(flow.setError);
  const { phase, chip, step, result, error, log } = flow;
  const { chosenConfig, chosenBundle } = choices;

  const known = chip ? modules.find((module) => module.modul === chip.moduleId) : undefined;
  const retired = !!known?.ausgemustert_am;

  const footer = (
    <FlashFooter
      phase={phase}
      busy={flow.busy}
      canFlash={Boolean(chosenConfig && chosenBundle && !retired)}
      moduleId={chip?.moduleId}
      onClose={flow.close}
      onConnect={() => void flow.connect()}
      onFlash={() => void flow.flash(chosenConfig, chosenBundle)}
      onPickAgain={() => void flow.pickAgain()}
    />
  );

  return (
    <FactorySensorModal title={t('mf_title')} testId="module-flash-modal" onHide={flow.close} footer={footer}>
      <p className="staff-insights-subtitle">{t('mf_intro')}</p>
      {chip && <FlashChipAlert chip={chip} known={known} />}
      {phase === 'choose' && <FlashChooseForm choices={choices} />}
      {STEP_PHASES.has(phase) && step && <FlashStepList phase={phase} step={step} progress={flow.progress} />}
      {phase === 'reconnect' && (
        <Alert variant="warning" data-testid="module-flash-reconnect">
          {t('mf_reconnect_hint')}
        </Alert>
      )}
      {phase === 'done' && result && <FlashDoneAlert result={result} moduleId={chip?.moduleId} />}
      {error && (
        <Alert variant="danger" data-testid="module-flash-error">
          {error}
        </Alert>
      )}
      <FlashLog log={log} />
    </FactorySensorModal>
  );
};

export default ModuleFlashModal;
