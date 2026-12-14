import { useState } from 'react';
import type { FactorySensorRow } from './factorySensors';
import type { Prefill } from './factorySensorColumns';
import FactorySensorAirtableImportModal from './FactorySensorAirtableImportModal';
import FactorySensorCreateModal from './FactorySensorCreateModal';
import FactorySensorHistoryModal from './FactorySensorHistoryModal';
import {
  ALL,
  FactorySensorKpis,
  FactorySensorsHeader,
  SensorsPanel,
  UnmatchedPanel,
} from './FactorySensorsViewParts';
import MeasuringModulesPanel from './MeasuringModulesPanel';
import ModuleCodesPanel from './ModuleCodesPanel';
import { useFactorySensors } from './useFactorySensors';
import './StaffInsights.css';
import './FactorySensorsView.css';

/**
 * /staff/sensors/ - the dm sensors' factory values (R_Werk) and what the
 * manuSensor app measured on site: create them (one, a pasted CSV or the
 * Airtable table "dm Sensoren" of a project - without R_Werk), see
 * each sensor's newest measurement and its history, and the measurements
 * that found no factory values - and the measuring modules: their inventory
 * (MeasuringModulesPanel) and QR codes (ModuleCodesPanel). Staff only (as the endpoints).
 */
const FactorySensorsView = () => {
  const [project, setProject] = useState(ALL);
  const [creating, setCreating] = useState<Prefill | null>(null);
  const [history, setHistory] = useState<FactorySensorRow | null>(null);
  const [importing, setImporting] = useState(false);
  const { data, load } = useFactorySensors(project === ALL ? null : project);

  return (
    <div className="staff-insights fs-page" data-testid="page-factory-sensors">
      <FactorySensorsHeader
        data={data}
        project={project}
        setProject={setProject}
        onImport={() => setImporting(true)}
        onCreate={() =>
          setCreating({ projekt: project === ALL ? '' : project })
        }
      />
      <FactorySensorKpis counts={data?.kennzahlen} />
      <SensorsPanel data={data} onHistory={setHistory} />
      {!!data?.ohne_werkswert.length && (
        <UnmatchedPanel rows={data.ohne_werkswert} onCreate={setCreating} />
      )}
      <MeasuringModulesPanel />
      <ModuleCodesPanel />
      {creating && (
        <FactorySensorCreateModal
          prefill={creating}
          onHide={() => setCreating(null)}
          onCreated={() => {
            setCreating(null);
            load();
          }}
        />
      )}
      {importing && (
        <FactorySensorAirtableImportModal
          projekt={project === ALL ? undefined : project}
          onHide={() => setImporting(false)}
          onImported={() => {
            setImporting(false);
            load();
          }}
        />
      )}
      {history && (
        <FactorySensorHistoryModal
          sensor={history}
          onHide={() => setHistory(null)}
        />
      )}
    </div>
  );
};

export default FactorySensorsView;
