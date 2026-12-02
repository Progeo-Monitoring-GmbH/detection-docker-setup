import { useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { useAuth } from '../../hooks/CoreAuthProvider';
import PanelCard from '../components/ui/kit/PanelCard';
import SegmentedControl from '../components/ui/kit/SegmentedControl';
import { escalationPath, type Escalation, type StaffUser } from './escalations';
import { staffFlags } from './access';
import './EscalationsView.css';
import AlarmFlowTab from './AlarmFlowTab';
import EscalationDetail from './EscalationDetail';
import { EscalationListPanel } from './EscalationsViewList';
import {
  useEscalationsData,
  useEscalationsTab,
  type StateFilter,
} from './escalationsViewData';

/**
 * Escalations (sidebar: Alle Objekte > Escalations) - for staff: every
 * escalation of every project, filtered by state; the selected one
 * (/escalations/:id) with its protocol, a chat of comments and changes.
 * Staff comment, change the status, assign it to a staff user and close
 * it - each with an optional message that goes into the protocol.
 * Superusers open escalations in the project portal (EscalationBanner).
 */
const EscalationsView = () => {
  const auth = useAuth();
  const navigate = useNavigate();
  const { id } = useParams();
  const selectedId = id ? Number(id) : null;
  const isStaff = staffFlags(auth?.user).isStaffOrSuperuser;
  const { view, selectView } = useEscalationsTab(selectedId);

  const [filter, setFilter] = useState<StateFilter>('open');
  const [query, setQuery] = useState('');
  const { list, shown, changed, staff, loadList } = useEscalationsData(
    isStaff,
    filter,
    selectedId,
  );

  if (!isStaff) {
    return <EscalationsStaffOnly />;
  }

  return (
    <div data-testid="page-escalations">
      <EscalationsTabSwitch view={view} onChange={selectView} />
      {view === 'flow' ? (
        <AlarmFlowTab />
      ) : (
        <div className="d-flex flex-column flex-xl-row gap-3 align-items-stretch">
          <div className="escalations-list-col">
            <EscalationListPanel
              list={list}
              filter={filter}
              onFilter={setFilter}
              query={query}
              onQuery={setQuery}
              onRefresh={loadList}
              selectedId={selectedId}
              onSelect={(escalation) => navigate(escalationPath(escalation.id))}
            />
          </div>
          {selectedId != null && (
            <div className="escalations-detail-col">
              <EscalationDetailOrLoading
                shown={shown}
                staff={staff}
                onChanged={changed}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const EscalationsStaffOnly = () => {
  const { t } = useTranslation();
  return (
    <div className="text-muted py-5 text-center" data-testid="page-escalations">
      {t('escalation_staff_only')}
    </div>
  );
};

/** The tabs: the escalations or the flow of the open notification cases. */
const EscalationsTabSwitch = ({
  view,
  onChange,
}: {
  view: string;
  onChange: (view: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <div className="escalations-view-switch">
      <SegmentedControl
        options={[
          { value: 'list', label: t('flow_tab_list') },
          { value: 'flow', label: t('flow_tab_flow') },
        ]}
        value={view}
        onChange={onChange}
        testId="escalations-view"
      />
    </div>
  );
};

/** The selected escalation, or a spinner while it loads. */
const EscalationDetailOrLoading = ({
  shown,
  staff,
  onChanged,
}: {
  shown: Escalation | null;
  staff: StaffUser[];
  onChanged: (escalation: Escalation) => void;
}) =>
  shown ? (
    // Remounted with every change: the controls start from the saved values.
    <EscalationDetail
      key={`${shown.id}-${shown.updated}`}
      escalation={shown}
      staff={staff}
      onChanged={onChanged}
    />
  ) : (
    <PanelCard testId="escalation-detail-loading">
      <div className="d-flex justify-content-center py-4 text-muted">
        <Spinner size="sm" animation="border" />
      </div>
    </PanelCard>
  );

export default EscalationsView;
