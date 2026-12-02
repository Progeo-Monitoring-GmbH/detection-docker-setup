import { useTranslation } from 'react-i18next';
import type { NoiseProfileDraft } from './noiseProfiles';
import NoiseProfilePlot from './NoiseProfilePlot';
import { NoiseEditorActions, NoiseEditorChanges, NoiseEditorHeader, useMaskHistory } from './NoiseProfileEditorParts';
import './NoiseProfile.css';

type NoiseProfileEditorProps = {
  draft: NoiseProfileDraft;
  onChange: (draft: NoiseProfileDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  saving: boolean;
  /** The plots show the draft applied (else the raw values with its masks as lines). */
  preview: boolean;
  onPreviewChange: (preview: boolean) => void;
  /** A raw measurement's EP / WP - dashed lines in the profile plot. */
  reference?: { ep: number[]; wp: number[] } | null;
};

/**
 * Staff: a Störungsprofil being made (from the minimum EP / WP of the
 * selected period) or edited - its name and its masks as a plot whose values
 * are dragged up and down. Every manual change is listed next to
 * "Speichern" and can be undone (button, Strg + Z). Saved only with
 * "Speichern"; meanwhile the measurements preview it.
 */
const NoiseProfileEditor = ({
  draft,
  onChange,
  onSave,
  onCancel,
  saving,
  preview,
  onPreviewChange,
  reference = null,
}: NoiseProfileEditorProps) => {
  const { t } = useTranslation();
  const { history, changeMasks, undo, undoAll, onKeyDown } = useMaskHistory(draft, onChange);
  const sensors = Math.max(draft.mask_e.length, draft.mask_w.length);

  return (
    <div className="rounded-3 p-3 noise-editor" data-testid="noise-profile-editor" onKeyDown={onKeyDown}>
      <NoiseEditorHeader draft={draft} onChange={onChange} preview={preview} onPreviewChange={onPreviewChange} />

      <NoiseProfilePlot
        mask_e={draft.mask_e}
        mask_w={draft.mask_w}
        reference={reference}
        onChange={changeMasks}
        extraKeyHints={[{ id: 'undo', keys: [t('key_ctrl'), 'Z'], label: t('key_hint_undo') }]}
      />

      {/* The manual changes, newest first - next to Speichern. */}
      <div className="d-flex gap-3 flex-wrap align-items-stretch mt-3">
        <NoiseEditorChanges history={history} />
        <NoiseEditorActions
          saving={saving}
          canSave={Boolean(draft.name.trim()) && sensors > 0}
          hasChanges={history.length > 0}
          onSave={onSave}
          onUndo={undo}
          onUndoAll={undoAll}
          onCancel={onCancel}
        />
      </div>
      <div className="small text-muted mt-2" data-testid="noise-profile-editor-hint">
        {t('noise_profile_draft_hint')}
      </div>
    </div>
  );
};

export default NoiseProfileEditor;
