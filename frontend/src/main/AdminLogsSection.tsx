import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Form, Spinner } from 'react-bootstrap';
import {
  ArrowClockwise,
  Download,
  PauseFill,
  PlayFill,
  Search,
} from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../hooks/CoreAuthProvider.tsx';
import { downloadBlob } from '../download';
import PanelCard from '../components/ui/kit/PanelCard';
import PillButton from '../components/ui/kit/PillButton';
import PillSelect from '../components/ui/kit/PillSelect';
import useLogStream, { type LogStreamStatus } from './admin/useLogStream';
import { repeatedTestId } from '../testIds';
import { bytesToReadable, formatTime } from './adminFormat';

/* The live log viewer of the Admin Panel (AdminPanel.tsx). */

const LOG_LINES = ['200', '500', '1000', '2000'];

type LogStream = ReturnType<typeof useLogStream>;
type LogFile = NonNullable<LogStream['files']>[number];

/** The colours per status: .admin-status-pill--<status> in AdminPanel.css. */
const STATUS_KEY: Record<LogStreamStatus, string> = {
  live: 'admin_logs_status_live',
  connecting: 'admin_logs_status_connecting',
  reconnecting: 'admin_logs_status_reconnecting',
  denied: 'admin_logs_status_denied',
};

const StatusPill = ({ status }: { status: LogStreamStatus }) => {
  const { t } = useTranslation();
  return (
    <span
      className={`admin-status-pill admin-status-pill--${status}`}
      data-testid="admin-logs-status"
    >
      <span className="admin-status-dot" />
      {t(STATUS_KEY[status])}
    </span>
  );
};

/** A search field with the magnifier. */
const SearchField = ({
  value,
  onChange,
  placeholder,
  grow = false,
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  grow?: boolean;
  testId: string;
}) => (
  <div className={grow ? 'admin-search admin-search--grow' : 'admin-search'}>
    <Search className="admin-search-icon" size={13} />
    <Form.Control
      size="sm"
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="admin-search-input"
      data-testid={testId}
    />
  </div>
);

/** The log files (filtered by name): a spinner until they are known. */
const LogFileList = ({
  files,
  selected,
  onChoose,
}: {
  files: LogFile[] | null;
  selected: string;
  onChoose: (file: string) => void;
}) => {
  const { t } = useTranslation();
  const [fileFilter, setFileFilter] = useState('');
  const shownFiles = useMemo(() => {
    const needle = fileFilter.trim().toLowerCase();
    return (files ?? []).filter(
      (item) => !needle || item.file.toLowerCase().includes(needle),
    );
  }, [files, fileFilter]);

  let list;
  if (files === null) {
    list = (
      <div
        className="text-muted small py-3 text-center"
        data-testid="admin-logs-files-loading"
      >
        <Spinner size="sm" animation="border" />
      </div>
    );
  } else if (shownFiles.length === 0) {
    list = (
      <div className="text-muted small py-3" data-testid="admin-logs-files-empty">
        {t('admin_logs_no_files')}
      </div>
    );
  } else {
    list = shownFiles.map((item) => (
      <button
        key={item.file}
        type="button"
        onClick={() => onChoose(item.file)}
        title={item.path}
        className={
          item.file === selected
            ? 'admin-log-file admin-log-file--active'
            : 'admin-log-file'
        }
        {...repeatedTestId('admin-logs-file', item.file)}
      >
        <div className="admin-log-file-name">{item.file}</div>
        <div className="admin-log-file-meta">
          {bytesToReadable(item.size_bytes)} ·{' '}
          {formatTime(item.modified_at)}
        </div>
      </button>
    ));
  }

  return (
    <div className="admin-logs-column">
      <SearchField
        value={fileFilter}
        onChange={setFileFilter}
        placeholder={t('admin_logs_filter_files')}
        testId="admin-logs-file-filter"
      />
      <div className="admin-log-files" data-testid="admin-logs-files">
        {list}
      </div>
    </div>
  );
};

/** The shown text: all of it, or the lines matching the filter (with their count). */
const filterLines = (text: string, lineFilter: string) => {
  const needle = lineFilter.trim().toLowerCase();
  if (!needle) {
    return { text, matches: null as number | null };
  }
  const kept = text
    .split('\n')
    .filter((line) => line.toLowerCase().includes(needle));
  return { text: kept.join('\n'), matches: kept.length };
};

/**
 * Follow the end while it is in view; scrolling up stops following.
 * `follow` and `onScroll` for the viewer `ref`.
 */
const useFollowEnd = (shownText: string) => {
  const [follow, setFollow] = useState(true);
  const viewerRef = useRef<HTMLPreElement>(null);

  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    if (viewer && follow) {
      viewer.scrollTop = viewer.scrollHeight;
    }
  }, [shownText, follow]);

  const onScroll = () => {
    const viewer = viewerRef.current;
    if (viewer) {
      setFollow(
        viewer.scrollHeight - viewer.scrollTop - viewer.clientHeight < 24,
      );
    }
  };

  return { follow, setFollow, viewerRef, onScroll };
};

/** Path, size, last update, matches and "paused" of the shown log. */
const LogMeta = ({
  stream,
  matches,
  paused,
}: {
  stream: LogStream;
  matches: number | null;
  paused: boolean;
}) => {
  const { t } = useTranslation();
  const { meta, selected, updatedAt } = stream;
  return (
    <div className="admin-logs-meta" data-testid="admin-logs-meta">
      <span className="admin-logs-path" data-testid="admin-logs-path">
        {meta?.path || selected || '-'}
      </span>
      {meta && <span>{bytesToReadable(meta.size_bytes)}</span>}
      {updatedAt && (
        <span>{t('admin_logs_updated', { time: formatTime(updatedAt) })}</span>
      )}
      {matches != null && (
        <span data-testid="admin-logs-matches">
          {t('admin_logs_matches', { count: matches })}
        </span>
      )}
      {paused && (
        <span className="admin-logs-paused" data-testid="admin-logs-paused">
          {t('admin_logs_paused')}
        </span>
      )}
    </div>
  );
};

type ToolbarProps = {
  lineFilter: string;
  onLineFilter: (value: string) => void;
  lines: string;
  onLines: (value: string) => void;
  follow: boolean;
  onFollow: (follow: boolean) => void;
  wrap: boolean;
  onWrap: (wrap: boolean) => void;
  paused: boolean;
  /** Nothing loaded yet: no pause. */
  canPause: boolean;
  onTogglePause: () => void;
  /** The text to download - empty: nothing to download. */
  text: string;
  selected: string;
};

/** Line filter, line count, follow, wrap, pause and download. */
const LogToolbar = ({
  lineFilter,
  onLineFilter,
  lines,
  onLines,
  follow,
  onFollow,
  wrap,
  onWrap,
  paused,
  canPause,
  onTogglePause,
  text,
  selected,
}: ToolbarProps) => {
  const { t } = useTranslation();
  return (
    <div className="admin-logs-toolbar" data-testid="admin-logs-toolbar">
      <SearchField
        grow
        value={lineFilter}
        onChange={onLineFilter}
        placeholder={t('admin_logs_filter_lines')}
        testId="admin-logs-line-filter"
      />
      <PillSelect
        label={t('admin_logs_lines')}
        options={LOG_LINES.map((value) => ({ value, label: value }))}
        value={lines}
        onChange={onLines}
        testId="admin-logs-lines"
      />
      <Form.Check
        type="switch"
        id="admin-logs-follow"
        className="small mb-0"
        label={t('admin_logs_follow')}
        checked={follow}
        onChange={(event) => onFollow(event.target.checked)}
        data-testid="admin-logs-follow"
      />
      <Form.Check
        type="switch"
        id="admin-logs-wrap"
        className="small mb-0"
        label={t('admin_logs_wrap')}
        checked={wrap}
        onChange={(event) => onWrap(event.target.checked)}
        data-testid="admin-logs-wrap"
      />
      <PillButton
        variant="ghost"
        label={paused ? t('admin_logs_resume') : t('admin_logs_pause')}
        icon={paused ? <PlayFill /> : <PauseFill />}
        disabled={!canPause}
        onClick={onTogglePause}
        testId="admin-logs-pause"
      />
      <PillButton
        variant="ghost"
        label={t('admin_logs_download')}
        icon={<Download />}
        disabled={!text}
        onClick={() =>
          downloadBlob(
            new Blob([text], { type: 'text/plain' }),
            (selected.split('/').pop() || 'log') + '.txt',
          )
        }
        testId="admin-logs-download"
      />
    </div>
  );
};

/** The log text - following its end until scrolled up, then "jump to the end". */
const LogViewer = ({
  viewer,
  wrap,
  text,
}: {
  viewer: ReturnType<typeof useFollowEnd>;
  wrap: boolean;
  text: string;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <pre
        ref={viewer.viewerRef}
        onScroll={viewer.onScroll}
        className={
          wrap
            ? 'admin-log-viewer admin-log-viewer--wrap'
            : 'admin-log-viewer'
        }
        data-testid="admin-logs-viewer"
      >
        {text}
      </pre>
      {!viewer.follow && (
        <div className="admin-logs-end">
          <PillButton
            variant="ghost"
            label={t('admin_logs_jump_end')}
            onClick={() => viewer.setFollow(true)}
            testId="admin-logs-jump-end"
          />
        </div>
      )}
    </>
  );
};

const LogsSection = () => {
  const auth = useAuth();
  const { t } = useTranslation();
  const [lines, setLines] = useState('500');
  const stream = useLogStream(auth, Number(lines));
  const { content, selected, error } = stream;
  const [lineFilter, setLineFilter] = useState('');
  const [paused, setPaused] = useState<string | null>(null);
  const [wrap, setWrap] = useState(false);

  const text = paused ?? content ?? '';
  const filtered = useMemo(() => filterLines(text, lineFilter), [text, lineFilter]);
  const viewer = useFollowEnd(filtered.text);
  const { follow, setFollow } = viewer;

  const choose = (file: string) => {
    setPaused(null);
    setFollow(true);
    stream.select(file);
  };

  return (
    <PanelCard
      testId="admin-logs"
      title={t('admin_logs_title')}
      actions={
        <>
          <StatusPill status={stream.status} />
          <PillButton
            variant="ghost"
            label={t('admin_refresh')}
            icon={<ArrowClockwise />}
            onClick={stream.refreshFiles}
            testId="admin-logs-refresh"
          />
        </>
      }
    >
      <div className="admin-logs-grid">
        <LogFileList files={stream.files} selected={selected} onChoose={choose} />

        <div className="admin-logs-column">
          <LogToolbar
            lineFilter={lineFilter}
            onLineFilter={setLineFilter}
            lines={lines}
            onLines={setLines}
            follow={follow}
            onFollow={setFollow}
            wrap={wrap}
            onWrap={setWrap}
            paused={paused != null}
            canPause={content != null}
            onTogglePause={() =>
              setPaused((current) => (current != null ? null : (content ?? '')))
            }
            text={text}
            selected={selected}
          />

          <LogMeta stream={stream} matches={filtered.matches} paused={paused != null} />
          {error && (
            <div className="admin-logs-error" data-testid="admin-logs-error">
              {error}
            </div>
          )}

          <LogViewer
            viewer={viewer}
            wrap={wrap}
            text={
              content == null && selected
                ? t('ui_loading')
                : filtered.text || t('admin_logs_empty')
            }
          />
        </div>
      </div>
    </PanelCard>
  );
};

export default LogsSection;
