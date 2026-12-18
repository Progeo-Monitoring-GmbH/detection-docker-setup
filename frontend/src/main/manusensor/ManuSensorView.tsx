import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { bluetoothSupport } from './bleModule';
import { todaysEntries } from './measurementLog';
import { normalizeModuleId } from './moduleAccess';
import ModuleReservationNotice from './ModuleReservationNotice';
import {
  MeasurePanel,
  ModulePanel,
  PendingCard,
  ResultCard,
  SupportNotice,
  TodayPanel,
} from './ManuSensorParts';
import { SensorPanel } from './SensorPanel';
import { useKontrollmessung } from './useKontrollmessung';
import { useManuSensorLive } from './useManuSensorLive';
import { useModuleReservation } from './useModuleReservation';
import './ManuSensorView.css';

/**
 * /manusensor/ - the Kontrollmessung of the manuSensor app in the browser:
 * connect the measuring module by Bluetooth (Web Bluetooth: Chrome / Edge,
 * HTTPS), choose project and sensor (or lay the band's tag on the module),
 * measure and see the backend's verdict against the factory value R_Werk.
 * The endpoints are the app's (/v1/werk/projekte/, /v1/werk/baustelle/...),
 * so are the rights: module_manusensor_enabled and the project's location.
 *
 * On site several installers work with their own modules: the module is
 * reserved for the page's user (useModuleReservation) - by its QR code
 * (ModuleQrLogin, ?modul=<ID>: the chooser offers only that module) or when
 * the page connects to it; a module a colleague holds says so and is taken
 * over on request. Colleagues' new measurements come as toasts
 * (useManuSensorLive).
 */
const ManuSensorView = () => {
  const { t } = useTranslation();
  const support = useMemo(() => bluetoothSupport(), []);
  const k = useKontrollmessung();
  const { module, catalog, log } = k;
  const today = todaysEntries(log.entries);
  const lastEntry = k.last
    ? log.entries.find((entry) => entry.request.mess_id === k.last?.id)
    : undefined;
  const [searchParams, setSearchParams] = useSearchParams();
  // The module of the QR code the user logged in with.
  const qrModule = normalizeModuleId(searchParams.get('modul'));
  const connectedModule =
    module.state.connection === 'getrennt'
      ? null
      : (module.state.info.dev ?? normalizeModuleId(module.state.name));
  const shownModule = connectedModule ?? qrModule;
  const reservation = useModuleReservation(shownModule);
  const taken = reservation.state.phase === 'taken';
  useManuSensorLive((modul) => {
    if (modul === shownModule) {
      reservation.refresh();
    }
  });
  /** Done with the QR code's module: it is given back (the reservation follows shownModule). */
  const forgetQrModule = () => {
    if (qrModule) {
      setSearchParams(
        (params) => {
          params.delete('modul');
          return params;
        },
        { replace: true },
      );
    }
  };

  return (
    <div className="ms-page" data-testid="page-manusensor">
      <header className="ms-header">
        <h1>{t('ms_title')}</h1>
        <p className="ms-muted">{t('ms_subtitle')}</p>
      </header>
      <SupportNotice support={support} />
      <div className="ms-columns">
        <div className="ms-column">
          <ModulePanel
            state={module.state}
            support={support}
            onConnect={(everyDevice) =>
              void module.choose(everyDevice, everyDevice ? null : qrModule)
            }
            onDisconnect={() => {
              module.disconnect();
              forgetQrModule();
            }}
          >
            <ModuleReservationNotice
              state={reservation.state}
              connected={module.state.connection === 'verbunden'}
              onTakeOver={reservation.takeOver}
              onRelease={forgetQrModule}
            />
          </ModulePanel>
          <SensorPanel
            projects={catalog.projects.data}
            projectsError={catalog.projects.error}
            sensors={catalog.sensors.data}
            sensorsLoading={catalog.sensors.loading}
            sensorsError={catalog.sensors.error}
            project={k.project}
            setProject={k.setProject}
            chosen={k.chosen}
            onChoose={k.chooseSensor}
            onClear={k.clearChosen}
            tagNotice={k.tagNotice}
          />
        </div>
        <div className="ms-column">
          {k.pending && (
            <PendingCard
              pending={k.pending}
              onConflict={k.resolveConflict}
              onConfirm={k.confirm}
              onDiscard={k.discard}
            />
          )}
          <MeasurePanel
            state={module.state}
            // A colleague holds the module: not until it is taken over.
            blocked={Boolean(k.pending) || taken}
            onMeasure={() => void module.measure()}
            onDismiss={module.clearNotice}
          />
          {lastEntry && (
            <ResultCard entry={lastEntry} onAgain={k.measureAgain} />
          )}
          <TodayPanel
            entries={today}
            waiting={log.waiting}
            busy={log.busy}
            onSend={() => void log.send()}
            onRetry={log.retry}
          />
        </div>
      </div>
    </div>
  );
};

export default ManuSensorView;
