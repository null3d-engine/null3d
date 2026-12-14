// The host interface that engine and add-on code uses instead of browser globals. `currentHost`
// chooses the native implementation when `globalThis.__null3dHost` exists, and the web implementation
// otherwise. `host` forwards each call to the current implementation, so a test can install the
// native hooks after importing this module.

export { createNativeCanvas, NativeCanvas, NativeCanvasContext } from './canvas.ts';
export {
	HostAbortController,
	HostBlob,
	HostHeaders,
	HostImageBitmap,
	HostImageData,
	HostResponse,
} from './helpers.ts';
export { createNativeHost } from './native.ts';
export { isNativeHost, nativeHostHooks } from './native-hooks.ts';
export type * from './types.ts';
export { HostURL, HostURLSearchParams } from './url.ts';
export { createWebHost } from './web.ts';
export {
	createWorkerScope,
	installNativeWorkerScope,
	installWorkerScope,
	NativeWorkerScope,
} from './worker.ts';

import { createNativeHost } from './native.ts';
import { isNativeHost } from './native-hooks.ts';
import type { Host } from './types.ts';
import { createWebHost } from './web.ts';

const web = createWebHost();
const native = createNativeHost();

/** The host for this JavaScript context. */
export function currentHost(): Host {
	return isNativeHost() ? native : web;
}

/** The host for this JavaScript context, as a call-time forwarder. */
export const host: Host = new Proxy({} as Host, {
	get(_target, property) {
		const current = currentHost();
		return current[property as keyof Host];
	},
});
