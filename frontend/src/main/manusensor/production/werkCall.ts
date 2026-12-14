import type { AuthContextType } from '../../../../hooks/CoreAuthProvider';
import axiosConfig from '../../../axiosConfig';
import { apiError, httpStatus } from '../manusensorApi';

export type CallResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number | null;
      /** The backend's {"fehler","meldung"[,"feld"]}, if it sent one. */
      fehler: string | null;
      meldung: string;
      feld: string | null;
      body: unknown;
    };

type Method = 'get' | 'post' | 'put' | 'patch';

/** One request to the werk endpoints as a promise - never rejects. */
export const werkCall = <T>(
  auth: AuthContextType | undefined,
  method: Method,
  url: string,
  body?: unknown,
  params?: Record<string, string>,
): Promise<CallResult<T>> =>
  new Promise((resolve) => {
    const ok = (response: { data: T }) => resolve({ ok: true, data: response.data });
    const fail = (error: unknown) => {
      const known = apiError(error);
      resolve({
        ok: false,
        status: httpStatus(error),
        fehler: known?.fehler ?? null,
        meldung: known?.meldung ?? String((error as Error)?.message ?? error),
        feld: known?.feld ?? null,
        body: (error as { response?: { data?: unknown } })?.response?.data ?? null,
      });
    };
    if (method === 'get') {
      void axiosConfig.perform_get(auth, url, ok, fail, params ? { params } : {});
    } else if (method === 'post') {
      void axiosConfig.perform_post(auth, url, body, ok, fail);
    } else if (method === 'put') {
      void axiosConfig.perform_put(auth, url, body, ok, fail);
    } else {
      void axiosConfig.perform_patch(auth, url, body, ok, fail);
    }
  });

/** A refusal that sending again won't change (the app's 400/403/404/409/413/422). */
export const refused = (status: number | null) => [400, 403, 404, 409, 413, 422].includes(status ?? 0);
