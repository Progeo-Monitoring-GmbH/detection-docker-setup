import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import SegmentedControl from '../../../components/ui/kit/SegmentedControl';

const KONTROLLE_PATH = '/manusensor/';
const PRODUKTION_PATH = '/manusensor/produktion/';

/**
 * Kontroll-Messung | Produktion - the two areas of the manuSensor app, here
 * two pages. Shown only to factory accounts (GET /v1/werk/ich/).
 */
const ManuSensorTabs = ({ active }: { active: 'kontrolle' | 'produktion' }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <SegmentedControl
      options={[
        { value: 'kontrolle', label: t('ms_tab_control') },
        { value: 'produktion', label: t('ms_tab_production') },
      ]}
      value={active}
      onChange={(value) => navigate(value === 'produktion' ? PRODUKTION_PATH : KONTROLLE_PATH)}
      testId="manusensor-tabs"
    />
  );
};

export default ManuSensorTabs;
