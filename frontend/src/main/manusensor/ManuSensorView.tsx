import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { bluetoothSupport } from './bleModule';
import { todaysEntries } from './measurementLog';
import {
  MeasurePanel,
  ModulePanel,
  PendingCard,
  ResultCard,
  SensorPanel,
  SupportNotice,
  TodayPanel,
} from './ManuSensorParts';
import { useKontrollmessung } from './useKontrollmessung';
import './ManuSensorView.css';

/**
 * /manusensor/ - the Kontrollmessung of the manuSensor app in the browser:
 * connect the measuring module by Bluetooth (Web Bluetooth: Chrome / Edge,
 * HTTPS), choose project and sensor (or lay the band's tag on the module),
 * measure and see the backend's verdict against the factory value R_Werk.
 * The endpoints are the app's (/v1/werk/projekte/, /v1/werk/baustelle/...),
 * so are the rights: module_manusensor_enabled and the project's location.
 */
const ManuSensorView = () => {
  const { t } = useTranslation();
  const support = useMemo(() => bluetoothSupport(), []);
  const k = useKontrollmessung();
  const { module, catalog, log } = k;
  const today = todaysEntries(log.entries);
  const lastEntry = k.last ? log.entries.find((entry) => entry.request.mess_id === k.last?.id) : undefined;

  return (
    <div className="ms-page" data-testid="page-manusensor">
      <header className="ms-header">
        <h1>{t('ms_title')}</h1>
        <p className="ms-muted">{t('ms_subtitle')}</p>
      </header>
      <SupportNotice support={support} />
      <ModulePanel
        state={module.state}
        support={support}
        onConnect={(everyDevice) => void module.choose(everyDevice)}
        onDisconnect={module.disconnect}
      />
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
      {k.pending && (
        <PendingCard pending={k.pending} onConflict={k.resolveConflict} onConfirm={k.confirm} onDiscard={k.discard} />
      )}
      <MeasurePanel
        state={module.state}
        blocked={Boolean(k.pending)}
        onMeasure={() => void module.measure()}
        onDismiss={module.clearNotice}
      />
      {lastEntry && <ResultCard entry={lastEntry} onAgain={k.measureAgain} />}
      <TodayPanel
        entries={today}
        waiting={log.waiting}
        busy={log.busy}
        onSend={() => void log.send()}
        onRetry={log.retry}
      />
    </div>
  );
};

export default ManuSensorView;
