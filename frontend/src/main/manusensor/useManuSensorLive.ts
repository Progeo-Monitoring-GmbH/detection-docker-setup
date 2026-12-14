import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useLatestRef } from '../../components/ui/useLatestRef';
import { connectManuSensorSocket } from './manusensorSocket';
import { toastVariant } from './moduleAccess';

/**
 * The live news of /manusensor/ while the page is open: a toast for every new
 * measurement of a colleague (project and sensor number - the page shows the
 * user's own anyway), and `onModuleChanged` when a module changed hands.
 */
export const useManuSensorLive = (onModuleChanged: (modul: string) => void) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  // The latest t / callbacks for the socket's messages (one socket per page).
  const latest = useLatestRef({ t, enqueueSnackbar, onModuleChanged });

  useEffect(() => {
    const socket = connectManuSensorSocket((message) => {
      const { t: translate, enqueueSnackbar: enqueue, onModuleChanged: changed } = latest.current;
      if (message.kind === 'module') {
        changed(message.modul);
        return;
      }
      if (message.eigene) {
        return;
      }
      const values = { projekt: message.projekt, sensor: message.sensor, benutzer: message.benutzer };
      enqueue(translate(message.benutzer ? 'ms_live_measurement_by' : 'ms_live_measurement', values), {
        variant: toastVariant(message.status),
      });
    });
    return () => socket.close();
  }, [latest]);
};
