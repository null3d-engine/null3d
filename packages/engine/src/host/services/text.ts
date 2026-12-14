// The UTF-8 host service, web side. Each call uses the browser's own text codec at call time.

export function utf8Encode(text?: string): Uint8Array<ArrayBuffer> {
	return new globalThis.TextEncoder().encode(text);
}

export function utf8Decode(bytes: ArrayBuffer | ArrayBufferView, fatal?: boolean): string {
	return new globalThis.TextDecoder('utf-8', { fatal: fatal === true }).decode(
		bytes as unknown as Parameters<TextDecoder['decode']>[0],
	);
}
