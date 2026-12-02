import type { Accept } from 'react-dropzone';

// Typed as Accept: the inferred union of the literals gives every branch
// the other branches' keys as `?: undefined`, which useDropzone rejects.
export const getAcceptesTypes = (kind: string): Accept => {
  const key = (kind || '').toLowerCase();
  if (key === 'cad') {
    return {
      'image/vnd.dwg': ['.dwg'],
      'application/octet-stream': ['.dwg', '.dxf'],
      'application/x-autocad': ['.dwg'],
      'application/acad': ['.dwg'],
      'application/dxf': ['.dxf'],
      'application/x-dxf': ['.dxf'],
    };
  }
  if (key === 'image') {
    return { 'image/*': [] };
  }
  if (key === 'pdf') {
    return { 'application/pdf': ['.pdf'] };
  }
  if (key === 'json') {
    return { 'application/json': ['.json'] };
  }
  return { '*/*': [] };
};

/** Whether one accept part (a MIME type, `type/*`, `*\/*` or `.ext`) takes the file. */
const matchesPart = (part: string, type: string, name: string) => {
  if (part === '*/*') {
    return true;
  }
  if (part.endsWith('/*')) {
    return type.startsWith(part.split('/')[0] + '/');
  }
  if (part.startsWith('.')) {
    return name.endsWith(part);
  }
  return type === part;
};

const matchesAccept = (file: File, parts: string[]) => {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  return parts.some((part) => matchesPart(part, type, name));
};

/**
 * The picked files the box takes - and the error of the last one it doesn't
 * (wrong type or too large), else null.
 */
export const checkFiles = (
  list: ArrayLike<File>,
  types: Accept,
  accept: string,
  maxSizeMB: number,
) => {
  const maxBytes = maxSizeMB * 1024 * 1024;
  const valid: File[] = [];
  let error: string | null = null;
  for (const f of Array.from(list)) {
    // MIME types and extensions: browsers give e.g. .dwg no MIME type.
    const parts = [...Object.keys(types), ...Object.values(types).flat()];
    if (accept && !matchesAccept(f, parts)) {
      error = `Unsupported file type: ${f.type || f.name}`;
      continue;
    }
    if (f.size > maxBytes) {
      error = `File too large: ${(f.size / 1024 / 1024).toFixed(1)} MB (max ${maxSizeMB} MB)`;
      continue;
    }
    valid.push(f);
  }
  return { valid, error };
};

/** The payload's fields as form fields - objects as JSON, null/undefined left out. */
export const appendPayloadToFormData = (
  formData: FormData,
  payload: Record<string, unknown> | null | undefined,
) => {
  const source = payload ?? {};
  if (!Object.keys(source).length) {
    return formData;
  }

  Object.entries(source).forEach(([key, value]) => {
    if (value === undefined || value === null) {
      return;
    }

    if (typeof value === 'object') {
      formData.append(key, JSON.stringify(value));
      return;
    }

    formData.append(key, String(value));
  });

  return formData;
};

/** A key for the picked files and the payload - the same pick is sent once. */
export const uploadSignature = (files: File[], payload: unknown) => {
  const filesSignature = files
    .map((file) => `${file.name}:${file.size}:${file.lastModified}`)
    .join('|');
  return `${filesSignature}:${JSON.stringify(payload ?? {})}`;
};
