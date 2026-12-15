// The base64 host service, web side. Each call reaches the browser's own base64 functions at call
// time, so a test or polyfill that replaces them is seen.

export function encodeBase64(text: string): string {
	return globalThis.btoa(text);
}

export function decodeBase64(text: string): string {
	return globalThis.atob(text);
}
