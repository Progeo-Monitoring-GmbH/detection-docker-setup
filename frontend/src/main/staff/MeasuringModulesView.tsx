import MeasuringModulesPanel from './MeasuringModulesPanel';
import ModuleCodesPanel from './ModuleCodesPanel';
import './StaffInsights.css';
import './FactorySensorsView.css';

/**
 * /staff/messmodule/ - the measuring modules: their inventory
 * (MeasuringModulesPanel, backend werk/modules.py) and the QR codes on them
 * that log an account in and reserve the module (ModuleCodesPanel, backend
 * werk/module_access.py). Staff only (as the endpoints). The dm sensors
 * themselves are on /staff/sensors/.
 */
const MeasuringModulesView = () => (
  <div className="staff-insights fs-page" data-testid="page-measuring-modules">
    <MeasuringModulesPanel />
    <ModuleCodesPanel />
  </div>
);

export default MeasuringModulesView;
