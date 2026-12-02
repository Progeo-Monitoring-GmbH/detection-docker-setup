import { useState } from 'react';
import { Button, Form, Modal, Spinner } from 'react-bootstrap';
import { Copy } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import LocationPicker from '../location/LocationPicker';
import usePickableLocations from '../location/usePickableLocations';
import { childTestId, repeatedTestId } from '../../testIds';
import { limitationLabel } from './heatLimitations';
import type { HeatLimitation } from './sensorHeatmapTypes';
import { useHeatLimitationCopySource } from './useHeatLimitationCopySource';

type CopySource = ReturnType<typeof useHeatLimitationCopySource>;

/** The source plan, when the project has more than one. */
const CopyPlanSelect = ({ copy, disabled, testId }: { copy: CopySource; disabled: boolean; testId: string }) => {
  const { t } = useTranslation();
  return (
    <Form.Group>
      <Form.Label htmlFor="heat-limit-copy-plan">{t('heat_limit_copy_plan')}</Form.Label>
      <Form.Select
        id="heat-limit-copy-plan"
        value={copy.planId ?? ''}
        disabled={disabled}
        onChange={(event) => copy.selectPlan(Number(event.target.value))}
        data-testid={childTestId(testId, 'plan')}
      >
        {copy.sourcePlans.map((plan) => (
          <option key={plan.id} value={plan.id}>
            {plan.name || `#${plan.id}`}
          </option>
        ))}
      </Form.Select>
    </Form.Group>
  );
};

/** The source plan's areas with name and point count, to (un)check. */
const CopyAreaChecks = ({ copy, disabled, testId }: { copy: CopySource; disabled: boolean; testId: string }) => {
  const { t } = useTranslation();
  const { areas } = copy;
  return (
    <div>
      <div className="small text-muted mb-1">{t('heat_limit_copy_areas')}</div>
      {areas.length === 0 ? (
        <div className="small text-muted" data-testid={childTestId(testId, 'empty')}>
          {t('heat_limit_copy_empty')}
        </div>
      ) : (
        <div className="d-flex flex-column gap-2">
          {areas.map((area) => (
            <Form.Check
              key={area.id}
              type="checkbox"
              id={`heat-limit-copy-area-${area.id}`}
              checked={copy.selected.includes(area.id)}
              disabled={disabled}
              onChange={(event) => copy.toggle(area.id, event.target.checked)}
              {...repeatedTestId(`${testId}-area`, area.id)}
              label={
                <span>
                  {limitationLabel(areas, area, t)}
                  <span className="text-muted small ms-2">
                    {t('heat_limit_copy_points', { count: area.points.length })}
                  </span>
                </span>
              }
            />
          ))}
        </div>
      )}
    </div>
  );
};

/** The project to copy from (the shared searchable LocationPicker). */
const CopySourcePicker = ({ copy, disabled, testId }: { copy: CopySource; disabled: boolean; testId: string }) => {
  const { t } = useTranslation();
  // Once per opening - the modal is mounted for one copy.
  const { locations, locationsLoading } = usePickableLocations('heat_limit_copy_locations_failed');
  return (
    <Form.Group>
      <Form.Label htmlFor="heat-limit-copy-source">{t('heat_limit_copy_source')}</Form.Label>
      <LocationPicker
        id="heat-limit-copy-source"
        locations={locations}
        value={copy.sourceId}
        onChange={copy.selectSource}
        loading={locationsLoading}
        disabled={disabled}
        testId={childTestId(testId, 'source')}
      />
    </Form.Group>
  );
};

/** Cancel and "Copy" (with the number of picked areas). */
const CopyPickerFooter = ({
  copying,
  count,
  onCancel,
  onConfirm,
  testId,
}: {
  copying: boolean;
  count: number;
  onCancel: () => void;
  onConfirm: () => void;
  testId: string;
}) => {
  const { t } = useTranslation();
  return (
    <Modal.Footer>
      <Button variant="outline-secondary" onClick={onCancel} disabled={copying} data-testid={childTestId(testId, 'cancel')}>
        {t('heat_limit_cancel')}
      </Button>
      <Button
        variant="primary"
        onClick={onConfirm}
        disabled={copying || count === 0}
        data-testid={childTestId(testId, 'confirm')}
      >
        {copying ? <Spinner size="sm" animation="border" className="me-1" /> : <Copy className="me-1" />}
        {t('heat_limit_copy_confirm', { count })}
      </Button>
    </Modal.Footer>
  );
};

type HeatLimitationCopyPickerProps = {
  onClose: () => void;
  /** Copies the picked areas into the current plan; false if one failed. */
  onCopy: (areas: HeatLimitation[]) => Promise<boolean>;
  /** data-testid of the modal; its parts are "<testId>-source", "-plan", "-area" (key: area id), "-cancel", "-confirm". */
  testId?: string;
};

/**
 * "Copy from existing project": the modal behind the bar's copy button, with
 * the shared searchable LocationPicker for the source project
 * (GET /v1/location/min/), the source Lageplans (GET
 * /v1/location/<pk>/heat-limitations/) and their areas with name and point
 * count - all preselected, so copying all is one click while unchecking
 * leaves just the wanted ones. The parent mounts it per opening, so the
 * source picker starts empty again after it closes.
 */
const HeatLimitationCopyPicker = ({ onClose, onCopy, testId = 'heat-limit-copy-dialog' }: HeatLimitationCopyPickerProps) => {
  const { t } = useTranslation();
  const copy = useHeatLimitationCopySource();
  const { source, sourceLoading, chosen } = copy;
  const [copying, setCopying] = useState(false);

  const close = () => {
    if (!copying) {
      onClose();
    }
  };

  const submit = async () => {
    if (!chosen.length || copying) {
      return;
    }
    setCopying(true);
    const copied = await onCopy(chosen);
    setCopying(false);
    if (copied) {
      onClose();
    }
  };

  return (
    <Modal show onHide={close} centered data-testid={testId}>
      <Modal.Header closeButton>
        <Modal.Title>{t('heat_limit_copy')}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="d-flex flex-column gap-3">
        <CopySourcePicker copy={copy} disabled={copying} testId={testId} />

        {sourceLoading && (
          <div className="text-center py-2" data-testid={childTestId(testId, 'loading')}>
            <Spinner animation="border" size="sm" />
          </div>
        )}

        {!sourceLoading && source && copy.sourcePlans.length > 1 && (
          <CopyPlanSelect copy={copy} disabled={copying} testId={testId} />
        )}

        {!sourceLoading && source && <CopyAreaChecks copy={copy} disabled={copying} testId={testId} />}
      </Modal.Body>
      <CopyPickerFooter
        copying={copying}
        count={chosen.length}
        onCancel={close}
        onConfirm={() => void submit()}
        testId={testId}
      />
    </Modal>
  );
};

export default HeatLimitationCopyPicker;
