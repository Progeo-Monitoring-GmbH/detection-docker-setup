import { useEffect, useState } from 'react';
import ConfigSectionCards from './ConfigSectionCards';
import {
  canGenerate,
  modelChoices,
  type AirtableUploadState,
  type ProfileAssignment,
  type ProvisionLocation,
} from './deviceProvision';
import {
  addableSections,
  provisionSections,
  type SectionContext,
} from './deviceProvisionSections';
import {
  ProvisionActions,
  ProvisionConfigView,
  ProvisionModelSelect,
  ProvisionThresholdNotes,
} from './DeviceProvisionParts';
import ProvisionAirtableUpload from './ProvisionAirtableUpload';
import ProvisionProfile from './ProvisionProfile';

/** The form of "Gerät hinzufügen" for a known location: device type, config cards, generate and confirm. */
const ProvisionForm = ({
  context,
  location,
  loading,
  confirmed,
  onGenerate,
  onConfirm,
  assignment,
  airtableUpload,
}: {
  context: SectionContext;
  location: ProvisionLocation;
  loading: boolean;
  confirmed: boolean;
  onGenerate: () => void;
  onConfirm: () => void;
  assignment: ProfileAssignment;
  /** The Airtable upload's first state after confirming (null: off). */
  airtableUpload: AirtableUploadState | null;
}) => {
  const {
    settings,
    preview,
    isM5,
    isStaff,
    locationModel,
    models,
    m5Model,
    apply,
  } = context;
  const [showConfigQr, setShowConfigQr] = useState(false);
  const [showConfig, setShowConfig] = useState(false);

  // A new (or no) config: its QR code is generated again on request.
  useEffect(() => setShowConfigQr(false), [preview]);

  return (
    <>
      <ProvisionModelSelect
        value={settings.model}
        options={modelChoices(
          locationModel,
          settings.model,
          models,
          m5Model,
          isStaff,
        )}
        locationModel={locationModel}
        disabled={loading}
        onChange={(model) => apply({ model })}
      />

      <ConfigSectionCards
        testId="device-provision-sections"
        sections={provisionSections(context)}
        addable={addableSections(context)}
        disabled={loading}
      />

      {isM5 && (
        <ProvisionThresholdNotes
          threshold={settings.threshold_mv}
          locationThreshold={location.alarm_threshold ?? null}
        />
      )}

      <ProvisionActions
        preview={preview}
        loading={loading}
        confirmed={confirmed}
        generateDisabled={loading || !canGenerate(settings, isM5)}
        onGenerate={onGenerate}
        showConfig={showConfig}
        showConfigQr={showConfigQr}
        onToggleConfig={() => setShowConfig((shown) => !shown)}
        onShowConfigQr={() => setShowConfigQr(true)}
        onConfirm={onConfirm}
      />

      <ProvisionProfile
        preview={preview}
        confirmed={confirmed}
        loading={loading}
        assignment={assignment}
      />

      {confirmed && preview && airtableUpload && (
        <ProvisionAirtableUpload
          deviceHash={preview.device_hash}
          initial={airtableUpload}
        />
      )}

      {preview && (showConfig || showConfigQr) && (
        <ProvisionConfigView
          preview={preview}
          showConfig={showConfig}
          showConfigQr={showConfigQr}
        />
      )}
    </>
  );
};

export default ProvisionForm;
