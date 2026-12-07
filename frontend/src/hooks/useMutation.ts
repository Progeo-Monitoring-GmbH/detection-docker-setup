import { useCallback, useState } from 'react';
import type { AxiosResponse } from 'axios';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import {
  showRequestError,
  showSuccessBar,
} from '../components/ui/Snackbar.jsx';
import { useLatestRef } from '../components/ui/useLatestRef';
import type { RequestError } from './useRequest';

export type MutationOptions<T> = {
  /** The success snackbar. Without it a success is silent. */
  success?: string;
  /** The error snackbar: "<failure>: <the backend's reason>". Without it a
   * failure is silent - `onError` shows it its own way. axiosConfig's central
   * handling (403 toast, 401 -> login) runs anyway. */
  failure?: string;
  /** With the answer, before run()'s promise resolves. */
  onSuccess?: (response: AxiosResponse<T>) => void;
  onError?: (error: RequestError) => void;
};

export type Mutation = {
  /** While a request of this hook is on its way (buttons disable, spinners). */
  busy: boolean;
  /** POSTs `body` to `url`. Resolves with the answer, undefined after a
   * failure - never rejects, the failure was handled by then. */
  run: <T = any>(
    url: string,
    body?: object,
    options?: MutationOptions<T>,
  ) => Promise<AxiosResponse<T> | undefined>;
};

/**
 * The write side of useRequest: a POST with its busy flag and its snackbars -
 * what the pages otherwise build by hand around axiosConfig.perform_post.
 */
export const useMutation = (): Mutation => {
  // The session's identity changes with every navigation: read when a
  // request starts, so run() stays the same function.
  const auth = useLatestRef(useAuth());
  const { enqueueSnackbar } = useSnackbar();
  const snackbar = useLatestRef(enqueueSnackbar);
  const [pending, setPending] = useState(0);

  const run = useCallback<Mutation['run']>(
    (url, body = {}, options = {}) =>
      new Promise((resolve) => {
        setPending((count) => count + 1);
        void axiosConfig.perform_post(
          auth.current,
          url,
          body,
          (response) => {
            setPending((count) => count - 1);
            if (options.success) {
              showSuccessBar(snackbar.current, options.success);
            }
            options.onSuccess?.(response);
            resolve(response);
          },
          (error: RequestError) => {
            setPending((count) => count - 1);
            if (options.failure) {
              showRequestError(snackbar.current, options.failure, error);
            }
            options.onError?.(error);
            resolve(undefined);
          },
        );
      }),
    [auth, snackbar],
  );

  return { busy: pending > 0, run };
};
