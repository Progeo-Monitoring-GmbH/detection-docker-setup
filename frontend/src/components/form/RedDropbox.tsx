import { useEffect, useMemo, useState } from 'react';
import { Col, Form, ProgressBar, Row } from 'react-bootstrap';
import { useDropzone, type Accept } from 'react-dropzone';
import { IPreview, Thumbnail } from '../ui/GalleryHelper.tsx';
import { showErrorBar } from '../ui/Snackbar.jsx';
import { useSnackbar } from 'notistack';
import { childTestId } from '../../testIds';
import { checkFiles, getAcceptesTypes } from './redDropboxFiles';
import { type ConfirmUpload, useRedDropboxUpload } from './useRedDropboxUpload';
import './RedDropbox.css';

/** The drop zone of the box: its files, props and the class of its drag state. */
const useRedDropzone = (
  types: Accept,
  maxBytes: number,
  onDrop: (acceptedFiles: File[]) => void,
) => {
  const { enqueueSnackbar } = useSnackbar();
  const dropzoneOptions = {
    accept: types,
    capture: 'environment',
    maxSize: maxBytes,
    onDrop: (acceptedFiles) => {
      console.log('Files dropped:', acceptedFiles);
      onDrop(acceptedFiles);
    },
    onDropRejected: (fileRejections) => {
      console.log('Rejected files:', fileRejections);
      const reasons = fileRejections
        .map(
          ({ file, errors }) =>
            `${file.name}: ${errors.map((e) => e.message).join(', ')}`,
        )
        .join('; ');
      showErrorBar(enqueueSnackbar, `Rejected! ${reasons}`);
    },
  };
  const dropzone = useDropzone(dropzoneOptions);

  // The look of each drag state: RedDropbox.css.
  const className = [
    'red-dropbox',
    dropzone.isFocused ? 'red-dropbox--focused' : '',
    dropzone.isDragAccept ? 'red-dropbox--accept' : '',
    dropzone.isDragReject ? 'red-dropbox--reject' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { ...dropzone, className };
};

/** Only while a file is on its way - no empty bar under the box. */
const UploadProgress = ({
  testId,
  progress,
}: {
  testId: string;
  progress: number;
}) =>
  progress > 0 ? (
    <ProgressBar
      now={progress}
      variant="success"
      className="red-dropbox-progress"
      data-testid={childTestId(testId, 'progress')}
    />
  ) : null;

/** Under the box: the error of a refused file, and the previews of the picked ones. */
const DropboxResults = ({
  testId,
  error,
  previews,
}: {
  testId: string;
  error: string | null;
  previews: IPreview[];
}) =>
  error || previews.length > 0 ? (
    <Row>
      <Col className={'mt-2'}>
        {error && (
          <div
            className="text-danger small"
            data-testid={childTestId(testId, 'error')}
          >
            {error}
          </div>
        )}
        {previews.map((preview: IPreview, i) => (
          <Thumbnail
            key={`${i}-${preview.src}`}
            src={preview.src}
            width={'250px'}
            alt={`preview-${i}`}
            testId={childTestId(testId, 'preview')}
          />
        ))}
      </Col>
    </Row>
  ) : null;

/**
 * The picked files' check: the error of a refused one, and the previews of
 * the taken ones - cleared when the parent says it `refreshed`.
 */
const usePickedFiles = (
  types: Accept,
  accept: string,
  maxSizeMB: number,
  refreshed: unknown,
) => {
  const [error, setError] = useState<string | null>(null);
  const [previews, setPreviews] = useState<IPreview[]>([]);
  const handleFiles = (list: File[] | null) => {
    setError(null);
    if (!list || list.length === 0) {
      return;
    }
    const checked = checkFiles(list, types, accept, maxSizeMB);
    setError(checked.error);
    if (checked.valid.length) {
      setPreviews(
        checked.valid.map(
          (f) => ({ src: URL.createObjectURL(f), name: f.name }) as IPreview,
        ),
      );
    }
  };
  useEffect(() => {
    if (refreshed) {
      setPreviews([]);
    }
  }, [refreshed]);
  return { error, previews, handleFiles };
};

const RedDropbox = ({
  auth,
  url,
  accept = 'doc',
  callBackProcessing = (() => {}) as (data: any) => void,
  maxSizeMB = 5,
  withPreview = false,
  instantFileUpload = true,
  token = '',
  refreshed = undefined,
  payload = {},
  hint = 'Drag & drop some files here, or click to select files',
  // data-testid of the drop zone; its parts are "<testId>-input", "-progress", "-error", "-preview".
  testId = 'dropzone',
  // Asks before anything is sent (an upload that replaces data): called with
  // the picked files, `send` uploads them, `cancel` drops them - picking the
  // same file again asks again.
  confirmUpload = undefined as ConfirmUpload | undefined,
}) => {
  const _types = useMemo(() => getAcceptesTypes(accept), [accept]);
  const [progress, setProgress] = useState<number>(0);
  const picked = usePickedFiles(_types, accept, maxSizeMB, refreshed);
  const { acceptedFiles, getRootProps, getInputProps, className } =
    useRedDropzone(_types, maxSizeMB * 1024 * 1024, (files) => {
      setProgress(0);
      picked.handleFiles(files);
    });
  useRedDropboxUpload(acceptedFiles, {
    auth,
    url,
    token,
    payload,
    instantFileUpload,
    callBackProcessing,
    confirmUpload,
    setProgress,
  });

  return (
    <Form.Group controlId="formValue">
      <Row>
        <Col>
          <div {...getRootProps({ className })} data-testid={testId}>
            <input
              {...getInputProps()}
              data-testid={childTestId(testId, 'input')}
            />
            <span>{hint}</span>
          </div>
          <UploadProgress testId={testId} progress={progress} />
        </Col>
      </Row>
      <DropboxResults
        testId={testId}
        error={picked.error}
        previews={withPreview ? picked.previews : []}
      />
    </Form.Group>
  );
};
export default RedDropbox;
