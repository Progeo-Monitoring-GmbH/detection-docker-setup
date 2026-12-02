import { useEffect, useRef } from 'react';
import { useSnackbar } from 'notistack';
import axiosConfig, { defaultErrorCallback } from '../../axiosConfig';
import {
  showErrorBar,
  showRequestError,
  showSuccessBar,
} from '../ui/Snackbar.jsx';
import { appendPayloadToFormData, uploadSignature } from './redDropboxFiles';

/** Asks before the picked files are sent: `send` uploads them, `cancel` drops them. */
export type ConfirmUpload = (
  files: File[],
  send: () => void,
  cancel: () => void,
) => void;

type UploadOptions = {
  auth: Parameters<typeof axiosConfig.perform_post>[0];
  url: string;
  token: string;
  payload: Record<string, unknown>;
  instantFileUpload: boolean;
  callBackProcessing: (data: any) => void;
  confirmUpload?: ConfirmUpload;
  /** The upload's progress in percent - 0 when none is on its way. */
  setProgress: (percent: number) => void;
};

/** Posts the form data to `url` - the bar shows the progress, a snackbar the result. */
const useFileUpload = ({
  auth,
  token,
  payload,
  callBackProcessing,
  setProgress,
}: UploadOptions) => {
  const { enqueueSnackbar } = useSnackbar();

  async function uploadFile(url: string, formData: FormData) {
    const headers = {
      'Content-Type': 'multipart/form-data',
    };
    if (token) {
      headers['Authorization'] = `Token ${token}`;
    }

    appendPayloadToFormData(formData, payload);
    if (Object.keys(payload).length) {
      formData.append('payload', JSON.stringify(payload));
    }

    await axiosConfig.perform_post(
      auth,
      url,
      formData,
      (response) => {
        if (response.data.success) {
          showSuccessBar(enqueueSnackbar, 'Successfully uploaded File');
          callBackProcessing(response.data);
          setProgress(0);
        } else {
          showErrorBar(enqueueSnackbar, 'Failed uploading!');
        }
      },
      (requestError) => {
        defaultErrorCallback(requestError);
        showRequestError(enqueueSnackbar, 'Upload failed', requestError);
        setProgress(0);
      },
      {
        headers: headers,
        onUploadProgress: (event) => {
          if (!event.total) {
            return;
          }
          const percent = Math.round((event.loaded * 100) / event.total);
          setProgress(percent);
        },
      },
    );
  }

  return uploadFile;
};

/**
 * Sends the dropped files once per pick and payload: uploaded right away
 * (instantFileUpload) or handed to callBackProcessing - after confirmUpload,
 * if given.
 */
export const useRedDropboxUpload = (
  acceptedFiles: readonly File[],
  options: UploadOptions,
) => {
  const { url, payload, instantFileUpload, callBackProcessing, confirmUpload } =
    options;
  const uploadFile = useFileUpload(options);
  const processedUploadRef = useRef('');
  // The pick whose upload was cancelled in confirmUpload - not asked about again.
  const declinedRef = useRef<readonly File[] | null>(null);

  useEffect(() => {
    if (!acceptedFiles.length) {
      processedUploadRef.current = '';
      return;
    }

    const signature = uploadSignature(acceptedFiles as File[], payload);
    if (
      processedUploadRef.current === signature ||
      declinedRef.current === acceptedFiles
    ) {
      return;
    }

    processedUploadRef.current = signature;
    const formData = new FormData();
    acceptedFiles.forEach((file, index) => {
      formData.append(`files${index}`, file, file.name);
    });

    appendPayloadToFormData(formData, payload);

    const send = () => {
      if (instantFileUpload) {
        void uploadFile(url, formData);
      } else {
        callBackProcessing(formData);
      }
    };
    if (confirmUpload) {
      const files = acceptedFiles as File[];
      confirmUpload(files, send, () => {
        declinedRef.current = files;
        processedUploadRef.current = '';
      });
    } else {
      send();
    }
    // Per new files/payload only (processedUploadRef guards repeats): the
    // callbacks and url are new on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acceptedFiles, payload]);
};
