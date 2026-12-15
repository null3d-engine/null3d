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

/** The address of the current module, with the sketch loader's address taking precedence. */
export function importMetaUrl(): string {
	return moduleAddress() ?? import.meta.url;
}
