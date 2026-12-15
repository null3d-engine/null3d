// The URL and location host service, web side. Each call reaches the browser's URL parser and
// location at call time.

import { moduleAddress } from '../module-address.ts';

export function url(input: string | URL, base?: string | URL): URL {
	return (base === undefined
		? new URL(String(input))
		: new URL(String(input), String(base))) as unknown as URL;
}

export function locationHref(): string {
	return (globalThis as { location?: { href?: string } }).location?.href ?? '';
}

/** The address of the current module, with the sketch loader's address taking precedence. */
export function importMetaUrl(): string {
	return moduleAddress() ?? import.meta.url;
}
