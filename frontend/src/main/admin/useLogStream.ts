import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { useAuth } from '../../../hooks/CoreAuthProvider.tsx';
import axiosConfig from '../../axiosConfig';
import { useLatestRef } from '../../components/ui/useLatestRef';
import { keepLogSocketConnected, type LogMessage, type LogStreamStatus } from './logSocket';

export type { LogStreamStatus } from './logSocket';

/** One file of the file list (log_files_helper.summarize_log_files). */
type LogFileItem = {
  file: string;
  path: string;
  size_bytes: number;
  modified_at: string;
};

// While the socket is down the selected file is read over HTTP instead.
const HTTP_POLL_MS = 5000;
// Appended lines kept in the viewer beyond the requested tail.
const MAX_BUFFER_LINES = 5000;

const keepLastLines = (text: string, count: number) => {
  let index = text.length;
  for (let found = 0; found <= count; found += 1) {
    index = text.lastIndexOf('\n', index - 1);
    if (index < 0) {
      return text;
    }
  }
  return text.slice(index + 1);
};

/** The viewer's text after a log_content (replaces it) or a log_append
 * (added, keeping the last MAX_BUFFER_LINES lines). */
const nextContent = (data: LogMessage, current: string | null) => {
  const text = String(data.content ?? '');
  return data.type === 'log_content' ? text : keepLastLines((current ?? '') + text, MAX_BUFFER_LINES);
};

/** The streamed file's details from a log_content/log_append message. */
const streamedMeta = (data: LogMessage, current: LogFileItem | null): LogFileItem => ({
  file: String(data.file),
  path: String(data.path ?? current?.path ?? ''),
  size_bytes: Number(data.size_bytes ?? 0),
  modified_at: String(data.modified_at ?? ''),
});

const streamFileMessage = (file: string, lines: number) =>
  JSON.stringify({ action: 'stream_file', file, lines });

type Latest = RefObject<{ lines: number; auth: ReturnType<typeof useAuth> }>;

/** The viewer: the selected file's text and details, when it last changed and the last error. */
const useLogViewer = () => {
  const [content, setContent] = useState<string | null>(null);
  const [meta, setMeta] = useState<LogFileItem | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Setters only - stable for the callbacks and effects using them.
  const actions = useMemo(
    () => ({
      setError,
      /** Another file selected: nothing shown until its content arrives. */
      clear: () => {
        setContent(null);
        setError(null);
      },
      /** The file as read over HTTP. */
      showRead: (data: Record<string, unknown>) => {
        setContent(String(data.content || ''));
        setMeta(data as LogFileItem);
        setUpdatedAt(new Date());
      },
      /** A log_content / log_append message of the selected file. */
      receive: (data: LogMessage) => {
        setContent((current) => nextContent(data, current));
        setMeta((current) => streamedMeta(data, current));
        setUpdatedAt(new Date());
        setError(null);
      },
    }),
    [],
  );
  return { content, meta, updatedAt, error, actions };
};

type ViewerActions = ReturnType<typeof useLogViewer>['actions'];

/** The file list and the selected file over HTTP (while the socket is down). */
const useLogHttp = (
  latest: Latest,
  selectedRef: RefObject<string>,
  setFiles: Dispatch<SetStateAction<LogFileItem[] | null>>,
  viewer: ViewerActions,
) => {
  const loadOverHttp = useCallback((file: string) => {
    void axiosConfig.perform_get(
      latest.current.auth,
      `/v1/status/admin/log_files/?file=${encodeURIComponent(file)}&lines=${latest.current.lines}`,
      (response) => {
        const data = response?.data || {};
        if (file !== selectedRef.current) {
          return;
        }
        viewer.showRead(data);
      },
      (requestError) => {
        viewer.setError(String(requestError?.response?.data?.reason || requestError?.message || requestError));
      },
    );
  }, [latest, selectedRef, viewer]);

  const listOverHttp = useCallback(() => {
    void axiosConfig.perform_get(
      latest.current.auth,
      '/v1/status/admin/log_files/',
      (response) => setFiles((response?.data?.files || []) as LogFileItem[]),
      () => setFiles((current) => current ?? []),
    );
  }, [latest, setFiles]);

  return { loadOverHttp, listOverHttp };
};

/**
 * The socket for as long as the panel is open: on (re)connect the file list
 * and the selected file are requested again; the first listed file is
 * streamed when none is selected.
 */
const useLogSocket = ({
  latest,
  wsRef,
  selectedRef,
  setStatus,
  setFiles,
  setSelected,
  viewer,
}: {
  latest: Latest;
  wsRef: RefObject<WebSocket | null>;
  selectedRef: RefObject<string>;
  setStatus: (status: LogStreamStatus) => void;
  setFiles: (files: LogFileItem[]) => void;
  setSelected: (file: string) => void;
  viewer: ViewerActions;
}) => {
  useEffect(() => {
    /** The file list; without a selection its first file is streamed. */
    const receiveFiles = (list: LogFileItem[], ws: WebSocket) => {
      setFiles(list);
      if (!selectedRef.current && list.length > 0) {
        selectedRef.current = list[0].file;
        setSelected(list[0].file);
        ws.send(streamFileMessage(list[0].file, latest.current.lines));
      }
    };
    /** Content of the selected file - messages of a file switched away from are dropped. */
    const receiveLog = (data: LogMessage) => {
      if (data.file === selectedRef.current) {
        viewer.receive(data);
      }
    };
    const handlers: Record<string, (data: LogMessage, ws: WebSocket) => void> = {
      file_list: (data, ws) => receiveFiles((data.files || []) as LogFileItem[], ws),
      log_content: receiveLog,
      log_append: receiveLog,
      error: (data) => viewer.setError(String(data.message ?? 'Error')),
    };

    return keepLogSocketConnected({
      onSocket: (ws) => {
        wsRef.current = ws;
      },
      onStatus: setStatus,
      onOpen: (ws) => {
        viewer.setError(null);
        ws.send(JSON.stringify({ action: 'list_files' }));
        if (selectedRef.current) {
          ws.send(streamFileMessage(selectedRef.current, latest.current.lines));
        }
      },
      onMessage: (data, ws) => handlers[String(data.type)]?.(data, ws),
    });
  }, [latest, wsRef, selectedRef, setStatus, setFiles, setSelected, viewer]);
};

/** Socket down (or never up): the file list and the selected file over HTTP. */
const useHttpFallback = ({
  socketDown,
  files,
  selected,
  selectedRef,
  listOverHttp,
  loadOverHttp,
  select,
}: {
  socketDown: boolean;
  files: LogFileItem[] | null;
  selected: string;
  selectedRef: RefObject<string>;
  listOverHttp: () => void;
  loadOverHttp: (file: string) => void;
  select: (file: string) => void;
}) => {
  useEffect(() => {
    if (!socketDown) {
      return undefined;
    }
    if (files === null) {
      listOverHttp();
    }
    if (!selected) {
      return undefined;
    }
    loadOverHttp(selected);
    const timer = setInterval(() => loadOverHttp(selected), HTTP_POLL_MS);
    return () => clearInterval(timer);
  }, [socketDown, selected, files, listOverHttp, loadOverHttp]);

  // Without a socket the first file is picked from the HTTP list.
  useEffect(() => {
    if (socketDown && !selectedRef.current && files && files.length > 0) {
      select(files[0].file);
    }
  }, [socketDown, files, select, selectedRef]);
};

/**
 * The Admin Panel's live log (progeo.consumer.LogStreamConsumer): own
 * websocket, reconnected with backoff for as long as the panel is open; the
 * selected file is streamed again after every reconnect, and read over HTTP
 * while the socket is down. Messages are handled as they arrive (no state
 * hand-over that could swallow one), appends are added to the content.
 */
const useLogStream = (auth: ReturnType<typeof useAuth>, lines: number) => {
  const [status, setStatus] = useState<LogStreamStatus>('connecting');
  const [files, setFiles] = useState<LogFileItem[] | null>(null);
  const [selected, setSelected] = useState('');
  const { content, meta, updatedAt, error, actions: viewer } = useLogViewer();

  const wsRef = useRef<WebSocket | null>(null);
  const selectedRef = useRef('');
  const latest = useLatestRef({ lines, auth });

  const send = useCallback((payload: object) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const { loadOverHttp, listOverHttp } = useLogHttp(latest, selectedRef, setFiles, viewer);

  const select = useCallback(
    (file: string) => {
      selectedRef.current = file;
      setSelected(file);
      viewer.clear();
      if (!send({ action: 'stream_file', file, lines: latest.current.lines })) {
        loadOverHttp(file);
      }
    },
    [loadOverHttp, send, latest, viewer],
  );

  const refreshFiles = useCallback(() => {
    if (!send({ action: 'list_files' })) {
      listOverHttp();
    }
  }, [listOverHttp, send]);

  // A new tail length: stream the file again with it.
  useEffect(() => {
    if (selectedRef.current) {
      select(selectedRef.current);
    }
  }, [lines, select]);

  useLogSocket({ latest, wsRef, selectedRef, setStatus, setFiles, setSelected, viewer });

  const socketDown = status === 'reconnecting' || status === 'denied';
  useHttpFallback({ socketDown, files, selected, selectedRef, listOverHttp, loadOverHttp, select });

  return { status, files, selected, select, refreshFiles, content, meta, updatedAt, error };
};

export default useLogStream;
