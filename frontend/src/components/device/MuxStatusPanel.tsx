import { useState } from 'react';
import { ChevronDown, DashLg, X } from 'react-bootstrap-icons';
import { muxStates, type TestCheck, type TestMeasurement } from './testMeasurements';
import { repeatedTestId } from '../../testIds';
import './ProvisionTestMeasurements.css';

// The colours per state: .provision-mux-box--<state> (ProvisionTestMeasurements.css).
const MUX_BOX: Record<TestCheck['status'] | 'pending', { label: string }> = {
  ok: { label: 'OK' },
  warn: { label: 'Check' },
  fail: { label: 'Failed' },
  pending: { label: 'not tested' },
};

/** One MUX: failed while the controller reports missing channels, else its newest check. */
const MuxBox = ({ mux, check, missing }: { mux: number; check?: TestCheck; missing?: number }) => {
  const state = missing != null ? 'fail' : (check?.status ?? 'pending');
  const style = MUX_BOX[state];
  return (
    <div
      title={
        missing != null
          ? `MUX ${mux}: ${missing} channel(s) missing (reported by the controller)`
          : `MUX ${mux}: ${style.label}`
      }
      className={`provision-mux-box provision-mux-box--${state}`}
      {...repeatedTestId('mux-status-box', mux)}
    >
      <strong className="provision-mux-box-name">MUX {mux}</strong>
      <span className="provision-mux-box-state">
        {style.label}
      </span>
      {missing != null ? (
        <span className="provision-mux-box-note provision-mux-box-note--strong">
          {missing} ch missing
        </span>
      ) : (
        check && (
          <span className="provision-mux-box-note">
            {check.rising} rising
          </span>
        )
      )}
    </div>
  );
};

type HeaderProps = {
  tested: number;
  muxCount: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onClose: () => void;
};

/** Title, how many MUX are tested, minimize and close. */
const MuxPanelHeader = ({ tested, muxCount, collapsed, onToggleCollapsed, onClose }: HeaderProps) => (
  <div className="provision-mux-header">
    <strong className="provision-mux-title">
      MUX test status
    </strong>
    <span className="provision-mux-count" data-testid="mux-status-count">
      {tested}/{muxCount} tested
    </span>
    <div className="provision-mux-header-actions">
      <button
        type="button"
        title={collapsed ? 'Expand' : 'Minimize'}
        aria-label={collapsed ? 'Expand MUX status' : 'Minimize MUX status'}
        onClick={onToggleCollapsed}
        className="provision-mux-header-button"
        data-testid="mux-status-collapse"
      >
        {collapsed ? <ChevronDown size={14} /> : <DashLg size={14} />}
      </button>
      <button
        type="button"
        title="Close"
        aria-label="Close MUX status"
        onClick={onClose}
        className="provision-mux-header-button"
        data-testid="mux-status-close"
      >
        <X size={14} />
      </button>
    </div>
  </div>
);

/** Floating status board of a running measurement-test session: one 100x100
 * box per MUX, coloured by its newest test measurement. */
const MuxStatusPanel = ({
  muxCount,
  measurements,
}: {
  muxCount: number;
  measurements: TestMeasurement[];
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [closed, setClosed] = useState(false);
  if (muxCount <= 0) {
    return null;
  }
  const { newest, faults } = muxStates(measurements);

  if (closed) {
    return (
      <button
        type="button"
        onClick={() => {
          setClosed(false);
          setCollapsed(false);
        }}
        title="Show MUX test status"
        className="provision-mux-reopen"
        data-testid="mux-status-reopen"
      >
        MUX test status · {newest.size}/{muxCount}
      </button>
    );
  }

  return (
    <div
      data-testid="mux-status-panel"
      className="provision-mux-panel"
    >
      <MuxPanelHeader
        tested={newest.size}
        muxCount={muxCount}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((value) => !value)}
        onClose={() => setClosed(true)}
      />
      {!collapsed && (
        <div className="provision-mux-boxes">
          {Array.from({ length: muxCount }, (_, index) => (
            <MuxBox key={index + 1} mux={index + 1} check={newest.get(index + 1)} missing={faults.get(index + 1)} />
          ))}
        </div>
      )}
    </div>
  );
};

export default MuxStatusPanel;
