// app-file is a standard scheme, so Chromium reads the first path segment as the host and
// lowercases it. A fixed host keeps POSIX paths whole; the old host-less form is still read.
export const APP_FILE_HOST = 'local';

export function appFileUrl(filePath: unknown): string | null {
  const raw = typeof filePath === 'string' ? filePath.trim() : '';
  if (!raw) return null;
  const normalized = raw.replace(/\\/g, '/');
  const absolute = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return `app-file://${APP_FILE_HOST}${absolute.split('/').map(encodeURIComponent).join('/')}`;
}

export function appFilePath(url: unknown, options: { windows?: boolean } = {}): string | null {
  const windows = options.windows ?? true;
  let parsed: URL;
  let pathname: string;
  try {
    parsed = new URL(String(url ?? ''));
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'app-file:') return null;
  const host = parsed.hostname;
  let filePath: string;
  if (host === APP_FILE_HOST || host === '') filePath = pathname;
  else if (windows && /^[a-z]$/i.test(host)) filePath = `${host}:${pathname}`;
  else filePath = `/${host}${pathname}`;
  if (windows && /^\/[a-z]:/i.test(filePath)) filePath = filePath.slice(1);
  return filePath;
}
