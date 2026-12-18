import { formatDate } from './dateFormat';

type AlarmProjectStatus = {
  status?: 'online' | 'disconnected' | 'dead';
  name?: string | null;
  project_id?: number | null;
  device_count?: number;
  measurement_count?: number;
  start_of_day_measurements?: number;
  end_of_day_measurements?: number;
  first_measurement_at?: string | null;
  last_measurement_at?: string | null;
  emailed_disconnect?: boolean;
};

export type AlarmDailyReport = {
  id: number;
  date: string;
  total_count: number;
  active_count: number;
  normalized_count: number;
  acknowledged_count: number;
  stoppage_count: number;
  avg_duration_seconds: number | null;
  max_value: number | null;
  peak_sensor_id: number | null;
  max_value_at: string | null;
  online_count: number;
  disconnected_count: number;
  dead_count: number;
  projects: Record<string, AlarmProjectStatus>;
  locations: Record<
    string,
    {
      name?: string;
      project_id?: number | null;
      count?: number;
      active?: number;
      max_value?: number | null;
    }
  >;
  sensors: Record<string, { count?: number; max_value?: number }>;
  hourly: Array<{ hour: number; count: number }>;
  top_alarms: Array<{
    id: number;
    location_id?: number | null;
    location_name?: string | null;
    sensor_ids?: number[];
    max_value?: number | null;
    triggered_at?: string | null;
    status?: number;
    active?: boolean;
  }>;
};

/** Two reports side by side (either day may have none). */
export type AlarmComparison = {
  report_a: AlarmDailyReport | null;
  report_b: AlarmDailyReport | null;
};

/** A report's day ("YYYY-MM-DD") with its weekday. */
export const formatReportDay = (iso: string): string => {
  const ms = new Date(`${iso}T00:00:00`).getTime();
  return Number.isNaN(ms) ? iso : formatDate(ms, 'weekdayDate');
};
