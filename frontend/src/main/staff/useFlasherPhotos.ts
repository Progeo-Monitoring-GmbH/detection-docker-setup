import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { showRequestError } from '../../components/ui/Snackbar.jsx';
import { useLatestRef } from '../../components/ui/useLatestRef';
import {
  photoDeleteUrl,
  photoImageUrl,
  photosListUrl,
  type FlasherPhoto,
  type PhotosPage,
} from './flasherPhotos';

/** How long typing pauses before the search is sent (ms). */
export const SEARCH_DELAY = 300;

/**
 * The photos of the "Fotos" tab: the search (sent once typing pauses), the
 * photos shown so far and "Mehr laden" for the next page. A newer search
 * wins over an answer still on its way.
 */
export const useFlasherPhotos = () => {
  const { t } = useTranslation();
  const auth = useAuth();
  const { enqueueSnackbar } = useSnackbar();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [photos, setPhotos] = useState<FlasherPhoto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(
    (offset: number) => {
      const mine = ++request.current;
      axiosConfig.perform_get(
        auth,
        photosListUrl(query, offset),
        (response: { data: PhotosPage }) => {
          if (mine !== request.current) {
            return;
          }
          const page = response.data;
          setPhotos((current) =>
            offset === 0 ? page.photos : [...(current ?? []), ...page.photos],
          );
          setTotal(page.total);
          setLoading(false);
        },
        (error: unknown) => {
          if (mine !== request.current) {
            return;
          }
          setLoading(false);
          setPhotos((current) => current ?? []);
          showRequestError(enqueueSnackbar, t('fp_load_failed'), error);
        },
      );
    },
    // `auth` changes with the path - the list stays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, enqueueSnackbar, t],
  );

  useEffect(() => {
    load(0);
  }, [load]);

  // `loading` only for "Mehr laden" - a new search replaces the list anyway.
  const more = useCallback(() => {
    setLoading(true);
    load(photos?.length ?? 0);
  }, [load, photos]);

  // `deleting`: the id whose deletion is on its way. Gone from the list once
  // the server confirms - "Mehr laden" then starts one earlier, as the server's list.
  const authRef = useLatestRef(auth);
  const [deleting, setDeleting] = useState<string | null>(null);
  const remove = useCallback(
    (id: string, onDeleted?: () => void) => {
      setDeleting(id);
      void axiosConfig.perform_post(
        authRef.current,
        photoDeleteUrl(id),
        {},
        () => {
          setDeleting(null);
          setPhotos((current) =>
            current ? current.filter((photo) => photo.id !== id) : current,
          );
          setTotal((count) => Math.max(0, count - 1));
          enqueueSnackbar(t('fp_deleted'), { variant: 'success' });
          onDeleted?.();
        },
        (error: unknown) => {
          setDeleting(null);
          showRequestError(enqueueSnackbar, t('fp_delete_failed'), error);
        },
      );
    },
    [authRef, enqueueSnackbar, t],
  );

  return {
    search,
    setSearch,
    query,
    photos,
    total,
    loading,
    more,
    remove,
    deleting,
  };
};

/**
 * A photo's file as an object URL (the request needs the login's header, an
 * <img src> would not send it) - fetched once `enabled`, given back when the
 * element goes. `failed`: the request went wrong.
 */
export const usePhotoSrc = (id: string, thumb: boolean, enabled: boolean) => {
  const auth = useAuth();
  const authRef = useLatestRef(auth);
  const url = photoImageUrl(id, thumb);
  const [state, setState] = useState<{
    url: string;
    src: string | null;
    failed: boolean;
  } | null>(null);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let alive = true;
    let objectUrl: string | null = null;
    void axiosConfig.perform_get(
      authRef.current,
      url,
      (response: { data: Blob }) => {
        if (!alive) {
          return;
        }
        objectUrl = URL.createObjectURL(response.data);
        setState({ url, src: objectUrl, failed: false });
      },
      () => {
        if (alive) {
          setState({ url, src: null, failed: true });
        }
      },
      { responseType: 'blob' },
    );
    return () => {
      alive = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [url, enabled, authRef]);

  const current = state?.url === url ? state : null;
  return { src: current?.src ?? null, failed: current?.failed ?? false };
};
