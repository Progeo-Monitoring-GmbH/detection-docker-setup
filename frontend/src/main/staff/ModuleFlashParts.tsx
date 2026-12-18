import { Alert, Button, Form, Modal, ProgressBar, Spinner } from 'react-bootstrap';
import { CheckCircleFill, Usb } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import type { MeasuringModule } from './measuringModules';
import { type FlashResult, type FlashStep, STEPS } from './moduleFlashSteps';
import type { FlashChip, FlashPhase } from './useModuleFlash';
import type { ModuleFlashChoices } from './useModuleFlashChoices';

/** The pieces of ModuleFlashModal. */

/** The chip connected - and whether the inventory knows the module (retired, firmware) or not. */
export const FlashChipAlert = ({ chip, known }: { chip: FlashChip; known: MeasuringModule | undefined }) => {
  const { t } = useTranslation();
  const retired = !!known?.ausgemustert_am;
  const knownText = () =>
    retired
      ? t('mf_module_retired')
      : t('mf_module_known', { name: known!.name || chip.moduleId, firmware: known!.firmware ?? '–' });
  return (
    <Alert variant={retired ? 'warning' : 'light'} data-testid="module-flash-chip">
      <strong>{t('mf_module', { modul: chip.moduleId })}</strong> · {chip.chip} · MAC {chip.mac}
      <div>{known ? knownText() : t('mf_module_new')}</div>
    </Alert>
  );
};

/** The configuration and the firmware to flash. */
export const FlashChooseForm = ({ choices }: { choices: ModuleFlashChoices }) => {
  const { t } = useTranslation();
  const { configs, firmware, configId, setConfigId, bundleId, setBundleId, activeConfigs, chosenConfig } = choices;
  return (
    <Form className="fs-form" onSubmit={(event) => event.preventDefault()}>
      <Form.Group>
        <Form.Label>{t('mf_field_config')}</Form.Label>
        <Form.Select
          value={configId ?? ''}
          onChange={(event) => setConfigId(event.target.value ? Number(event.target.value) : null)}
          data-testid="module-flash-config"
        >
          <option value="">{t('mf_choose')}</option>
          {activeConfigs.map((config) => (
            <option key={config.id} value={config.id}>
              {config.name} (v{config.version})
            </option>
          ))}
        </Form.Select>
        {chosenConfig && (
          <Form.Text>
            {t('mf_config_networks', { names: chosenConfig.wlan.map((network) => network.ssid).join(', ') || '–' })}
          </Form.Text>
        )}
        {configs && activeConfigs.length === 0 && <Form.Text>{t('mf_no_configs')}</Form.Text>}
      </Form.Group>
      <Form.Group>
        <Form.Label>{t('mf_field_firmware')}</Form.Label>
        <Form.Select
          value={bundleId ?? ''}
          onChange={(event) => setBundleId(event.target.value || null)}
          data-testid="module-flash-bundle"
        >
          <option value="">{t('mf_choose')}</option>
          {firmware?.bundles.map((bundle) => (
            <option key={bundle.id} value={bundle.id}>
              {bundle.firmware ?? bundle.id}
              {bundle.latest_in.length ? ` (${bundle.latest_in.join(', ')})` : ''}
            </option>
          ))}
        </Form.Select>
        {firmware && firmware.bundles.length === 0 && <Form.Text>{t('mf_no_firmware')}</Form.Text>}
      </Form.Group>
    </Form>
  );
};

/** The current step bold, the ones before ticked, the ones after muted. */
const stepClass = (current: boolean, done: boolean) => {
  if (current) return 'fw-bold';
  return done ? '' : 'text-muted';
};

/** The flash steps - with the progress of writing the images. */
export const FlashStepList = ({
  phase,
  step,
  progress,
}: {
  phase: FlashPhase;
  step: FlashStep;
  progress: number;
}) => {
  const { t } = useTranslation();
  const now = STEPS.indexOf(step);
  const percent = Math.round(progress * 100);
  return (
    <ol className="mb-3" data-testid="module-flash-steps">
      {STEPS.map((name, index) => {
        const done = phase === 'done' || index < now;
        return (
          <li key={name} className={stepClass(index === now && phase !== 'done', done)}>
            {done && <CheckCircleFill className="text-success me-1" size={12} />}
            {t(`mf_step_${name}`)}
            {name === 'write' && index === now && phase === 'flashing' && (
              <ProgressBar now={percent} label={`${percent} %`} className="mt-1" />
            )}
          </li>
        );
      })}
    </ol>
  );
};

/** The module flashed: firmware, configuration, networks. */
export const FlashDoneAlert = ({ result, moduleId }: { result: FlashResult; moduleId: string | undefined }) => {
  const { t } = useTranslation();
  return (
    <Alert variant="success" data-testid="module-flash-done">
      {t('mf_done', {
        modul: moduleId,
        fw: result.fw,
        config: result.config,
        networks: result.wlan.join(', ') || '–',
      })}
    </Alert>
  );
};

/** The chip's log while connecting - folded. */
export const FlashLog = ({ log }: { log: string[] }) => {
  const { t } = useTranslation();
  if (log.length === 0) {
    return null;
  }
  return (
    <details className="mt-2">
      <summary>{t('mf_log')}</summary>
      <pre className="small mb-0" style={{ maxHeight: 200, overflow: 'auto' }} data-testid="module-flash-log">
        {log.join('\n')}
      </pre>
    </details>
  );
};

/** Close/cancel, then connect, flash or pick the port again - as the phase asks. */
export const FlashFooter = ({
  phase,
  busy,
  canFlash,
  moduleId,
  onClose,
  onConnect,
  onFlash,
  onPickAgain,
}: {
  phase: FlashPhase;
  busy: boolean;
  canFlash: boolean;
  moduleId: string | undefined;
  onClose: () => void;
  onConnect: () => void;
  onFlash: () => void;
  onPickAgain: () => void;
}) => {
  const { t } = useTranslation();
  return (
    <Modal.Footer>
      <Button variant="outline-secondary" onClick={onClose} disabled={busy} data-testid="module-flash-close">
        {phase === 'done' ? t('mf_close') : t('fs_cancel')}
      </Button>
      {(phase === 'connect' || phase === 'connecting') && (
        <Button variant="primary" onClick={onConnect} disabled={busy} data-testid="module-flash-connect">
          {phase === 'connecting' ? <Spinner size="sm" className="me-2" /> : <Usb className="me-2" />}
          {t('mf_connect')}
        </Button>
      )}
      {phase === 'choose' && (
        <Button variant="primary" onClick={onFlash} disabled={!canFlash} data-testid="module-flash-start">
          {t('mf_flash', { modul: moduleId })}
        </Button>
      )}
      {phase === 'reconnect' && (
        <Button variant="primary" onClick={onPickAgain} data-testid="module-flash-pick-again">
          <Usb className="me-2" />
          {t('mf_pick_again')}
        </Button>
      )}
    </Modal.Footer>
  );
};
