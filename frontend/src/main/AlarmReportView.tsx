import { Badge, Button, Card, Container, Form, Spinner } from 'react-bootstrap';
import { ArrowLeft, ArrowRight } from 'react-bootstrap-icons';
import Plot from 'react-plotly.js';
import { PlotlyTouchScroll } from '../components/ui/wheelZoom';

import './AlarmReportView.css';
import { ACCENT, baseLayout, plotConfig, SERIES } from '../styles/chartTheme';
import { type AlarmDailyReport, formatReportDay } from './alarmReportData';
import { ProjectStatusCard, ReportSummaryCard } from './AlarmReportCards';
import AlarmReportCompare from './AlarmReportCompare';
import { useAlarmReports } from './useAlarmReports';

type DailyCount = { date: string; count: number };

/** Daily alarm count graph - a bar clicked selects its day. */
const DailyAlarmsCard = ({
  dailyCounts,
  selectedDate,
  onSelect,
}: {
  dailyCounts: DailyCount[];
  selectedDate: string;
  onSelect: (date: string) => void;
}) => (
  <Card className="border-0 shadow-sm my-4 p-3" data-testid="alarm-report-daily">
    <Card.Body>
      <h6 className="text-muted text-uppercase small mb-3">
        Alarms per day
      </h6>
      {dailyCounts.length === 0 ? (
        <div className="text-muted text-center py-4" data-testid="alarm-report-daily-empty">
          No reports available yet — generate one or wait for the daily
          celery task.
        </div>
      ) : (
        <PlotlyTouchScroll>
          <Plot
            data={[
              {
                x: dailyCounts.map((item) => item.date),
                y: dailyCounts.map((item) => item.count),
                type: 'bar',
                marker: {
                  color: dailyCounts.map((item) =>
                    item.date === selectedDate ? ACCENT : SERIES,
                  ),
                },
                hovertemplate: '%{x}<br>%{y} alarms<extra></extra>',
              },
            ]}
            layout={baseLayout(260, {
              xaxis: { title: 'Date' },
              yaxis: { title: 'Alarms', rangemode: 'tozero' },
            })}
            config={plotConfig}
            style={{ width: '100%' }}
            useResizeHandler
            onClick={(event) => {
              const point = event?.points?.[0];
              const date = point?.x as string | undefined;
              if (date) {onSelect(date);}
            }}
          />
        </PlotlyTouchScroll>
      )}
    </Card.Body>
  </Card>
);

type ReportDayProps = {
  dates: string[];
  selectedDate: string;
  onSelect: (date: string) => void;
  onMove: (offset: number) => void;
  report: AlarmDailyReport | null;
  loading: boolean;
};

/** Navigation + selected report: a day picked (or stepped to) and its report. */
const ReportDayCard = ({ dates, selectedDate, onSelect, onMove, report, loading }: ReportDayProps) => (
  <Card className="border-0 shadow-sm my-4 py-3" data-testid="alarm-report-day">
    <Card.Body>
      <div className="d-flex flex-wrap align-items-center gap-2 ms-2" data-testid="alarm-report-day-nav">
        <Button
          variant="outline-secondary"
          size="sm"
          onClick={() => onMove(-1)}
          title="Previous day"
          data-testid="alarm-report-previous-day"
          aria-label="Previous day"
        >
          <ArrowLeft />
        </Button>
        <Form.Select
          value={selectedDate}
          onChange={(event) => onSelect(event.target.value)}
          className="alarm-report-date-select alarm-report-date-select--nav"
          aria-label="Select report date"
          data-testid="alarm-report-date"
        >
          {dates.length === 0 && (
            <option value="">No reports</option>
          )}
          {dates.map((date) => (
            <option key={date} value={date}>
              {formatReportDay(date)}
            </option>
          ))}
        </Form.Select>
        <Button
          variant="outline-secondary"
          size="sm"
          onClick={() => onMove(1)}
          title="Next day"
          data-testid="alarm-report-next-day"
          aria-label="Next day"
        >
          <ArrowRight />
        </Button>
        {loading && <Spinner size="sm" animation="border" data-testid="alarm-report-day-loading" />}
        {report && (
          <Badge bg="info" pill data-testid="alarm-report-day-badge">
            {formatReportDay(report.date)} · {report.total_count} alarms
          </Badge>
        )}
      </div>

      {loading ? (
        <div className="text-muted text-center py-4" data-testid="alarm-report-day-loading-body">
          <Spinner size="sm" animation="border" /> Loading…
        </div>
      ) : (
        <>
          <ReportSummaryCard report={report} testId="alarm-report-summary" />
          <div className="mt-3">
            <ProjectStatusCard report={report} />
          </div>
        </>
      )}
    </Card.Body>
  </Card>
);

const AlarmReportView = () => {
  const reports = useAlarmReports();
  const { generating, selectedDate, setSelectedDate, sortedDates } = reports;

  return (
    <Container fluid data-testid="page-alarm-report">
      <div className="d-flex flex-wrap justify-content-between align-items-center mb-3 gap-2">
        <h5 className="mb-0">Alarm Reports</h5>
        <div className="d-flex gap-2" data-testid="alarm-report-toolbar">
          <Button variant="outline-secondary" size="sm" onClick={reports.fetchReports} data-testid="alarm-report-refresh">
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={generating}
            onClick={reports.handleGenerate}
            data-testid="alarm-report-generate"
          >
            {generating ? (
              <>
                <Spinner size="sm" animation="border" className="me-1" />
                Generating…
              </>
            ) : (
              'Generate report'
            )}
          </Button>
        </div>
      </div>

      {reports.loading ? (
        <div
          className="d-flex align-items-center gap-2 text-muted py-5 justify-content-center"
          data-testid="alarm-report-loading"
        >
          <Spinner size="sm" animation="border" />
          Loading reports…
        </div>
      ) : (
        <>
          <DailyAlarmsCard dailyCounts={reports.dailyCounts} selectedDate={selectedDate} onSelect={setSelectedDate} />
          <ReportDayCard
            dates={sortedDates}
            selectedDate={selectedDate}
            onSelect={setSelectedDate}
            onMove={reports.moveDate}
            report={reports.report}
            loading={reports.reportLoading}
          />
          <AlarmReportCompare dates={sortedDates} compare={reports.comparison} />
        </>
      )}
    </Container>
  );
};

export default AlarmReportView;
