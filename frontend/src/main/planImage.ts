import { useEffect, useState } from 'react';
import { useAuth } from '../../hooks/CoreAuthProvider';
import axiosConfig from '../axiosConfig';
import { getBackendUrl } from '../backendUrl';
import { useLatestRef } from '../components/ui/useLatestRef';

/**
 * The plan image of the wizard's plan views (dm-Transfer, Auto-Repair) -
 * media needs the Authorization header, so it is fetched as blob (an object
 * URL, null while loading).
 */
export const usePlanImage = (url: string | null | undefined) => {
  const auth = useAuth();
  const authRef = useLatestRef(auth);
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!url) {
      return undefined;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    void axiosConfig.perform_get(
      authRef.current,
      getBackendUrl(url),
      (response) => {
        if (!cancelled) {
          objectUrl = URL.createObjectURL(response.data as Blob);
          setSrc(objectUrl);
        }
      },
      () => undefined,
      { responseType: 'blob' },
    );
    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [url, authRef]);
  return src;
};

export type ImageSize = { width: number; height: number };

/** The natural size of an image (null until it loaded). */
export const useImageSize = (src: string | null): ImageSize | null => {
  const [size, setSize] = useState<{
    src: string;
    width: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    if (!src) {
      return undefined;
    }
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (!cancelled && image.naturalWidth > 0) {
        setSize({
          src,
          width: image.naturalWidth,
          height: image.naturalHeight,
        });
      }
    };
    image.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);
  return size && size.src === src ? size : null;
};
