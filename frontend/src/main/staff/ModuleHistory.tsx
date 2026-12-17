import { useEffect, useState } from 'react';
import { Table } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { formatDate } from '../dateFormat';
import { type ModuleHistory as History, moduleHistoryUrl } from './moduleFlashApi';

const SHOWN_UPLOADS = 10;

const formatOhm = (ohm: number | null, language: string) =>
  ohm == null ? '–' : `${ohm.toLocaleString(language, { maximumFractionDigits: 1 })} Ω`;

/**
 * A display module's history in its dialog (backend module_configs.history):
 * its flashes - configuration, firmware, result - and the measurements it
 * uploaded with its token. Nothing for a module that has neither.
 */
const ModuleHistory = ({ modul }: { modul: string }) => {
  const { t, i18n } = useTranslation();
  const auth = useAuth();
  const [history, setHistory] = useState<History | null>(null);

  useEffect(() => {
    void axiosConfig.perform_get(
      auth,
      moduleHistoryUrl(modul),
      (response: { data: History }) => setHistory(response.data),
      () => setHistory(null),
    );
  }, [auth, modul]);

  const flashes = Array.isArray(history?.flashes) ? history.flashes : [];
  const uploads = Array.isArray(history?.uploads) ? history.uploads : [];
  if (!flashes.length && !uploads.length) {
    return null;
  }
  const flashResult = (ok: boolean | null) => t(ok === null ? 'mh_flash_open' : ok ? 'mh_flash_ok' : 'mh_flash_failed');

  return (
    <div className="mt-3" data-testid="module-history">
      {flashes.length > 0 && (
        <>
          <h6>{t('mh_flashes')}</h6>
          <Table size="sm" responsive className="mb-3" data-testid="module-history-flashes">
            <thead>
              <tr>
                <th>{t('mh_col_when')}</th>
                <th>{t('mh_col_config')}</th>
                <th>{t('mm_col_firmware')}</th>
                <th>{t('mh_col_result')}</th>
              </tr>
            </thead>
            <tbody>
              {flashes.map((flash) => (
                <tr key={flash.id}>
                  <td>
                    {flash.gestartet_am ? formatDate(flash.gestartet_am) : '–'}
                    {flash.gestartet_von && <div className="staff-insights-subtitle">{flash.gestartet_von}</div>}
                  </td>
                  <td>
                    {flash.konfig_name} v{flash.konfig_version}
                  </td>
                  <td>{flash.gemeldete_firmware || flash.firmware || '–'}</td>
                  <td>
                    {flashResult(flash.ok)}
                    {flash.fehler && <div className="staff-insights-subtitle">{flash.fehler}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
      {uploads.length > 0 && (
        <>
          <h6>{t('mh_uploads', { count: history?.uploads_gesamt ?? uploads.length })}</h6>
          <Table size="sm" responsive className="mb-0" data-testid="module-history-uploads">
            <thead>
              <tr>
                <th>{t('mh_col_measured')}</th>
                <th>{t('mh_col_resistance')}</th>
                <th>{t('mh_col_passed')}</th>
                <th>{t('mm_col_firmware')}</th>
              </tr>
            </thead>
            <tbody>
              {uploads.slice(0, SHOWN_UPLOADS).map((upload) => (
                <tr key={upload.id}>
                  <td>
                    {formatDate(upload.gemessen_am ?? upload.empfangen_am)}
                    <div className="staff-insights-subtitle">{upload.id}</div>
                  </td>
                  <td>
                    {formatOhm(upload.r_ohm, i18n.language)}
                    {upload.bereich && <div className="staff-insights-subtitle">{upload.bereich}</div>}
                  </td>
                  <td>{upload.bestanden === null ? '–' : upload.bestanden ? t('mh_yes') : t('mh_no')}</td>
                  <td>{upload.firmware || '–'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </div>
  );
};

export default ModuleHistory;
