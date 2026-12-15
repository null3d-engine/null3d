import { afterEach, describe, expect, test } from 'bun:test';
import {
	createBlob as createNativeBlob,
	createObjectUrl as createNativeObjectUrl,
	isBlob as isNativeBlob,
	revokeObjectUrl as revokeNativeObjectUrl,
} from './blob.native.ts';
import { createBlob, createObjectUrl, isBlob, revokeObjectUrl } from './blob.ts';

const created: string[] = [];
afterEach(() => {
	for (const url of created.splice(0)) revokeObjectUrl(url);
});

describe('the blob helpers', () => {
	test('make, identify and address blobs on the web side', async () => {
		const blob = createBlob(['hello ', 'world'], { type: 'text/plain' });
		expect(isBlob(blob)).toBe(true);
		expect(isBlob({})).toBe(false);
		expect(blob.size).toBe(11);
		expect(blob.type).toStartWith('text/plain');
		expect(await blob.text()).toBe('hello world');
		const url = createObjectUrl(blob);
		created.push(url);
		expect(typeof url).toBe('string');
	});

	test('wrap HostBlob and refuse object URLs on the native side', async () => {
		const blob = createNativeBlob(['hello'], { type: 'text/plain' });
		expect(createNativeBlob(['x']).size).toBe(1);
		expect(isNativeBlob(blob)).toBe(true);
		expect(isNativeBlob({})).toBe(false);
		expect(await blob.text()).toBe('hello');
		expect(blob.size).toBe(5);
		expect(() => createNativeObjectUrl()).toThrow(/not available/);
		expect(() => revokeNativeObjectUrl()).not.toThrow();
	});
});
