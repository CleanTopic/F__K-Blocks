import { resolveDonateUrl, type DonateId } from '../shared/donate';

type Links = Parameters<typeof resolveDonateUrl>[1];

/**
 * Opens the donation page of service `id`. The URL is looked up here, never taken from the renderer,
 * and validated again. Returns false (and opens nothing) for unknown ids and missing or invalid links.
 */
export async function openDonate(
  id: unknown,
  openExternal: (url: string) => Promise<void>,
  links?: Links,
): Promise<boolean> {
  const url = resolveDonateUrl(id, links);
  if (url === null) return false;
  await openExternal(url);
  return true;
}

export type { DonateId };
