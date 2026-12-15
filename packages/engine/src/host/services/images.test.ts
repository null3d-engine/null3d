import { afterEach, describe, expect, test } from 'bun:test';
import type { HostImageBitmapLike, HostImageBitmapOptions, HostImageDataLike } from '../types.ts';
import {
	createImageBitmap as createNativeImageBitmap,
	createImageData as createNativeImageData,
} from './images.native.ts';
import { createImageBitmap, createImageData } from './images.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const NAMES = ['createImageBitmap', 'ImageData', '__null3dHost'] as const;
const SAVED = new Map<string, PropertyDescriptor | undefined>();

afterEach(() => {
	for (const name of NAMES) {
		const previous = SAVED.get(name);
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
	SAVED.clear();
});

function define(name: (typeof NAMES)[number], value: unknown): void {
	if (!SAVED.has(name)) SAVED.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, { value, writable: true, configurable: true });
}

describe('the image host service', () => {
	test('decodes bitmaps and makes ImageData on the web side', async () => {
		const calls: { source: unknown; options?: HostImageBitmapOptions }[] = [];
		const bitmap: HostImageBitmapLike = {
			width: 4,
			height: 3,
			data: new Uint8ClampedArray(48),
			close() {},
		};
		define('createImageBitmap', async (source: unknown, options?: HostImageBitmapOptions) => {
			calls.push({ source, options });
			return bitmap;
		});
		class FakeImageData {
			readonly width: number;
			readonly height: number;
			readonly data: Uint8ClampedArray;
			readonly colorSpace = 'srgb';

			constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight: number, height?: number) {
				if (typeof dataOrWidth === 'number') {
					this.width = dataOrWidth;
					this.height = widthOrHeight;
					this.data = new Uint8ClampedArray(dataOrWidth * widthOrHeight * 4);
				} else {
					this.width = widthOrHeight;
					this.height = height ?? dataOrWidth.length / (widthOrHeight * 4);
					this.data = dataOrWidth;
				}
			}
		}
		define('ImageData', FakeImageData);
		const source = { kind: 'source' };
		const options: HostImageBitmapOptions = { premultiplyAlpha: 'none', resizeWidth: 2 };
		expect(await createImageBitmap(source, options)).toBe(bitmap);
		expect(calls).toEqual([{ source, options }]);
		const blank = createImageData(2, 3);
		expect([blank.width, blank.height, blank.data.length]).toEqual([2, 3, 24]);
		const pixels = new Uint8ClampedArray(8);
		const image = createImageData(pixels, 2, 1);
		expect(image.data).toBe(pixels);
		expect(image.colorSpace).toBe('srgb');
	});

	test('makes ImageData and transforms bitmaps on the native side', async () => {
		const nativeImage = createNativeImageData(2, 1);
		expect([nativeImage.width, nativeImage.height, nativeImage.data.length]).toEqual([2, 1, 8]);
		const pixels = new Uint8ClampedArray([10, 20, 30, 255]);
		expect(createNativeImageData(pixels, 1, 1).data).toBe(pixels);
		const source: HostImageDataLike = { width: 1, height: 1, data: pixels, colorSpace: 'srgb' };
		const bitmap = await createNativeImageBitmap(source, { colorSpaceConversion: 'none' });
		expect([bitmap.width, bitmap.height, bitmap.format]).toEqual([1, 1, 'rgba8']);
		expect([...(bitmap.data as Uint8ClampedArray)]).toEqual([10, 20, 30, 255]);
		define('__null3dHost', {});
		await expect(createNativeImageBitmap({})).rejects.toThrow(/createImageBitmap/);
	});
});
