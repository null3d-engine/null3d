import { describe, expect, test } from 'bun:test';
import { clone as nativeClone } from './clone.native.ts';
import { clone } from './clone.ts';

describe('the clone host service', () => {
	test('copies values on the web and native sides', () => {
		const value = { a: [1, 2, 3], nested: { text: 'hé' } };
		const copied = clone(value);
		expect(copied).toEqual(value);
		expect(copied).not.toBe(value);
		expect(copied.a).not.toBe(value.a);
		const nativeCopy = nativeClone(value);
		expect(nativeCopy).toEqual(value);
		expect(nativeCopy).not.toBe(value);
	});

	test('moves transferred buffers', () => {
		const buffer = new ArrayBuffer(8);
		const web = clone(buffer, { transfer: [buffer] });
		expect(web.byteLength).toBe(8);
		expect(buffer.byteLength).toBe(0);
		const other = new ArrayBuffer(4);
		const native = nativeClone(other, { transfer: [other] });
		expect(native.byteLength).toBe(4);
		expect(other.byteLength).toBe(0);
	});
});
