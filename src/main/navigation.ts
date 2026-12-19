import { pathToFileURL } from 'node:url';

/**
 * True only for the app's own page: in development the dev server's origin, in production exactly the bundled
 * renderer index file (a hash is ignored, a query or any other file is not).
 */
export function isAppUrl(url: string, rendererIndex: string, devServerUrl?: string): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (devServerUrl) {
    try {
      return target.origin !== 'null' && target.origin === new URL(devServerUrl).origin;
    } catch {
      return false;
    }
  }
  if (target.protocol !== 'file:' || target.search) return false;
  target.hash = '';
  return target.href === pathToFileURL(rendererIndex).href;
}
