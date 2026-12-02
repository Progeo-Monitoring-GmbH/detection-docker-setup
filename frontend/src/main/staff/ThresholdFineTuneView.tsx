import { ChoiceProvider } from './ThresholdFineTuneCells';
import {
  ConfirmApplyModal,
  ConfirmRemoveModal,
} from './ThresholdFineTuneModals';
import {
  FileSelect,
  FineTuneAlerts,
  FineTuneHead,
  FineTuneTable,
  ReloadButton,
} from './ThresholdFineTuneParts';
import { bufferOf } from './thresholdFineTuneModel';
import {
  useFineTuneChoices,
  useFineTuneMutations,
  useFineTuneRows,
  useFineTuneSource,
  useFineTuneStatus,
} from './useThresholdFineTune';
import './StaffInsights.css';
import './ThresholdFineTuneView.css';

// The helpers the spec checks live in the model.
export {
  initialThreshold,
  marginLevel,
  safetyMargin,
  sliderMarks,
  sliderPosition,
  sliderRange,
} from './thresholdFineTuneModel';

/**
 * Staff (Systemverwaltung, module_admin_thresholds): the findings of
 * `manage.py fine_tune_thresholds` - per location the true maximum, the
 * proposed global alarm threshold and its safety margin above the maximum.
 * The threshold is picked on a slider (the margin follows), the selected
 * rows are applied (the backend checks nothing changed since the scan), and
 * entries that shouldn't be tuned are removed from the file.
 */
const ThresholdFineTuneView = () => {
  const status = useFineTuneStatus();
  const choices = useFineTuneChoices();
  const source = useFineTuneSource(status, choices);
  const { findings, loading } = source;
  const rows = useFineTuneRows(findings, choices);
  const mutations = useFineTuneMutations(status, choices, source);

  return (
    <ChoiceProvider
      chosen={choices.chosen}
      choose={choices.choose}
      buffer={bufferOf(findings)}
    >
      <div className="staff-insights" data-testid="page-threshold-fine-tune">
        <FineTuneHead findings={findings}>
          <FileSelect
            files={source.files}
            file={source.file}
            onChange={source.setFile}
          />
          <ReloadButton
            loading={loading}
            onClick={() => {
              void source.loadFiles();
              void source.loadFindings();
            }}
          />
        </FineTuneHead>

        <FineTuneAlerts
          status={status}
          findings={findings}
          files={source.files}
        />

        {findings && (
          <FineTuneTable
            findings={findings}
            rows={rows}
            choices={choices}
            mutations={mutations}
            loading={loading}
          />
        )}

        <FineTuneDialogs mutations={mutations} />
      </div>
    </ChoiceProvider>
  );
};

/** Asking before the selected rows are applied or removed from the file. */
const FineTuneDialogs = ({ mutations }: { mutations: ReturnType<typeof useFineTuneMutations> }) => (
  <>
    <ConfirmApplyModal
      rows={mutations.confirmApply}
      busy={mutations.busy}
      onConfirm={() => void mutations.apply()}
      onHide={() => mutations.setConfirmApply(null)}
    />
    <ConfirmRemoveModal
      rows={mutations.confirmRemove}
      busy={mutations.busy}
      onConfirm={() => void mutations.remove()}
      onHide={() => mutations.setConfirmRemove(null)}
    />
  </>
);

export default ThresholdFineTuneView;
