import { useEffect, useState } from 'react';
import axiosConfig from '../axiosConfig';
import { MIN_POINTS } from '../components/auth/patternLogic';

/**
 * What this server's login page offers besides e-mail and password
 * (backend LoginOptionsView): the login by drawing a pattern is switched on
 * per installation (PATTERN_LOGIN_ENABLED in .env).
 */
export interface LoginOptions {
  patternLogin: boolean;
  patternMinPoints: number;
}

const NONE: LoginOptions = { patternLogin: false, patternMinPoints: MIN_POINTS };

/** The options, null while they load; nothing extra when the server can't be asked. */
export const useLoginOptions = (): LoginOptions | null => {
  const [options, setOptions] = useState<LoginOptions | null>(null);

  useEffect(() => {
    let current = true;
    void axiosConfig.perform_get(
      undefined,
      '/api/auth-support/login-options/',
      (response) => {
        if (current) {
          setOptions({
            patternLogin: response.data?.pattern_login === true,
            patternMinPoints: Number(response.data?.pattern_min_points) || MIN_POINTS,
          });
        }
      },
      () => {
        if (current) {
          setOptions(NONE);
        }
      },
    );
    return () => {
      current = false;
    };
  }, []);

  return options;
};
