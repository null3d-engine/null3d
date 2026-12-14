// The UTF-8 host service, native side. Calls go to the text hooks that the JavaScriptCore host
// installs.

import { toArrayBuffer } from '../helpers.ts';
import { requireNativeHostHooks } from '../native-hooks.ts';

export function utf8Encode(text?: string): Uint8Array<ArrayBuffer> {
	const hooks = requireNativeHostHooks();
	return new Uint8Array(hooks.utf8Encode(text === undefined ? undefined : String(text)));
}

export function utf8Decode(bytes: ArrayBuffer | ArrayBufferView, fatal?: boolean): string {
	return requireNativeHostHooks().utf8Decode(toArrayBuffer(bytes), fatal);
}
