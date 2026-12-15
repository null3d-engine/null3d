// The base64 host service, native side. JavaScriptCore has no base64 globals, so the host helpers
// encode and decode the text in TypeScript.

import { decodeBase64 as decode, encodeBase64 as encode } from '../helpers.ts';

export function encodeBase64(text: string): string {
	return encode(text);
}

export function decodeBase64(text: string): string {
	return decode(text);
}
