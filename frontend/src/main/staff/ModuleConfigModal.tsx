import { useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import { PlusLg, Trash } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { apiError } from '../manusensor/manusensorApi';
import { FactorySensorModal, FactorySensorModalError, FactorySensorModalFooter } from './FactorySensorModalFrame';
import { MODULE_USES, type ModuleUse } from './measuringModules';
import {
  MAX_NETWORKS,
  MODULE_CONFIGS_URL,
  type ModuleConfig,
  type NetworkInput,
  moduleConfigUrl,
} from './moduleFlashApi';

type Props = {
  /** The configuration to edit - null: add one. */
  config: ModuleConfig | null;
  onHide: () => void;
  onSaved: () => void;
};

/** A network row: `stored` - the backend holds a password for this name (empty field: keep it). */
type NetworkRow = { key: number; ssid: string; pwd: string; stored: string | null };

let nextKey = 0;
const row = (ssid = '', stored: string | null = null): NetworkRow => ({ key: nextKey++, ssid, pwd: '', stored });

/** What the backend gets: an untouched password of a stored network is sent as null ("keep it"). */
export const networksToSend = (rows: NetworkRow[]): NetworkInput[] =>
  rows
    .filter((network) => network.ssid.trim() !== '')
    .map((network) => ({
      ssid: network.ssid.trim(),
      pwd: network.pwd === '' && network.stored === network.ssid.trim() ? null : network.pwd,
    }));

/**
 * A configuration of the display measuring modules (ESP32S3_LCD349_Rx):
 * name, use (werk/baustelle), up to 5 networks. The passwords are never
 * shown again - a stored network's empty password field keeps its password.
 * Changing name, use or networks raises the version; a module flashed with
 * an older version shows it.
 */
const ModuleConfigModal = ({ config, onHide, onSaved }: Props) => {
  const { t } = useTranslation();
  const auth = useAuth();
  const [name, setName] = useState(config?.name ?? '');
  const [use, setUse] = useState<ModuleUse>(config?.einsatz ?? 'werk');
  const [notes, setNotes] = useState(config?.notizen ?? '');
  const [networks, setNetworks] = useState<NetworkRow[]>(() =>
    config?.wlan.length ? config.wlan.map((network) => row(network.ssid, network.ssid)) : [row()],
  );
  const [archived, setArchived] = useState(!!config?.archiviert_am);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (key: number, field: 'ssid' | 'pwd', value: string) =>
    setNetworks((old) => old.map((network) => (network.key === key ? { ...network, [field]: value } : network)));

  const submit = () => {
    setSaving(true);
    setError(null);
    const body = { name: name.trim(), einsatz: use, notizen: notes, wlan: networksToSend(networks) };
    const done = () => {
      setSaving(false);
      onSaved();
    };
    const failed = (err: unknown) => {
      setSaving(false);
      setError(apiError(err)?.meldung ?? t('mc_save_failed'));
    };
    if (config) {
      void axiosConfig.perform_patch(auth, moduleConfigUrl(config.id), { ...body, archiviert: archived }, done, failed);
    } else {
      void axiosConfig.perform_post(auth, MODULE_CONFIGS_URL, body, done, failed);
    }
  };

  return (
    <FactorySensorModal
      title={config ? t('mc_edit_title', { name: config.name }) : t('mc_create_title')}
      testId="module-config-modal"
      onHide={onHide}
      footer={
        <FactorySensorModalFooter
          onHide={onHide}
          onSubmit={submit}
          disabled={saving || !name.trim()}
          saving={saving}
          label={config ? t('mc_save') : t('mc_create_submit')}
          testId="module-config-submit"
        />
      }
    >
      <Form className="fs-form" onSubmit={(event) => event.preventDefault()} autoComplete="off">
        <Form.Group>
          <Form.Label>{t('mc_field_name')}</Form.Label>
          <Form.Control
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('mc_field_name_placeholder')}
            data-testid="module-config-name"
          />
        </Form.Group>
        <Form.Group>
          <Form.Label>{t('mm_field_use')}</Form.Label>
          <Form.Select
            value={use}
            onChange={(event) => setUse(event.target.value as ModuleUse)}
            data-testid="module-config-use"
          >
            {MODULE_USES.map((value) => (
              <option key={value} value={value}>
                {t(`mm_use_${value}`)}
              </option>
            ))}
          </Form.Select>
          <Form.Text>{t('mc_field_use_hint')}</Form.Text>
        </Form.Group>
        <Form.Group className="mm-form-wide">
          <Form.Label>{t('mc_field_networks', { max: MAX_NETWORKS })}</Form.Label>
          {networks.map((network) => (
            <div key={network.key} className="d-flex gap-2 mb-2" data-testid="module-config-network">
              <Form.Control
                value={network.ssid}
                maxLength={32}
                onChange={(event) => change(network.key, 'ssid', event.target.value)}
                placeholder={t('mc_field_ssid')}
                aria-label={t('mc_field_ssid')}
                data-testid="module-config-ssid"
              />
              <Form.Control
                type="password"
                autoComplete="new-password"
                value={network.pwd}
                maxLength={63}
                onChange={(event) => change(network.key, 'pwd', event.target.value)}
                placeholder={
                  network.stored !== null && network.stored === network.ssid.trim()
                    ? t('mc_pwd_unchanged')
                    : t('mc_field_pwd')
                }
                aria-label={t('mc_field_pwd')}
                data-testid="module-config-pwd"
              />
              <Button
                variant="outline-secondary"
                onClick={() => setNetworks((old) => old.filter((entry) => entry.key !== network.key))}
                aria-label={t('mc_network_remove')}
                title={t('mc_network_remove')}
                data-testid="module-config-network-remove"
              >
                <Trash size={14} />
              </Button>
            </div>
          ))}
          <Button
            variant="outline-secondary"
            size="sm"
            onClick={() => setNetworks((old) => [...old, row()])}
            disabled={networks.length >= MAX_NETWORKS}
            data-testid="module-config-network-add"
          >
            <PlusLg size={12} className="me-1" />
            {t('mc_network_add')}
          </Button>
          <Form.Text className="d-block">{t('mc_field_networks_hint')}</Form.Text>
        </Form.Group>
        <Form.Group className="mm-form-wide">
          <Form.Label>{t('mm_field_notes')}</Form.Label>
          <Form.Control
            as="textarea"
            rows={2}
            value={notes}
            maxLength={2000}
            onChange={(event) => setNotes(event.target.value)}
            data-testid="module-config-notes"
          />
        </Form.Group>
        {config && (
          <Form.Group className="mm-form-wide">
            <Form.Check
              type="switch"
              id="module-config-archived"
              checked={archived}
              onChange={(event) => setArchived(event.target.checked)}
              label={t('mc_field_archived')}
              data-testid="module-config-archived"
            />
            <Form.Text>{t('mc_field_archived_hint')}</Form.Text>
          </Form.Group>
        )}
      </Form>
      {error && <FactorySensorModalError testId="module-config-error">{error}</FactorySensorModalError>}
    </FactorySensorModal>
  );
};

export default ModuleConfigModal;
