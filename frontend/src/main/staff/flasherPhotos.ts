/**
 * /staff/flasher/, tab "Fotos" - the photos of installations the LUA Flasher
 * app took, with the installer's comment (progeo/flasher/photos.py,
 * docs/specs/lua_flasher.md 3.8). Staff only, as the endpoints.
 */

const PHOTOS_URL = '/v1/flasher/photos/';
/** One page of the list ("Mehr laden" asks for the next). */
const PHOTOS_PAGE = 48;

/** The file of a photo - `thumb`: a JPEG of at most 480 px (the tiles). */
export const photoImageUrl = (id: string, thumb = false) =>
  `${PHOTOS_URL}${encodeURIComponent(id)}/image/${thumb ? '?thumb=1' : ''}`;

/** POST: removes the photo and its file (staff). */
export const photoDeleteUrl = (id: string) =>
  `${PHOTOS_URL}${encodeURIComponent(id)}/delete/`;

/** The list's URL for a search and the photos already shown. */
export const photosListUrl = (query: string, offset: number) => {
  const params = new URLSearchParams({
    offset: String(offset),
    limit: String(PHOTOS_PAGE),
  });
  const q = query.trim();
  if (q) {
    params.set('q', q);
  }
  return `${PHOTOS_URL}?${params.toString()}`;
};

export type FlasherPhoto = {
  id: string;
  /** The router it shows - or none. */
  serial: string | null;
  /** The device profile it shows (it may exist only on the phone) - or none. */
  profile_id: string | null;
  device_hash: string | null;
  profile_name: string | null;
  /** The installer's comment ("" without one). */
  caption: string;
  taken_at: string | null;
  received_at: string | null;
  received_by: { username: string; name: string } | null;
  content_type: string;
  size: number;
  width: number;
  height: number;
};

export type PhotosPage = {
  photos: FlasherPhoto[];
  total: number;
  offset: number;
  limit: number;
};

/** What the photo shows: "Router 6009511745", "Profil Halle 3 (7011-03)" - both, or none. */
export const photoSubjects = (
  photo: FlasherPhoto,
  labels: { router: string; profile: string },
) => {
  const subjects: string[] = [];
  if (photo.serial) {
    subjects.push(`${labels.router} ${photo.serial}`);
  }
  const profile = photo.profile_name || photo.device_hash;
  if (profile) {
    const hash =
      photo.profile_name && photo.device_hash ? ` (${photo.device_hash})` : '';
    subjects.push(`${labels.profile} ${profile}${hash}`);
  }
  return subjects;
};

/** Who sent it: the full name, else the username - null when unknown. */
export const photoSender = (photo: FlasherPhoto) =>
  photo.received_by
    ? photo.received_by.name.trim() || photo.received_by.username
    : null;

/** "1,2 MB" / "640 KB" - for the details. */
export const photoSize = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
