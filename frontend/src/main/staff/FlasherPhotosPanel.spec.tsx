// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  photoDeleteUrl,
  photoImageUrl,
  photoSender,
  photosListUrl,
  photoSize,
  photoSubjects,
  type FlasherPhoto,
  type PhotosPage,
} from './flasherPhotos';
import { SEARCH_DELAY } from './useFlasherPhotos';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Ok = (response: unknown) => void;
type Fail = (error: unknown) => void;

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  snackbar: vi.fn(),
  translation: {
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: 'de' },
  },
}));

vi.mock('../../axiosConfig', () => ({
  default: {
    perform_get: (_auth: unknown, url: string, ok: Ok, fail: Fail) => {
      const data = api.get(url);
      return data && typeof data === 'object' && 'fail' in data
        ? fail(data.fail)
        : ok({ data });
    },
    perform_post: (
      _auth: unknown,
      url: string,
      _data: unknown,
      ok: Ok,
      fail: Fail,
    ) => {
      const data = api.post(url);
      return data && typeof data === 'object' && 'fail' in data
        ? fail(data.fail)
        : ok({ data });
    },
  },
}));
const auth = vi.hoisted(() => ({}));
vi.mock('../../../hooks/CoreAuthProvider', () => ({ useAuth: () => auth }));
vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar: api.snackbar }),
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => api.translation,
}));

const { default: FlasherPhotosPanel } = await import('./FlasherPhotosPanel');

// Invented installations and people only.
const photo = (
  id: string,
  changes: Partial<FlasherPhoto> = {},
): FlasherPhoto => ({
  id,
  serial: '6009511745',
  profile_id: null,
  device_hash: null,
  profile_name: null,
  caption: 'Router im Schaltschrank, Antenne außen',
  taken_at: '2026-12-08T09:30:00+01:00',
  received_at: '2026-12-08T09:31:00+01:00',
  received_by: { username: 'm.monteur', name: 'Mia Monteur' },
  content_type: 'image/jpeg',
  size: 1_258_291,
  width: 2048,
  height: 1536,
  ...changes,
});

const ROUTER = photo('0d6c1f9e-1111-4c1a-9d6e-000000000001');
const PROFILE = photo('0d6c1f9e-2222-4c1a-9d6e-000000000002', {
  serial: null,
  profile_id: '6f1c2d3e-4b5a-4c7d-9e8f-0a1b2c3d4e5f',
  device_hash: '7011-03',
  profile_name: 'Halle 3',
  caption: '',
  received_by: null,
});

const page = (
  photos: FlasherPhoto[],
  total = photos.length,
  offset = 0,
): PhotosPage => ({
  photos,
  total,
  offset,
  limit: 48,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.snackbar.mockReset();
  // The images come as blobs; jsdom has no object URLs.
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
  api.get.mockImplementation((url: string) =>
    url.includes('/image/') ? new Blob(['x']) : page([ROUTER, PROFILE]),
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const render = async () => {
  await act(async () => {
    root.render(<FlasherPhotosPanel />);
  });
};

const byTestId = (id: string, key?: string) =>
  document.body.querySelector<HTMLElement>(
    `[data-testid="${id}"]${key ? `[data-test-key="${key}"]` : ''}`,
  );
const keysOf = (id: string) =>
  [...document.body.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].map(
    (element) => element.dataset.testKey,
  );
const click = (id: string, key?: string) =>
  act(async () => {
    byTestId(id, key)!.click();
  });
const listCalls = () =>
  api.get.mock.calls
    .map(([url]) => url as string)
    .filter((url) => !url.includes('/image/'));

const type = async (value: string) => {
  const input = byTestId('flasher-photos-search') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('flasherPhotos', () => {
  const labels = { router: 'Router', profile: 'Profil' };

  it('names what a photo shows', () => {
    expect(photoSubjects(ROUTER, labels)).toEqual(['Router 6009511745']);
    expect(photoSubjects(PROFILE, labels)).toEqual([
      'Profil Halle 3 (7011-03)',
    ]);
    expect(photoSubjects({ ...PROFILE, profile_name: null }, labels)).toEqual([
      'Profil 7011-03',
    ]);
    expect(
      photoSubjects(
        { ...PROFILE, device_hash: null, profile_name: null },
        labels,
      ),
    ).toEqual([]);
  });

  it('names the sender and the size', () => {
    expect(photoSender(ROUTER)).toBe('Mia Monteur');
    expect(
      photoSender({
        ...ROUTER,
        received_by: { username: 'm.monteur', name: ' ' },
      }),
    ).toBe('m.monteur');
    expect(photoSender(PROFILE)).toBeNull();
    expect(photoSize(1_258_291)).toBe('1,2 MB');
    expect(photoSize(300)).toBe('1 KB');
  });

  it('builds the URLs', () => {
    expect(photosListUrl('  halle 3 ', 48)).toBe(
      '/v1/flasher/photos/?offset=48&limit=48&q=halle+3',
    );
    expect(photoImageUrl(ROUTER.id, true)).toBe(
      `/v1/flasher/photos/${ROUTER.id}/image/?thumb=1`,
    );
  });
});

describe('FlasherPhotosPanel', () => {
  it('shows each photo with its comment and its thumbnail', async () => {
    await render();

    expect(listCalls()).toEqual(['/v1/flasher/photos/?offset=0&limit=48']);
    expect(keysOf('flasher-photo-tile')).toEqual([ROUTER.id, PROFILE.id]);
    const tile = byTestId('flasher-photo-tile', ROUTER.id)!;
    expect(tile.textContent).toContain(
      'Router im Schaltschrank, Antenne außen',
    );
    expect(tile.textContent).toContain('fp_router 6009511745');
    expect(tile.textContent).toContain('Mia Monteur');
    expect(byTestId('flasher-photo-tile', PROFILE.id)!.textContent).toContain(
      'fp_no_caption',
    );
    // The thumbnails, not the files.
    expect(api.get).toHaveBeenCalledWith(photoImageUrl(ROUTER.id, true));
    expect(api.get).not.toHaveBeenCalledWith(photoImageUrl(ROUTER.id));
    expect(tile.querySelector('img')!.getAttribute('src')).toBe('blob:photo');
  });

  it('opens a photo large with its whole comment and steps to the next', async () => {
    await render();
    await click('flasher-photo-tile', ROUTER.id);

    expect(byTestId('flasher-photo-modal')).not.toBeNull();
    expect(api.get).toHaveBeenCalledWith(photoImageUrl(ROUTER.id));
    expect(byTestId('flasher-photo-comment')!.textContent).toBe(
      'Router im Schaltschrank, Antenne außen',
    );
    expect(byTestId('flasher-photo-modal')!.textContent).toContain(
      '2048 × 1536 px · 1,2 MB',
    );
    expect(byTestId('flasher-photo-download')!.getAttribute('download')).toBe(
      `${ROUTER.id}.jpg`,
    );
    expect(byTestId('flasher-photo-previous')).toHaveProperty('disabled', true);

    await click('flasher-photo-next');

    expect(byTestId('flasher-photo-comment')!.textContent).toBe(
      'fp_no_caption',
    );
    expect(byTestId('flasher-photo-modal')!.textContent).toContain('Halle 3');
    expect(byTestId('flasher-photo-next')).toHaveProperty('disabled', true);
  });

  it('searches once typing pauses', async () => {
    vi.useFakeTimers();
    await render();
    api.get.mockImplementation((url: string) =>
      url.includes('/image/') ? new Blob(['x']) : page([PROFILE]),
    );

    await type('hal');
    await type('halle');
    expect(listCalls()).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DELAY);
    });

    expect(listCalls()).toEqual([
      '/v1/flasher/photos/?offset=0&limit=48',
      '/v1/flasher/photos/?offset=0&limit=48&q=halle',
    ]);
    expect(keysOf('flasher-photo-tile')).toEqual([PROFILE.id]);
  });

  it('loads the next page on request', async () => {
    api.get.mockImplementation((url: string) => {
      if (url.includes('/image/')) {
        return new Blob(['x']);
      }
      return url.includes('offset=0')
        ? page([ROUTER], 2)
        : page([PROFILE], 2, 1);
    });
    await render();

    expect(byTestId('flasher-photos-more')!.textContent).toContain('"count":1');

    await click('flasher-photos-more');

    expect(listCalls()).toEqual([
      '/v1/flasher/photos/?offset=0&limit=48',
      '/v1/flasher/photos/?offset=1&limit=48',
    ]);
    expect(keysOf('flasher-photo-tile')).toEqual([ROUTER.id, PROFILE.id]);
    expect(byTestId('flasher-photos-more')).toBeNull();
  });

  it('says when there are none, and when the list or an image fails', async () => {
    api.get.mockImplementation(() => page([]));
    await render();
    expect(byTestId('flasher-photos-empty')!.textContent).toBe('fp_none');

    act(() => root.unmount());
    root = createRoot(container);
    api.get.mockImplementation((url: string) =>
      url.includes('/image/') ? { fail: new Error('404') } : page([ROUTER]),
    );
    await render();
    expect(byTestId('flasher-photo-failed')).not.toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    api.get.mockImplementation(() => ({ fail: new Error('500') }));
    await render();
    expect(api.snackbar).toHaveBeenCalled();
    expect(byTestId('flasher-photos-empty')).not.toBeNull();
  });

  it('deletes a photo after asking - the modal moves on, closes when none is left', async () => {
    api.post.mockImplementation((url: string) => ({ deleted: true, url }));
    await render();
    await click('flasher-photo-tile', ROUTER.id);

    await click('flasher-photo-delete');
    expect(api.post).not.toHaveBeenCalled();
    expect(byTestId('flasher-photo-delete-confirm')!.textContent).toContain(
      'fp_delete_confirm',
    );
    await click('flasher-photo-delete-cancel');
    expect(byTestId('flasher-photo-delete-confirm')).toBeNull();

    await click('flasher-photo-delete');
    await click('flasher-photo-delete-yes');

    expect(api.post).toHaveBeenCalledWith(photoDeleteUrl(ROUTER.id));
    expect(keysOf('flasher-photo-tile')).toEqual([PROFILE.id]);
    expect(byTestId('flasher-photos-count')!.textContent).toContain(
      '"total":1',
    );
    expect(api.snackbar).toHaveBeenCalledWith('fp_deleted', {
      variant: 'success',
    });
    // The next photo, not asked yet.
    expect(byTestId('flasher-photo-modal')!.textContent).toContain('Halle 3');
    expect(byTestId('flasher-photo-delete-confirm')).toBeNull();

    await click('flasher-photo-delete');
    await click('flasher-photo-delete-yes');

    expect(byTestId('flasher-photo-modal')).toBeNull();
    expect(byTestId('flasher-photos-empty')!.textContent).toBe('fp_none');
  });

  it('keeps the photo when deleting fails', async () => {
    api.post.mockImplementation(() => ({ fail: new Error('403') }));
    await render();
    await click('flasher-photo-tile', ROUTER.id);
    await click('flasher-photo-delete');
    await click('flasher-photo-delete-yes');

    expect(api.snackbar).toHaveBeenCalled();
    expect(keysOf('flasher-photo-tile')).toEqual([ROUTER.id, PROFILE.id]);
    expect(byTestId('flasher-photo-modal')).not.toBeNull();
  });
});
