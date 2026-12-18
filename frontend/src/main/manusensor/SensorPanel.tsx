import { useMemo, useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import { CheckCircleFill, ExclamationTriangleFill, Tag } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PanelCard from '../../components/ui/kit/PanelCard';
import PillButton from '../../components/ui/kit/PillButton';
import type { ProjectChoice, ProjectSensors, SensorChoice } from './manusensorApi';
import { formatOhm, normalizeSensor } from './moduleProtocol';
import type { Chosen } from './useKontrollmessung';

/** Sensors shown at once in the picker (the app: 50). */
const MAX_CHOICES = 50;

type SensorProps = {
  projects: ProjectChoice[] | null;
  projectsError: string | null;
  sensors: ProjectSensors | null;
  sensorsLoading: boolean;
  sensorsError: string | null;
  project: string | null;
  setProject: (project: string | null) => void;
  chosen: Chosen | null;
  onChoose: (sensor: string, band: string | null) => void;
  onClear: () => void;
  tagNotice: 'unlesbar' | 'ohne_projekt' | null;
};

type ChooseSensor = SensorProps['onChoose'];

const matches = (sensor: SensorChoice, query: string) => {
  if (!query) {
    return true;
  }
  const q = query.trim().toLowerCase();
  return (
    sensor.sensor.includes(q) ||
    String(Number(sensor.sensor)) === q ||
    Boolean(sensor.band?.toLowerCase().includes(q)) ||
    Boolean(sensor.airtable_nr?.toLowerCase().includes(q))
  );
};

/** The chosen sensor in the listed project's sensors (`listed` null: another project's list). */
const findChosen = (chosen: Chosen, sensors: ProjectSensors | null) => {
  const listed = sensors?.projekt === chosen.id.projekt ? sensors : null;
  const info = listed?.sensoren.find((s) => s.sensor === chosen.id.sensor) ?? null;
  const mismatch = Boolean(chosen.id.tagUid && info?.tag_uid && chosen.id.tagUid !== info.tag_uid);
  return { listed, info, mismatch };
};

/** The project select - a project from a tag that isn't in the picker (yet) stays choosable. */
const ProjectSelect = ({
  projects,
  projectsError,
  project,
  onSelect,
}: {
  projects: ProjectChoice[] | null;
  projectsError: string | null;
  project: string | null;
  onSelect: (project: string | null) => void;
}) => {
  const { t } = useTranslation();
  const options = projects ?? [];
  const extra = project && !options.some((p) => p.projekt === project) ? [project] : [];
  return (
    <Form.Group className="mb-3" controlId="manusensor-project">
      <Form.Label>{t('ms_project_label')}</Form.Label>
      <Form.Select
        value={project ?? ''}
        onChange={(event) => onSelect(event.target.value || null)}
        data-testid="manusensor-project"
      >
        <option value="">{projects ? t('ms_project_choose') : t('ms_loading')}</option>
        {extra.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
        {options.map((p) => (
          <option key={p.projekt} value={p.projekt}>
            {p.name ? `${p.projekt} – ${p.name}` : p.projekt} (
            {t('ms_project_measured', { gemessen: p.gemessen, sensoren: p.sensoren })})
          </option>
        ))}
      </Form.Select>
      {projectsError && <div className="ms-notice ms-notice--error">{projectsError}</div>}
      {projects?.length === 0 && <div className="ms-hint">{t('ms_project_none')}</div>}
    </Form.Group>
  );
};

/** Head of the chosen sensor: number, project, band, read from the tag - and "change". */
const ChosenHead = ({ chosen, band, onClear }: { chosen: Chosen; band: string | null; onClear: () => void }) => {
  const { t } = useTranslation();
  return (
    <div className="ms-chosen-head">
      <div>
        <div className="ms-chosen-sensor">{t('ms_sensor_number', { sensor: chosen.id.sensor })}</div>
        <div className="ms-muted">
          {t('ms_project_number', { projekt: chosen.id.projekt })}
          {band && ` · ${t('ms_band', { band })}`}
          {chosen.source === 'tag' && (
            <span className="ms-source">
              <Tag aria-hidden /> {t('ms_from_tag')}
            </span>
          )}
        </div>
      </div>
      <PillButton label={t('ms_change')} onClick={onClear} testId="manusensor-clear" />
    </div>
  );
};

/** The chosen sensor: its factory values, or why they don't fit. */
const ChosenSensor = ({
  chosen,
  sensors,
  onClear,
}: {
  chosen: Chosen;
  sensors: ProjectSensors | null;
  onClear: () => void;
}) => {
  const { t, i18n } = useTranslation();
  const { listed, info, mismatch } = findChosen(chosen, sensors);
  return (
    <div className="ms-chosen" data-testid="manusensor-chosen">
      <ChosenHead chosen={chosen} band={chosen.id.band ?? info?.band ?? null} onClear={onClear} />
      {listed && info && (
        <div className="ms-check ms-check--ok" data-testid="manusensor-check">
          <CheckCircleFill aria-hidden />{' '}
          {info.r_werk_ohm != null
            ? t('ms_check_found', { value: formatOhm(info.r_werk_ohm, i18n.language) })
            : t('ms_check_found_without_r')}
        </div>
      )}
      {listed && !info && (
        <div className="ms-check ms-check--warning" data-testid="manusensor-check">
          <ExclamationTriangleFill aria-hidden /> {t('ms_check_unknown')}
        </div>
      )}
      {mismatch && (
        <div className="ms-check ms-check--warning" data-testid="manusensor-uid-mismatch">
          <ExclamationTriangleFill aria-hidden /> {t('ms_check_uid_mismatch')}
        </div>
      )}
    </div>
  );
};

/** One sensor of the picker: number, band, R_Werk and whether it was measured. */
const SensorChoiceItem = ({ sensor, onChoose }: { sensor: SensorChoice; onChoose: ChooseSensor }) => {
  const { t, i18n } = useTranslation();
  return (
    <li>
      <button
        type="button"
        onClick={() => onChoose(sensor.sensor, sensor.band)}
        data-testid="manusensor-sensor-choice"
        data-test-key={sensor.sensor}
      >
        <strong>{sensor.sensor}</strong>
        {sensor.band && <span>{t('ms_band', { band: sensor.band })}</span>}
        <span className="ms-muted">R_Werk {formatOhm(sensor.r_werk_ohm, i18n.language)}</span>
        {sensor.letzte_messung && (
          <span className="ms-measured" title={t('ms_sensor_measured')}>
            <CheckCircleFill aria-hidden /> {t('ms_sensor_measured')}
          </span>
        )}
      </button>
    </li>
  );
};

/** The loaded project's sensors matching the query, and a typed number that isn't listed. */
const SensorChoices = ({
  list,
  query,
  onChoose,
}: {
  list: ProjectSensors;
  query: string;
  onChoose: ChooseSensor;
}) => {
  const { t } = useTranslation();
  const shown = useMemo(() => list.sensoren.filter((s) => matches(s, query)), [list, query]);
  const typed = normalizeSensor(query);
  const typedListed = Boolean(typed && list.sensoren.some((s) => s.sensor === typed));
  return (
    <>
      {typed && !typedListed && (
        <PillButton
          className="mt-2"
          label={t('ms_sensor_take_typed', { sensor: typed })}
          onClick={() => onChoose(typed, null)}
          testId="manusensor-take-typed"
        />
      )}
      <ul className="ms-sensor-list">
        {shown.slice(0, MAX_CHOICES).map((s) => (
          <SensorChoiceItem key={s.id} sensor={s} onChoose={onChoose} />
        ))}
      </ul>
      {shown.length > MAX_CHOICES && (
        <div className="ms-hint">{t('ms_sensor_more', { count: shown.length - MAX_CHOICES })}</div>
      )}
      {!list.sensoren.length && <div className="ms-hint">{t('ms_sensor_none')}</div>}
    </>
  );
};

/** The sensor picker of the chosen project: search by number, band or Airtable number. */
const SensorPicker = ({
  list,
  loading,
  error,
  query,
  setQuery,
  onChoose,
}: {
  list: ProjectSensors | null;
  loading: boolean;
  error: string | null;
  query: string;
  setQuery: (query: string) => void;
  onChoose: ChooseSensor;
}) => {
  const { t } = useTranslation();
  return (
    <div data-testid="manusensor-sensor-picker">
      <Form.Label htmlFor="manusensor-sensor-search">{t('ms_sensor_label')}</Form.Label>
      <Form.Control
        id="manusensor-sensor-search"
        type="search"
        inputMode="numeric"
        placeholder={t('ms_sensor_search')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        data-testid="manusensor-sensor-search"
      />
      {loading && !list && <Spinner size="sm" className="mt-2" />}
      {error && <div className="ms-notice ms-notice--error">{error}</div>}
      {list && <SensorChoices list={list} query={query} onChoose={onChoose} />}
    </div>
  );
};

/** B1: the project, then the sensor - from the lists, by its number, or the tag on the module. */
export const SensorPanel = ({
  projects,
  projectsError,
  sensors,
  sensorsLoading,
  sensorsError,
  project,
  setProject,
  chosen,
  onChoose,
  onClear,
  tagNotice,
}: SensorProps) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const list = sensors?.projekt === project ? sensors : null;

  return (
    <PanelCard title={t('ms_sensor_title')} testId="manusensor-sensor">
      <ProjectSelect
        projects={projects}
        projectsError={projectsError}
        project={project}
        onSelect={(value) => {
          setProject(value);
          setQuery('');
        }}
      />

      {tagNotice && (
        <div className="ms-notice ms-notice--warning" data-testid="manusensor-tag-notice">
          {t(tagNotice === 'unlesbar' ? 'ms_tag_unreadable' : 'ms_tag_without_project')}
        </div>
      )}

      {chosen ? (
        <ChosenSensor chosen={chosen} sensors={list} onClear={onClear} />
      ) : (
        project && (
          <SensorPicker
            list={list}
            loading={sensorsLoading}
            error={sensorsError}
            query={query}
            setQuery={setQuery}
            onChoose={onChoose}
          />
        )
      )}
      {!project && !chosen && <p className="ms-hint">{t('ms_sensor_hint')}</p>}
    </PanelCard>
  );
};
