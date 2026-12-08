import axiosConfig from '../../axiosConfig';
import {
  apiErrorOf,
  SESSION_HEADER,
  type Transport,
  VAULT_BASE,
} from './vaultApi';
import { KDF_DEFAULT, type KdfParams } from './vaultCrypto';

/**
 * The portal's transport: the shared axios instance (login token, renewal of
 * an expired one, language) - but not axiosConfig's central error handling:
 * a 403 here is mostly a state of the vault ("locked", "wrong master
 * password"), not a missing right, and the views show it themselves.
 */
const httpTransport: Transport = async (method, path, body, session) => {
  axiosConfig.updateToken();
  try {
    const response = await axiosConfig.holder.request({
      method,
      url: `${VAULT_BASE}${path}`,
      data: method === 'get' ? undefined : (body ?? {}),
      headers: session ? { [SESSION_HEADER]: session } : {},
    });
    return response.data;
  } catch (error) {
    throw apiErrorOf(error);
  }
};

/**
 * What the pages build their client from. One object, so the specs can put a
 * stand-in server and a cheaper key derivation in its place.
 */
export const vaultEnvironment: {
  transport: Transport;
  kdfLeast: Omit<KdfParams, 'salt' | 'alg'>;
} = {
  transport: httpTransport,
  kdfLeast: KDF_DEFAULT,
};
