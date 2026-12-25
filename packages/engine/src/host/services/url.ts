// The URL and location host service, web side. Each call reaches the browser's URL parser and
// location at call time.

import { moduleAddress } from '../module-address.ts';

export function url(input: string | URL, base?: string | URL): URL {
	return new URL(input, base);
}

type SearchParamsInit =
	| string
	| URLSearchParams
	| ReadonlyArray<readonly [string, string]>
	| Readonly<Record<string, string>>;

export function urlSearchParams(init?: SearchParamsInit): URLSearchParams {
	return new globalThis.URLSearchParams(
		init as unknown as ConstructorParameters<typeof URLSearchParams>[0],
	);
}

export function locationHref(): string {
	return (globalThis as { location?: { href?: string } }).location?.href ?? '';
}

/**
 * The address of a file beside the calling module, with `address` written as a literal relative
 * path. The null3D Vite plugin and the package builds rewrite the call to
 * `new URL(address, import.meta.url)`, so bundlers ship the file beside the module.
 */
export function assetUrl(address: string): URL {
	return new URL(address, import.meta.url);
}

/** True when `value` is a URL object. */
export function isUrl(value: unknown): value is URL {
	return value instanceof URL;
}

/** The address of the current module, with the sketch loader's address taking precedence. */
export function importMetaUrl(): string {
	return moduleAddress() ?? import.meta.url;
}

/** The page address's search text, including the leading question mark, or empty. */
export function locationSearch(): string {
	const search = (globalThis as { location?: { search?: unknown } }).location?.search;
	if (typeof search === 'string') return search;
	const href = locationHref();
	const start = href.indexOf('?');
	if (start < 0) return '';
	const hash = href.indexOf('#', start);
	return href.slice(start, hash < 0 ? undefined : hash);
}

/** The page origin as the context reports it, or undefined where it reports none. */
export function pageOrigin(): string | undefined {
	const origin = (globalThis as { origin?: unknown }).origin;
	return typeof origin === 'string' ? origin : undefined;
}
