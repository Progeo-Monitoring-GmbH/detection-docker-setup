import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../axiosConfig';
import PanelCard from '../components/ui/kit/PanelCard';
import LabeledInput from '../components/ui/kit/LabeledInput';
import PhoneInput from '../components/ui/PhoneInput';
import { dialForLanguage } from '../components/ui/phone';
import type { LocationDetail } from './locationTypes';
import { formatDate, formatRelativeTime } from './dateFormat';
import { getProjectTypeLabel } from './projectType';
import { CUSTOMER_PROJECT_NR_MAX_LENGTH, onlineSince } from './objektForm';
import type { FormState, ProjectTypeOption } from './objektForm';

/** The form, a setter per field, and the loaded location (read-only figures). */
type SectionProps = {
  form: FormState;
  set: (field: keyof FormState) => (value: string) => void;
  location: LocationDetail | null;
};

/** The product choices (PROJECT_TYPE_CHOICES) from the backend. */
const useProjectTypeOptions = () => {
  const auth = useAuth();
  const [projectTypeOptions, setProjectTypeOptions] = useState<
    ProjectTypeOption[]
  >([]);
  useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      '/v1/location/project-types/',
      (response) => {
        setProjectTypeOptions(
          (response?.data?.project_types || []) as ProjectTypeOption[],
        );
      },
      () => {
        // Non-fatal: the read-only label fallback below still works from the
        // locally mirrored enum, so a failed fetch just disables editing.
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return projectTypeOptions;
};

/** Project number(s), name, online since, last measurement. */
export const ProjectSection = ({
  form,
  set,
  location,
  canEditCustomerProjectNr,
  canEditIdentity,
}: SectionProps & {
  canEditCustomerProjectNr: boolean;
  canEditIdentity: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <PanelCard title={t('objekt_section_project')} testId="objekt-project">
      <div className="objekt-grid">
        <LabeledInput
          testId="objekt-project-nr"
          label={t('objekt_field_project_nr')}
          value={form.project_id}
          readOnly
        />
        {canEditCustomerProjectNr && (
          <LabeledInput
            testId="objekt-customer-project-nr"
            label={t('objekt_field_customer_project_nr')}
            value={form.customer_project_nr}
            onChange={set('customer_project_nr')}
            maxLength={CUSTOMER_PROJECT_NR_MAX_LENGTH}
          />
        )}
        <LabeledInput
          testId="objekt-project-name"
          label={t('objekt_field_project_name')}
          value={form.name}
          onChange={set('name')}
          readOnly={!canEditIdentity}
        />
        <LabeledInput
          testId="objekt-online-since"
          label={t('objekt_field_online_since')}
          value={onlineSince(
            location?.first_measurement_at,
            t('objekt_online_never'),
          )}
          title={
            location?.first_measurement_at
              ? formatDate(location.first_measurement_at, 'dateTime')
              : undefined
          }
          readOnly
        />
        <LabeledInput
          testId="objekt-last-measurement"
          label={t('objekt_field_last_measurement')}
          value={formatRelativeTime(location?.last_measurement_at)}
          title={formatDate(location?.last_measurement_at, 'dateTime')}
          readOnly
        />
      </div>
    </PanelCard>
  );
};

/** The product (editable for staff once the choices are loaded) and the device count. */
export const ProductSection = ({
  form,
  set,
  location,
  canEditProduct,
}: SectionProps & { canEditProduct: boolean }) => {
  const { t } = useTranslation();
  const projectTypeOptions = useProjectTypeOptions();
  const projectTypeLabel = (value: number | null) =>
    getProjectTypeLabel(
      t,
      value,
      projectTypeOptions.find((option) => option.value === value)?.label,
    );
  return (
    <PanelCard title={t('objekt_section_product')} testId="objekt-product">
      <div className="objekt-grid">
        {canEditProduct && projectTypeOptions.length > 0 ? (
          <label className="objekt-field">
            <span className="progeo-field-label">
              {t('objekt_field_project_type')}
            </span>
            <select
              value={form.project_type}
              onChange={(event) => set('project_type')(event.target.value)}
              className="progeo-control"
              data-testid="objekt-project-type"
            >
              {projectTypeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {projectTypeLabel(option.value)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <LabeledInput
            testId="objekt-project-type"
            label={t('objekt_field_project_type')}
            value={projectTypeLabel(location?.project_type ?? null)}
            readOnly
          />
        )}
        <LabeledInput
          testId="objekt-device-count"
          label={t('objekt_field_device_count')}
          value={
            location?.device_count != null ? String(location.device_count) : '–'
          }
          readOnly
        />
      </div>
    </PanelCard>
  );
};

/** Street, PLZ, city, country. */
export const AddressSection = ({
  form,
  set,
  canEditContact,
}: Omit<SectionProps, 'location'> & { canEditContact: boolean }) => {
  const { t } = useTranslation();
  const field = (testId: string, label: string, key: keyof FormState) => (
    <LabeledInput
      testId={testId}
      label={t(label)}
      value={form[key]}
      onChange={set(key)}
      readOnly={!canEditContact}
    />
  );
  return (
    <PanelCard title={t('objekt_section_address')} testId="objekt-address">
      <div className="objekt-grid">
        {field('objekt-street', 'objekt_field_street', 'address')}
        {field('objekt-plz', 'objekt_field_plz', 'plz')}
        {field('objekt-city', 'objekt_field_city', 'city')}
        {field('objekt-country', 'objekt_field_country', 'country')}
      </div>
    </PanelCard>
  );
};

/** Ansprechpartner: manager, phone, email, contact person. */
export const ContactSection = ({
  form,
  set,
  location,
  canEditContact,
  canEditIdentity,
}: SectionProps & { canEditContact: boolean; canEditIdentity: boolean }) => {
  const { t } = useTranslation();
  return (
    <PanelCard title={t('objekt_section_contact')} testId="objekt-contact">
      <div className="objekt-grid">
        <LabeledInput
          testId="objekt-manager"
          label={t('objekt_field_manager')}
          value={form.manager}
          onChange={set('manager')}
          readOnly={!canEditContact}
        />
        <PhoneInput
          testId="objekt-phone"
          label={t('objekt_field_phone')}
          value={form.telefon}
          onChange={set('telefon')}
          readOnly={!canEditContact}
          defaultDial={dialForLanguage(location?.language)}
        />
        <LabeledInput
          testId="objekt-email"
          label={t('objekt_field_email')}
          value={form.mail}
          onChange={set('mail')}
          readOnly={!canEditContact}
        />
        <LabeledInput
          testId="objekt-contact-person"
          label={t('objekt_field_contact_person')}
          value={form.contact_person}
          onChange={set('contact_person')}
          readOnly={!canEditIdentity}
        />
      </div>
    </PanelCard>
  );
};
