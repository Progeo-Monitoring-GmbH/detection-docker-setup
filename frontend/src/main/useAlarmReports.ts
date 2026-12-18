import { useMemo, useState } from 'react';
import { useSnackbar } from 'notistack';

import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { showRequestError, showSuccessBar } from '../components/ui/Snackbar.jsx';
import { useRequest } from '../hooks/useRequest';
import type { AlarmComparison, AlarmDailyReport } from './alarmReportData';

/** The selected day's report (kept while the next day loads). */
const useDayReport = (selectedDate: string) => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  return useRequest<AlarmDailyReport | null>(
    selectedDate ? `/v1/alarm-report/?date=${selectedDate}` : null,
    {
      auth,
      transform: (body) => ((body?.reports || []) as AlarmDailyReport[])[0] || null,
      onError: (error) => showRequestError(enqueueSnackbar, 'Could not load report', error),
    },
  );
};

/** Two days picked from the available reports, and their comparison. */
const useReportComparison = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [compareA, setCompareA] = useState<string>('');
  const [compareB, setCompareB] = useState<string>('');
  const { data: comparison, loading: compareLoading } = useRequest<AlarmComparison>(
    // Without both dates there is no comparison (null drops the last one).
    compareA && compareB ? `/v1/alarm-report/compare/?date_a=${compareA}&date_b=${compareB}` : null,
    {
      auth,
      transform: (body) => ({
        report_a: body?.report_a || null,
        report_b: body?.report_b || null,
      }),
      onError: (error) => showRequestError(enqueueSnackbar, 'Could not compare reports', error),
    },
  );
  return { compareA, setCompareA, compareB, setCompareB, comparison, compareLoading };
};

export type ReportComparison = ReturnType<typeof useReportComparison>;

/** The daily alarm reports (AlarmReportView): the list, the day shown, a comparison - and generating one. */
export const useAlarmReports = () => {
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();

  const [generating, setGenerating] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>('');

  const {
    data: loadedReports,
    loading,
    reload: reloadReports,
  } = useRequest<AlarmDailyReport[]>('/v1/alarm-report/', {
    auth,
    transform: (body) => (body?.reports || []) as AlarmDailyReport[],
    onSuccess: (next) => {
      // Default selection: most recent report.
      if (next.length > 0) {
        setSelectedDate((current) => current || next[0].date);
      }
    },
    onError: (error) => showRequestError(enqueueSnackbar, 'Could not load reports', error),
  });
  const reports = useMemo(() => loadedReports ?? [], [loadedReports]);
  const fetchReports = () => void reloadReports();

  const { data: report, loading: reportLoading } = useDayReport(selectedDate);
  const comparison = useReportComparison();

  const handleGenerate = () => {
    setGenerating(true);
    void axiosConfig.perform_post(
      auth,
      '/v1/alarm-report/generate/',
      { date: selectedDate || undefined },
      (result) => {
        showSuccessBar(
          enqueueSnackbar,
          `Report generated${result?.data?.report?.date ? ` for ${result.data.report.date}` : ''}.`,
        );
        setGenerating(false);
        fetchReports();
      },
      (error) => {
        showRequestError(enqueueSnackbar, 'Could not generate report', error);
        setGenerating(false);
      },
    );
  };

  const moveDate = (offset: number) => {
    if (!selectedDate) {return;}
    // In UTC throughout: local midnight east of UTC is the previous day in toISOString().
    const current = new Date(`${selectedDate}T00:00:00Z`);
    current.setUTCDate(current.getUTCDate() + offset);
    const iso = current.toISOString().slice(0, 10);
    setSelectedDate(iso);
  };

  const dailyCounts = useMemo(() => {
    return [...reports]
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .map((item) => ({
        date: item.date,
        count: item.total_count,
      }));
  }, [reports]);

  const sortedDates = useMemo(
    () => reports.map((item) => item.date).sort(),
    [reports],
  );

  return {
    loading,
    generating,
    handleGenerate,
    fetchReports,
    selectedDate,
    setSelectedDate,
    moveDate,
    report,
    reportLoading,
    comparison,
    dailyCounts,
    sortedDates,
  };
};
