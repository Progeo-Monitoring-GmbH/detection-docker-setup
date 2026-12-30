import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Activity, Image, Sliders, Terminal, Wrench } from 'react-bootstrap-icons';
import { Spinner } from 'react-bootstrap';
import DeleteIconButton from '../components/ui/kit/DeleteIconButton';
import { repeatedTestId } from '../testIds';
import { formatDate } from './dateFormat';
import {
  deviceStatus,
  muxDetails,
  muxProblems,
  muxSummary,
  type OverviewDevice,
  STATUS_KEY,
} from './deviceListModel';

/** The cells of the device overview's table (DeviceListView). */

/** The colours per tone: .device-list-chip--<tone> in DeviceListView.css. */
type ChipTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info';

const Chip = ({
  children,
  tone = 'neutral',
  title,
  testId,
  testKey,
}: {
  children: ReactNode;
  tone?: ChipTone;
  title?: string;
  /** data-testid / data-test-key of the chip (src/testIds.ts). */
  testId?: string;
  testKey?: string | number;
}) => (
  <span title={title} className={`device-list-chip device-list-chip--${tone}`} data-testid={testId} data-test-key={testKey}>
    {children}
  </span>
);

/** The status dot of a chip - its colour comes from the chip's tone. */
const Dot = () => <span className="device-list-dot" />;

export const muted = <span className="device-list-muted">–</span>;

const STATUS_TONE = { online: 'ok', offline: 'danger', never: undefined } as const;

export const StatusChip = ({ device }: { device: OverviewDevice }) => {
  const { t } = useTranslation();
  const status = deviceStatus(device);
  return (
    <span className="device-list-status">
      <Chip tone={STATUS_TONE[status]} testId="device-list-status" testKey={device.id}>
        <Dot />
        {t(STATUS_KEY[status])}
      </Chip>
      {device.battery_low && (
        <Chip
          tone="warn"
          title={device.battery_v != null ? `${device.battery_v.toFixed(2)} V` : undefined}
          testId="device-list-battery-low"
          testKey={device.id}
        >
          {t('devices_battery_low')}
        </Chip>
      )}
    </span>
  );
};

export const PingChip = ({
  device,
  pinged,
  pinging,
}: {
  device: OverviewDevice;
  pinged: boolean;
  pinging: boolean;
}) => {
  const { t } = useTranslation();
  if (!pinged) {
    return (
      <span className="device-list-muted" {...repeatedTestId('device-list-ping', device.id)}>
        {pinging ? <Spinner animation="border" size="sm" /> : '–'}
      </span>
    );
  }
  if (device.ping === null) {
    return <Chip testId="device-list-ping" testKey={device.id}>{t('devices_ping_no_ip')}</Chip>;
  }
  return device.ping ? (
    <Chip tone="ok" testId="device-list-ping" testKey={device.id}>
      {t('devices_ping_ok')}
    </Chip>
  ) : (
    <Chip tone="danger" testId="device-list-ping" testKey={device.id}>
      {t('devices_ping_fail')}
    </Chip>
  );
};

export const HashChip = ({ device }: { device: OverviewDevice }) => {
  const { t } = useTranslation();
  return device.hash_kind === 'project' ? (
    <Chip tone="info" testId="device-list-hash" testKey={device.id}>
      {t('devices_hash_short_project')}
    </Chip>
  ) : (
    <Chip testId="device-list-hash" testKey={device.id}>{t(`devices_hash_short_${device.hash_kind}`)}</Chip>
  );
};

/** The MUXes of the newest measurement: how many are fine, the addresses found and the problems. */
export const MuxCell = ({ device }: { device: OverviewDevice }) => {
  const { t } = useTranslation();
  const { mux } = device;
  if (!mux) {
    return muted;
  }
  return (
    <div
      className="device-list-mux"
      title={t('devices_mux_hint', { time: formatDate(device.last_measurement_at, 'dateTimeSeconds') })}
      {...repeatedTestId('device-list-mux', device.id)}
    >
      <Chip tone={muxProblems(mux) > 0 ? 'danger' : 'ok'}>
        <Dot />
        {muxSummary(mux)}
      </Chip>
      {muxDetails(t, mux).map(({ key, problem, text }) => (
        <div key={key} className={problem ? 'device-list-mux-problem' : 'device-list-sub'}>
          {text}
        </div>
      ))}
    </div>
  );
};

/** The device's name, its hash and id. */
export const DeviceCell = ({ device }: { device: OverviewDevice }) => (
  <div className="device-list-device">
    <div className="device-list-strong">{device.display_name || device.raw_hash}</div>
    <div className="font-monospace device-list-sub">
      {device.raw_hash} · #{device.id}
    </div>
  </div>
);

/** The precise model ("smartex dm"); without one the technical class. */
export const TypeCell = ({ device }: { device: OverviewDevice }) =>
  device.model || device.type ? (
    <div>
      <div className="device-list-strong">{device.model || device.type}</div>
      {device.model && device.type && <div className="device-list-sub">{device.type}</div>}
    </div>
  ) : (
    muted
  );

// Commands are polled only by controllers on the new hash schema
// ("<project_id>-<nn>"); the backend refuses the others.
const CommandsButton = ({
  device,
  projectExample,
  onOpen,
}: {
  device: OverviewDevice;
  projectExample: string;
  onOpen: () => void;
}) => {
  const { t } = useTranslation();
  return device.hash_kind === 'project' ? (
    <button
      type="button"
      title={t('devices_action_commands')}
      aria-label={t('devices_action_commands')}
      onClick={onOpen}
      className="progeo-icon-button"
      {...repeatedTestId('device-list-commands', device.id)}
    >
      <Terminal size={14} />
    </button>
  ) : (
    // A disabled button shows no tooltip in every browser - the span does.
    <span title={t('devices_action_commands_project_only', { example: projectExample })}>
      <button
        type="button"
        disabled
        aria-label={t('devices_action_commands')}
        className="progeo-icon-button"
        {...repeatedTestId('device-list-commands', device.id)}
      >
        <Terminal size={14} />
      </button>
    </span>
  );
};

/** An icon button of the actions column. */
const ActionButton = ({
  label,
  testId,
  device,
  onClick,
  children,
}: {
  label: string;
  testId: string;
  device: OverviewDevice;
  onClick: () => void;
  children: ReactNode;
}) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    onClick={onClick}
    className="progeo-icon-button"
    {...repeatedTestId(testId, device.id)}
  >
    {children}
  </button>
);

/** Which actions the user may use. */
export type ActionRights = {
  canCommands: boolean;
  canEdit: boolean;
  isSuperuser: boolean;
  isStaff: boolean;
  canProvision: boolean;
  canDelete: boolean;
};

export type ActionHandlers = {
  onCommands: (device: OverviewDevice) => void;
  onConfigure: (device: OverviewDevice) => void;
  onTestMeasurements: (device: OverviewDevice) => void;
  onDelete: (device: OverviewDevice) => void;
};

/** The actions of a device: commands, settings, Lageplan wizard, test measurements, delete. */
export const DeviceActions = ({
  device,
  rights,
  handlers,
  projectExample,
}: {
  device: OverviewDevice;
  rights: ActionRights;
  handlers: ActionHandlers;
  projectExample: string;
}) => {
  const { t } = useTranslation();
  return (
    <div className="device-list-actions">
      {rights.canCommands && (
        <CommandsButton device={device} projectExample={projectExample} onOpen={() => handlers.onCommands(device)} />
      )}
      {Boolean(device.location) && <LocationActions device={device} rights={rights} handlers={handlers} />}
      {rights.canDelete && (
        <DeleteIconButton
          label={t('devices_action_delete')}
          onClick={() => handlers.onDelete(device)}
          testId="device-list-delete"
          testKey={device.id}
        />
      )}
    </div>
  );
};

/** Config, settings, Lageplan wizard and test measurements - they belong to a location. */
const LocationActions = ({
  device,
  rights,
  handlers,
}: {
  device: OverviewDevice;
  rights: ActionRights;
  handlers: ActionHandlers;
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { canEdit, isSuperuser, isStaff, canProvision } = rights;
  return (
    <>
      {/* The device's config/device_config.lua, read from and sent to the
          device - writing it needs module_devices_edit (it holds the WiFi
          password, too). */}
      {canEdit && (
        <ActionButton
          label={t('devices_action_configure')}
          testId="device-list-configure"
          device={device}
          onClick={() => handlers.onConfigure(device)}
        >
          <Wrench size={14} />
        </ActionButton>
      )}
      {/* "Einstellungen" is a superuser-only portal page. */}
      {canEdit && isSuperuser && (
        <ActionButton
          label={t('devices_action_settings')}
          testId="device-list-settings"
          device={device}
          onClick={() => navigate(`/location/${device.location}/settings`)}
        >
          <Sliders size={14} />
        </ActionButton>
      )}
      {/* Sensors are placed in the Lageplan wizard (staff, access.ts). */}
      {isStaff && (
        <ActionButton
          label={t('devices_action_editor')}
          testId="device-list-editor"
          device={device}
          onClick={() => navigate(`/site-plan/wizard/?location=${device.location}`)}
        >
          <Image size={14} />
        </ActionButton>
      )}
      {canProvision && (
        <ActionButton
          label={t('devices_action_test_measurements')}
          testId="device-list-test-measurements"
          device={device}
          onClick={() => handlers.onTestMeasurements(device)}
        >
          <Activity size={14} />
        </ActionButton>
      )}
    </>
  );
};
