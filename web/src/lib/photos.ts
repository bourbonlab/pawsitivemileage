/** `{ulid}-` prefix the API adds to uploaded filenames so same-named uploads don't collide */
const UNIQUE_PREFIX = /^[0-9A-HJKMNP-TV-Z]{26}-/;

/** Largest file the API takes */
export const MAX_FILE_SIZE = 10 * 1024 * 1024;

/**
 * Original filename of an uploaded photo/document from its S3 key.
 * Handles both `{user}/{vehicle}/{type}/{ulid}-{filename}` and the older
 * `{user}/{vehicle}/{type}/{filename}` keys.
 */
export function photoKeyFilename(key: string): string {
  const name = key.split('/').pop() ?? key;
  return name.replace(UNIQUE_PREFIX, '');
}

/** Where the site serves an uploaded file */
export const photoUrl = (key: string) => `/photos/${key.split('/').map(encodeURIComponent).join('/')}`;

/** False for documents, and for HEIC photos, which most browsers can't show */
export const isImageKey = (key: string) => !/\.(pdf|docx?|hei[cf])$/i.test(key);
