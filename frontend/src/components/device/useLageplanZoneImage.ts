import { type RefObject, useEffect, useState } from 'react';
import { useAuth } from '../../../hooks/CoreAuthProvider';
import axiosConfig from '../../axiosConfig';
import { useLatestRef } from '../ui/useLatestRef';

/**
 * The plan image of LageplanZoneOverlay as a data URL, and its natural size
 * (the overlay's coordinate system; set by the measuring <img>). Media files
 * need the Authorization header, which a plain <img> can't send.
 */
export const usePlanImage = (resolvedUrl: string | null) => {
  const auth = useAuth();
  const authRef = useLatestRef(auth);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  // Natural size of the plan image - the overlay's coordinate system.
  const [imageSize, setImageSize] = useState<[number, number] | null>(null);

  useEffect(() => {
    if (!resolvedUrl) {
      return undefined;
    }
    let cancelled = false;
    void axiosConfig.perform_get(
      authRef.current,
      resolvedUrl,
      (response) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (!cancelled && typeof reader.result === 'string') {
            setImageSrc(reader.result);
          }
        };
        reader.readAsDataURL(response.data as Blob);
      },
      () => {
        // No plan image - the zones are still drawn without it.
      },
      { responseType: 'blob' },
    );
    return () => {
      cancelled = true;
    };
  }, [resolvedUrl, authRef]);

  return {
    imageSrc,
    imageSize,
    setImageSize,
    /** No image until another plan's is loaded. */
    clear: () => {
      setImageSrc(null);
      setImageSize(null);
    },
  };
};

/** The element's width while `enabled` (0 before it is measured). */
export const useElementWidth = (ref: RefObject<HTMLElement | null>, enabled: boolean) => {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, ref]);
  return width;
};
