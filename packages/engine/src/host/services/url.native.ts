// The URL and location host service, native side. URL parsing uses the host's TypeScript URL
// implementation, and the base address comes from the device facts hook.

import { moduleAddress } from '../module-address.ts';
import { NATIVE_ASSET_BASE, requireNativeHostHooks } from '../native-hooks.ts';
import { HostURL, HostURLSearchParams } from '../url.ts';

export function url(input: string | URL, base?: string | URL): URL {
	return new HostURL(
		String(input),
		base === undefined ? undefined : String(base),
	) as unknown as URL;
}

type SearchParamsInit =
	| string
	| URLSearchParams
	| ReadonlyArray<readonly [string, string]>
	| Readonly<Record<string, string>>;

export function urlSearchParams(init?: SearchParamsInit): URLSearchParams {
	return new HostURLSearchParams(
		init as ConstructorParameters<typeof HostURLSearchParams>[0],
	) as unknown as URLSearchParams;
}

export function locationHref(): string {
	return requireNativeHostHooks().deviceFacts().locationHref;
}

/** The address of a file beside the calling module; native builds rewrite calls before running. */
export function assetUrl(address: string): URL {
	return url(address, importMetaUrl());
}

/** True when `value` is a URL object. */
export function isUrl(value: unknown): value is URL {
	return value instanceof HostURL;
}

/** The address of the current module, or the app address with its start options when none is set. */
export function importMetaUrl(): string {
	const address = moduleAddress();
	if (address !== undefined) return address;
	const globals = globalThis as { __null3dImportMetaUrl?: unknown; __null3dStartOptions?: unknown };
	if (typeof globals.__null3dImportMetaUrl === 'string') return globals.__null3dImportMetaUrl;
	const href = requireNativeHostHooks().deviceFacts().locationHref || NATIVE_ASSET_BASE;
	const options = globals.__null3dStartOptions;
	if (typeof options !== 'string' || options === '') return href;
	const suffix = options.startsWith('?') ? options : `?${options}`;
	return `${href}${href.includes('?') ? `&${suffix.slice(1)}` : suffix}`;
}

/** The native page address's search text, including the leading question mark, or empty. */
export function locationSearch(): string {
	const search = (globalThis as { location?: { search?: unknown } }).location?.search;
	let base = '';
	if (typeof search === 'string') base = search;
	else {
		const href = locationHref();
		const start = href.indexOf('?');
		if (start >= 0) {
			const hash = href.indexOf('#', start);
			base = href.slice(start, hash < 0 ? undefined : hash);
		}
	}
	const options = (globalThis as { __null3dStartOptions?: unknown }).__null3dStartOptions;
	if (typeof options !== 'string' || options === '') return base;
	const extra = options.startsWith('?') ? options.slice(1) : options;
	if (extra === '') return base;
	return base === '' ? `?${extra}` : `${base}&${extra}`;
}

/** The native page origin as the context reports it, or from the app address. */
export function pageOrigin(): string | undefined {
	const origin = (globalThis as { origin?: unknown }).origin;
	if (typeof origin === 'string') return origin;
	const href = locationHref();
	if (href === '') return undefined;
	return new HostURL(href).origin;
}
