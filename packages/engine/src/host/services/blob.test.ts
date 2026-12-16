import { afterEach, describe, expect, test } from 'bun:test';
import { NATIVE_ASSET_BASE } from '../native-hooks.ts';
import {
	createBlob as createNativeBlob,
	createObjectUrl as createNativeObjectUrl,
	isBlob as isNativeBlob,
	revokeObjectUrl as revokeNativeObjectUrl,
} from './blob.native.ts';
import { createBlob, createObjectUrl, isBlob, revokeObjectUrl } from './blob.ts';
import { createNativeNetworkService } from './network.native.ts';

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

	test('wrap HostBlob on the native side', async () => {
		const blob = createNativeBlob(['hello'], { type: 'text/plain' });
		expect(createNativeBlob(['x']).size).toBe(1);
		expect(isNativeBlob(blob)).toBe(true);
		expect(isNativeBlob({})).toBe(false);
		expect(await blob.text()).toBe('hello');
		expect(blob.size).toBe(5);
	});

	test('address native blobs through the host table, and fetch them', async () => {
		// The host's table, as the native host keeps it for every context.
		const table = new Map<string, { bytes: ArrayBuffer; type: string }>();
		let next = 1;
		const target = globalThis as { __null3dHost?: unknown };
		target.__null3dHost = {
			blobUrlCreate: (bytes: ArrayBuffer, type: string, origin: string) => {
				const url = `blob:${origin}/${next++}`;
				table.set(url, { bytes: bytes.slice(0), type });
				return url;
			},
			blobUrlRevoke: (url: string) => table.delete(url),
			blobUrlRead: (url: string) => table.get(url) ?? null,
		};
		try {
			const inner = createNativeBlob([new Uint8Array([1, 2])]);
			const blob = createNativeBlob([inner, 'ab'], { type: 'Model/GLTF-Binary' });
			const url = createNativeObjectUrl(blob);
			expect(url).toBe(`blob:${new URL(NATIVE_ASSET_BASE).origin}/1`);
			const network = createNativeNetworkService();
			const response = await network.fetch(url);
			expect(response.status).toBe(200);
			expect(response.headers.get('content-type')).toBe('model/gltf-binary');
			expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 97, 98]);
			revokeNativeObjectUrl(url);
			await expect(network.fetch(url)).rejects.toThrow(/names no blob/);
			const later: ReturnType<typeof createNativeBlob> = createNativeBlob([
				{
					size: 1,
					type: '',
					arrayBuffer: async () => new ArrayBuffer(1),
					text: async () => 'x',
					slice: () => later,
				},
			]);
			expect(() => createNativeObjectUrl(later)).toThrow(/all in memory/);
		} finally {
			delete target.__null3dHost;
		}
		expect(() => createNativeObjectUrl(createNativeBlob(['x']))).toThrow(/object addresses/);
		expect(() => revokeNativeObjectUrl('blob:x/1')).not.toThrow();
	});
});
