import MeasuringModulesPanel from './MeasuringModulesPanel';
import ModuleCodesPanel from './ModuleCodesPanel';
import ModuleConfigsPanel from './ModuleConfigsPanel';
import './StaffInsights.css';
import './FactorySensorsView.css';

/**
 * /staff/messmodule/ - the measuring modules: their inventory
 * (MeasuringModulesPanel, backend werk/modules.py) and the QR codes on them
 * that log an account in and reserve the module (ModuleCodesPanel, backend
 * werk/module_access.py), and the configurations the display modules
 * (ESP32S3_LCD349_Rx) are flashed with (ModuleConfigsPanel; flashing itself
 * from the inventory, ModuleFlashModal). Staff only (as the endpoints). The
 * dm sensors themselves are on /staff/sensors/.
 */
const MeasuringModulesView = () => (
  <div className="staff-insights fs-page" data-testid="page-measuring-modules">
    <MeasuringModulesPanel />
    <ModuleConfigsPanel />
    <ModuleCodesPanel />
  </div>
);

export default MeasuringModulesView;
