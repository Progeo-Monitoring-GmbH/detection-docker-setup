import { Badge, Card, Col, Row } from 'react-bootstrap';
import { Calendar3 } from 'react-bootstrap-icons';
import { formatDate } from './dateFormat';
import { childTestId, repeatedTestId, testId as makeTestId } from '../testIds';
import { type AlarmDailyReport, formatReportDay } from './alarmReportData';

/**
 * The cards of a day's alarm report (AlarmReportView): its counts, and the
 * connectivity of the projects that day.
 */

const formatCount = (value: number | null | undefined): string =>
  value == null ? '-' : String(value);

const toMs = (iso?: string | null): number | null => {
  if (!iso) {return null;}
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

/** `testId`: the card's data-testid (one per report shown); its values derive from it. */
export const ReportSummaryCard = ({ report, testId }: { report: AlarmDailyReport | null; testId: string }) => {
  if (!report) {
    return (
      <Card className="border-0 shadow-sm h-100 p-2" data-testid={testId}>
        <Card.Body className="text-muted text-center py-5" data-testid={childTestId(testId, 'empty')}>
          No report for this day yet.
        </Card.Body>
      </Card>
    );
  }

  const peakMs = toMs(report.max_value_at);
  return (
    <Card className="border-0 shadow-sm h-100 p-2" data-testid={testId}>
      <Card.Body>
        <h6 className="text-muted text-uppercase small mb-3" data-testid={childTestId(testId, 'date')}>
          <Calendar3 className="me-1" />
          {formatReportDay(report.date)}
        </h6>
        <Row className="g-3 text-center">
          <Col xs={6} md={4}>
            <div className="fs-4 fw-bold" data-testid={childTestId(testId, 'total')}>
              {formatCount(report.total_count)}
            </div>
            <small className="text-muted">Total</small>
          </Col>
          <Col xs={6} md={4}>
            <div className="fs-4 fw-bold text-danger" data-testid={childTestId(testId, 'active')}>
              {formatCount(report.active_count)}
            </div>
            <small className="text-muted">Active</small>
          </Col>
          <Col xs={6} md={4}>
            <div className="fs-4 fw-bold text-success" data-testid={childTestId(testId, 'normalized')}>
              {formatCount(report.normalized_count)}
            </div>
            <small className="text-muted">Normalized</small>
          </Col>
          <Col xs={6} md={4}>
            <div className="fs-4 fw-bold text-secondary" data-testid={childTestId(testId, 'acknowledged')}>
              {formatCount(report.acknowledged_count)}
            </div>
            <small className="text-muted">Acknowledged</small>
          </Col>
          <Col xs={6} md={4}>
            <div className="fs-4 fw-bold text-warning" data-testid={childTestId(testId, 'stoppage')}>
              {formatCount(report.stoppage_count)}
            </div>
            <small className="text-muted">Stoerung</small>
          </Col>
          <Col xs={6} md={4}>
            <div className="fs-4 fw-bold" data-testid={childTestId(testId, 'max-value')}>
              {formatCount(report.max_value)}
            </div>
            <small className="text-muted">Max value</small>
          </Col>
        </Row>
        <div className="mt-3 small text-muted d-flex flex-wrap gap-3" data-testid={childTestId(testId, 'facts')}>
          <span>
            Locations:{' '}
            <strong>{Object.keys(report.locations || {}).length}</strong>
          </span>
          <span>
            Sensors: <strong>{Object.keys(report.sensors || {}).length}</strong>
          </span>
          {peakMs != null && (
            <span>
              Peak at: <strong>{formatDate(peakMs, 'timeSeconds')}</strong>
            </span>
          )}
        </div>
      </Card.Body>
    </Card>
  );
};

export const ProjectStatusCard = ({ report }: { report: AlarmDailyReport | null }) => {
  if (!report) {
    return null;
  }

  const projects = report.projects || {};
  const entries = Object.entries(projects);
  const grouped = {
    online: entries.filter(([, p]) => p.status === 'online'),
    disconnected: entries.filter(([, p]) => p.status === 'disconnected'),
    dead: entries.filter(([, p]) => p.status === 'dead'),
  };

  const renderList = (
    key: 'online' | 'disconnected' | 'dead',
    showMeta = true,
  ) => {
    const list = grouped[key];
    if (list.length === 0) {
      return (
        <div className="text-muted small py-2" data-testid={makeTestId('alarm-report-projects', key, 'empty')}>
          None
        </div>
      );
    }
    return (
      <ul className="list-unstyled small mb-0" data-testid={makeTestId('alarm-report-projects', key)}>
        {list.map(([id, p]) => (
          <li
            key={id}
            {...repeatedTestId('alarm-report-project', id)}
            className="d-flex justify-content-between gap-2 py-1 border-bottom"
          >
            <span>
              {p.name || `Location ${id}`}
              {p.emailed_disconnect && (
                <span className="ms-1" title="Disconnect mail sent">
                  ✉️
                </span>
              )}
            </span>
            {showMeta && (
              <span className="text-muted">
                {p.device_count ?? 0} dev
                {p.start_of_day_measurements != null ||
                p.end_of_day_measurements != null
                  ? ` · ⬇${p.start_of_day_measurements ?? 0} ⬆${p.end_of_day_measurements ?? 0}`
                  : ''}
              </span>
            )}
          </li>
        ))}
      </ul>
    );
  };

  return (
    <Card className="border-0 shadow-sm p-2" data-testid="alarm-report-projects">
      <Card.Body>
        <div className="d-flex flex-wrap align-items-center gap-3 mb-3">
          <h6 className="text-muted text-uppercase small mb-0">
            Project connectivity
          </h6>
          <Badge bg="success" data-testid="alarm-report-online-count">
            {report.online_count ?? 0} online
          </Badge>
          <Badge bg="danger" data-testid="alarm-report-disconnected-count">
            {report.disconnected_count ?? 0} disconnected
          </Badge>
          <Badge bg="secondary" data-testid="alarm-report-dead-count">
            {report.dead_count ?? 0} dead
          </Badge>
        </div>

        <Row className="g-3">
          <Col md={4}>
            <div className="text-muted small text-uppercase mb-1">Online</div>
            {renderList('online')}
          </Col>
          <Col md={4}>
            <div className="text-muted small text-uppercase mb-1">
              Disconnected
            </div>
            {renderList('disconnected')}
          </Col>
          <Col md={4}>
            <div className="text-muted small text-uppercase mb-1">
              Dead (never sent data)
            </div>
            {renderList('dead')}
          </Col>
        </Row>
      </Card.Body>
    </Card>
  );
};
