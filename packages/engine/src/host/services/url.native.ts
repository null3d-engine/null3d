// The URL and location host service, native side. URL parsing uses the host's TypeScript URL
// implementation, and the base address comes from the device facts hook.

import { requireNativeHostHooks } from '../native-hooks.ts';
import { HostURL } from '../url.ts';

export function url(input: string | URL, base?: string | URL): URL {
	return new HostURL(
		String(input),
		base === undefined ? undefined : String(base),
	) as unknown as URL;
}

export function locationHref(): string {
	return requireNativeHostHooks().deviceFacts().locationHref;
}
