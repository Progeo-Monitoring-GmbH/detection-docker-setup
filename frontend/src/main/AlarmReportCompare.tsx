import { Badge, Card, Col, Form, Row, Spinner } from 'react-bootstrap';
import { Check2, XCircle } from 'react-bootstrap-icons';
import Plot from 'react-plotly.js';
import { PlotlyTouchScroll } from '../components/ui/wheelZoom';
import { repeatedTestId, testId as makeTestId } from '../testIds';
import { baseLayout, CATEGORICAL, plotConfig } from '../styles/chartTheme';
import { type AlarmComparison, type AlarmDailyReport, formatReportDay } from './alarmReportData';
import { ReportSummaryCard } from './AlarmReportCards';
import type { ReportComparison } from './useAlarmReports';

type ReportDateSelectProps = {
  label: string;
  testId: string;
  dates: string[];
  value: string;
  onChange: (date: string) => void;
};

const ReportDateSelect = ({ label, dates, value, onChange, testId }: ReportDateSelectProps) => (
  <div>
    <Form.Label className="small text-muted mb-1">{label}</Form.Label>
    <Form.Select
      data-testid={testId}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="alarm-report-date-select"
    >
      <option value="">— select —</option>
      {dates.map((date) => (
        <option key={date} value={date}>
          {formatReportDay(date)}
        </option>
      ))}
    </Form.Select>
  </div>
);

const hourlyTrace = (reportData: AlarmDailyReport | null, name: string, color: string) => {
  const hourly = reportData?.hourly || [];
  return {
    x: hourly.map((entry) => `${entry.hour}:00`),
    y: hourly.map((entry) => entry.count),
    type: 'bar' as const,
    name,
    marker: { color },
  };
};

/** Hourly distribution overlay of the two days. */
const HourlyComparison = ({ comparison, dateA, dateB }: { comparison: AlarmComparison; dateA: string; dateB: string }) => (
  <Card className="border-0 bg-light" data-testid="alarm-report-hourly">
    <Card.Body>
      <h6 className="text-muted text-uppercase small mb-2">
        Hourly distribution
      </h6>
      <PlotlyTouchScroll>
        <Plot
          data={[
            hourlyTrace(comparison.report_a, formatReportDay(dateA), CATEGORICAL[0]),
            hourlyTrace(comparison.report_b, formatReportDay(dateB), CATEGORICAL[1]),
          ]}
          layout={baseLayout(280, {
            barmode: 'group',
            showlegend: true,
            margin: { l: 8, r: 12, t: 28, b: 8 },
            xaxis: { title: 'Hour' },
            yaxis: { title: 'Alarms', rangemode: 'tozero' },
            legend: {
              orientation: 'h',
              x: 0,
              y: 1.02,
              yanchor: 'bottom',
            },
          })}
          config={plotConfig}
          style={{ width: '100%' }}
          useResizeHandler
        />
      </PlotlyTouchScroll>
    </Card.Body>
  </Card>
);

/** The top alarms of one of the two days (`side`: report_a or report_b). */
const TopAlarms = ({ side, data, date }: { side: string; data: AlarmDailyReport | null; date: string }) => (
  <Col md={6}>
    <Card className="border-0 shadow-sm" data-testid={makeTestId('alarm-report-top', side)}>
      <Card.Body>
        <h6 className="text-muted text-uppercase small mb-2">
          Top alarms · {formatReportDay(date)}
        </h6>
        {!data || data.top_alarms.length === 0 ? (
          <div className="text-muted small" data-testid={makeTestId('alarm-report-top', side, 'empty')}>
            No alarms this day.
          </div>
        ) : (
          <ul className="list-unstyled mb-0 small">
            {data.top_alarms.map((alarm) => (
              <li
                // ids repeat across project databases
                key={`${alarm.location_id ?? alarm.location_name ?? ''}:${alarm.id}`}
                className="d-flex justify-content-between gap-2 py-1 border-bottom"
                {...repeatedTestId(
                  'alarm-report-top-alarm',
                  `${side}-${alarm.location_id ?? alarm.location_name ?? ''}:${alarm.id}`,
                )}
              >
                <span>
                  <Check2
                    className="me-1 text-primary"
                    size={12}
                  />
                  #{alarm.id} · {alarm.location_name}
                  {alarm.sensor_ids &&
                    alarm.sensor_ids.length > 0 &&
                    ` · sensors ${alarm.sensor_ids.join(', ')}`}
                </span>
                <strong>{alarm.max_value ?? '-'}</strong>
              </li>
            ))}
          </ul>
        )}
      </Card.Body>
    </Card>
  </Col>
);

/** Two reports picked by day, side by side: counts, hourly distribution, top alarms. */
const AlarmReportCompare = ({ dates, compare }: { dates: string[]; compare: ReportComparison }) => {
  const { compareA, compareB, comparison } = compare;
  return (
    <Card className="border-0 shadow-sm my-4 p-3" data-testid="alarm-report-compare">
      <Card.Body>
        <h6 className="text-muted text-uppercase small mb-3">
          Compare two reports
        </h6>
        <div className="d-flex flex-wrap align-items-end gap-3 mb-3">
          <ReportDateSelect
            label="Report A"
            testId="alarm-report-compare-a"
            dates={dates}
            value={compareA}
            onChange={compare.setCompareA}
          />
          <ReportDateSelect
            label="Report B"
            testId="alarm-report-compare-b"
            dates={dates}
            value={compareB}
            onChange={compare.setCompareB}
          />
          {compare.compareLoading && <Spinner size="sm" animation="border" data-testid="alarm-report-compare-loading" />}
          {compareA && compareB && compareA === compareB && (
            <Badge bg="warning" text="dark" data-testid="alarm-report-compare-same-day">
              <XCircle className="me-1" />
              Choose two different days
            </Badge>
          )}
        </div>

        {comparison ? (
          <>
            <Row className="g-3 mb-3">
              <Col md={6}>
                <ReportSummaryCard report={comparison.report_a} testId="alarm-report-summary-a" />
              </Col>
              <Col md={6}>
                <ReportSummaryCard report={comparison.report_b} testId="alarm-report-summary-b" />
              </Col>
            </Row>

            <HourlyComparison comparison={comparison} dateA={compareA} dateB={compareB} />

            {/* Top alarms side by side */}
            <Row className="g-3 mt-1">
              <TopAlarms key="report_a" side="report_a" data={comparison.report_a} date={compareA} />
              <TopAlarms key="report_b" side="report_b" data={comparison.report_b} date={compareB} />
            </Row>
          </>
        ) : (
          <div className="text-muted text-center py-4" data-testid="alarm-report-compare-empty">
            Select two reports above to compare them.
          </div>
        )}
      </Card.Body>
    </Card>
  );
};

export default AlarmReportCompare;
