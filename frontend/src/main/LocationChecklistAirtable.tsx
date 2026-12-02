import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showErrorBar,
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import ConfirmDialog from '../components/ui/kit/ConfirmDialog';
import { repeatedTestId } from '../testIds';
import { acceptedChanges } from './locationChecklistModel';
import type {
  AirtableChange,
  AirtableLink,
  Readiness,
} from './locationChecklistModel';

/** The Airtable field's label ("Produkt", "Adresse", ...), the raw name as fallback. */
const useFieldLabel = () => {
  const { t } = useTranslation();
  return (field: string) =>
    t(`readiness_airtable_field_${field}`, { defaultValue: field });
};

/** The changes Airtable would make, to confirm - and the ones denied. */
const useAirtablePreview = () => {
  const [airtablePreview, setAirtablePreview] = useState<{
    id: number;
    changes: AirtableChange[];
  } | null>(null);
  const [deniedFields, setDeniedFields] = useState<Set<string>>(new Set());

  const showPreview = (id: number, changes: AirtableChange[]) => {
    setDeniedFields(new Set());
    setAirtablePreview({ id, changes });
  };

  const toggleDenied = (field: string) =>
    setDeniedFields((current) => {
      const next = new Set(current);
      if (next.has(field)) {
        next.delete(field);
      } else {
        next.add(field);
      }
      return next;
    });

  return {
    airtablePreview,
    showPreview,
    closePreview: () => setAirtablePreview(null),
    deniedFields,
    toggleDenied,
  };
};

/** The snackbars of the Airtable fix. */
const useAirtableNotices = () => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const fieldLabel = useFieldLabel();
  // The preview's answer when there is nothing to confirm.
  const nothingToConfirm = (linked: AirtableLink | undefined) => {
    if (linked?.status === 'not_found') {
      showErrorBar(
        enqueueSnackbar,
        t('readiness_airtable_not_found', {
          project: linked.project_id ?? '–',
        }),
      );
    } else {
      showSuccessBar(enqueueSnackbar, t('readiness_airtable_unchanged'));
    }
  };
  // What was saved - and what not, Airtable having another value by now.
  const saved = (linked: AirtableLink | undefined) => {
    if (linked?.fields.length) {
      showSuccessBar(
        enqueueSnackbar,
        t('readiness_airtable_updated', {
          fields: linked.fields.map(fieldLabel).join(', '),
        }),
      );
    }
    if (linked?.skipped?.length) {
      showErrorBar(
        enqueueSnackbar,
        t('readiness_airtable_skipped', {
          fields: linked.skipped.map(fieldLabel).join(', '),
        }),
      );
    }
  };
  const failed = (error: unknown) =>
    showRequestError(enqueueSnackbar, t('readiness_airtable_failed'), error);
  return { nothingToConfirm, saved, failed };
};

/**
 * "Beheben" of the Airtable check: 1. preview what the location's Airtable
 * project would change, 2. save the confirmed changes and check again.
 */
export const useAirtableFix = (
  applyReadiness: (id: number, data: Readiness) => void,
) => {
  const auth = useAuth();
  const notices = useAirtableNotices();
  const [linkingAirtable, setLinkingAirtable] = useState(false);
  const preview = useAirtablePreview();

  const onFailed = (error: unknown) => {
    setLinkingAirtable(false);
    notices.failed(error);
  };

  // "Beheben" of the Airtable check, 1: the project by the location's
  // number and what it would change - nothing saved before it is confirmed.
  const previewAirtable = (id: number) => {
    setLinkingAirtable(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${id}/readiness/airtable/`,
      {},
      (response) => {
        setLinkingAirtable(false);
        const linked = response?.data?.airtable as AirtableLink | undefined;
        if (linked?.status === 'preview' && linked.changes.length) {
          preview.showPreview(id, linked.changes);
        } else {
          notices.nothingToConfirm(linked);
        }
      },
      onFailed,
    );
  };

  // 2: the confirmed changes saved - and the location checked again.
  const confirmAirtable = () => {
    if (!preview.airtablePreview) {
      return;
    }
    const { id, changes } = preview.airtablePreview;
    setLinkingAirtable(true);
    void axiosConfig.perform_post(
      auth,
      `/v1/location/${id}/readiness/airtable/`,
      { accept: acceptedChanges(changes, preview.deniedFields) },
      (response) => {
        const data = response?.data as Readiness;
        setLinkingAirtable(false);
        preview.closePreview();
        applyReadiness(id, data);
        notices.saved(data.airtable);
      },
      onFailed,
    );
  };

  return { ...preview, linkingAirtable, previewAirtable, confirmAirtable };
};

type AirtableFix = ReturnType<typeof useAirtableFix>;

/** One change to confirm: checkbox, field, old value -> Airtable's. */
const ChangeRow = ({
  change,
  fix,
}: {
  change: AirtableChange;
  fix: AirtableFix;
}) => {
  const fieldLabel = useFieldLabel();
  return (
    <label
      className="checklist-airtable-change"
      {...repeatedTestId('checklist-airtable-change', change.field)}
    >
      <input
        type="checkbox"
        className="form-check-input"
        checked={!fix.deniedFields.has(change.field)}
        onChange={() => fix.toggleDenied(change.field)}
      />
      <span className="checklist-airtable-field">
        {fieldLabel(change.field)}
      </span>
      <span className="checklist-airtable-old">{change.old.label ?? '–'}</span>
      <span aria-hidden="true">→</span>
      <span className="checklist-airtable-new">{change.new.label ?? '–'}</span>
    </label>
  );
};

/** The Airtable changes to confirm, each one can be left out. */
export const AirtableConfirmDialog = ({ fix }: { fix: AirtableFix }) => {
  const { t } = useTranslation();
  const accepted =
    (fix.airtablePreview?.changes.length ?? 0) - fix.deniedFields.size;
  return (
    <ConfirmDialog
      testId="checklist-airtable-confirm"
      show={fix.airtablePreview !== null}
      title={t('readiness_airtable_confirm_title')}
      message={
        <div className="checklist-airtable-changes">
          <div className="small text-muted mb-2">
            {t('readiness_airtable_confirm_intro')}
          </div>
          {(fix.airtablePreview?.changes ?? []).map((change) => (
            <ChangeRow key={change.field} change={change} fix={fix} />
          ))}
        </div>
      }
      confirmLabel={t('readiness_airtable_confirm', { count: accepted })}
      cancelLabel={t('readiness_airtable_cancel')}
      danger={false}
      confirming={fix.linkingAirtable}
      confirmDisabled={accepted <= 0}
      onCancel={fix.closePreview}
      onConfirm={fix.confirmAirtable}
    />
  );
};
