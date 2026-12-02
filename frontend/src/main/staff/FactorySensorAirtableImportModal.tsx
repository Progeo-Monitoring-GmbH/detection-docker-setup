import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { importable } from './factorySensors';
import {
  ImportPreview,
  ImportProjectSelect,
  importSubmitLabel,
} from './FactorySensorImportParts';
import {
  FactorySensorModal,
  FactorySensorModalError,
  FactorySensorModalFooter,
} from './FactorySensorModalFrame';
import { useAirtableImport } from './useAirtableImport';
import './FactorySensorsView.css';

type Props = {
  /** The project to start with (the page's filter), else none. */
  projekt?: string;
  onHide: () => void;
  onImported: () => void;
};

/**
 * Creates dm sensors from the Airtable table "dm Sensoren", one project at a
 * time: pick the project (its production orders in Airtable), see what the
 * import does with each row (new / link / present / skipped and why), then
 * import. Airtable has no R_Werk - the sensors get it from the factory app.
 */
const FactorySensorAirtableImportModal = ({
  projekt: initialProject,
  onHide,
  onImported,
}: Props) => {
  const { t } = useTranslation();
  const importer = useAirtableImport(initialProject, onImported);
  const { preview, loading, saving, error } = importer;
  const counts = preview?.kennzahlen;
  const total = importable(preview);

  return (
    <FactorySensorModal
      title={t('fs_import_title')}
      testId="factory-sensor-import"
      onHide={onHide}
      footer={
        <FactorySensorModalFooter
          onHide={onHide}
          onSubmit={importer.send}
          disabled={saving || loading || total === 0}
          saving={saving}
          label={importSubmitLabel(t, counts)}
          testId="factory-sensor-import-submit"
        />
      }
    >
      <div className="staff-insights-subtitle mb-3">{t('fs_import_hint')}</div>
      <ImportProjectSelect
        projects={importer.projects}
        project={importer.project}
        onChoose={importer.choose}
      />
      {loading && (
        <div className="fs-import-loading">
          <Spinner size="sm" className="me-2" />
          {t('fs_import_loading')}
        </div>
      )}
      {preview && counts && (
        <ImportPreview
          preview={preview}
          filter={importer.filter}
          setFilter={importer.setFilter}
        />
      )}
      {error && (
        <FactorySensorModalError testId="factory-sensor-import-error">
          {error}
        </FactorySensorModalError>
      )}
    </FactorySensorModal>
  );
};

export default FactorySensorAirtableImportModal;
