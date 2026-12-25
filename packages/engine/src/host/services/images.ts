// The image host service, web side. Bitmap decoding and ImageData reach the browser's own image
// functions at call time, so a test or polyfill that replaces them is seen.

import type { HostImageBitmapLike, HostImageBitmapOptions, HostImageDataLike } from '../types.ts';

interface ImageGlobals {
	readonly createImageBitmap: (
		source: unknown,
		options?: HostImageBitmapOptions,
	) => Promise<unknown>;
	readonly ImageData: new (
		dataOrWidth: Uint8ClampedArray | number,
		widthOrHeight: number,
		height?: number,
	) => HostImageDataLike;
}

/** Decodes `source` into a bitmap, with the browser's resize, orientation and alpha options. */
export function createImageBitmap(
	source: unknown,
	options?: HostImageBitmapOptions,
): Promise<HostImageBitmapLike> {
	return (globalThis as unknown as ImageGlobals).createImageBitmap(
		source,
		options,
	) as Promise<HostImageBitmapLike>;
}

/** Makes ImageData from pixels and a size, or blank from a width and height. */
export function createImageData(
	dataOrWidth: Uint8ClampedArray | number,
	widthOrHeight: number,
	height?: number,
): HostImageDataLike {
	const ImageDataConstructor = (globalThis as unknown as ImageGlobals).ImageData;
	if (typeof dataOrWidth === 'number') return new ImageDataConstructor(dataOrWidth, widthOrHeight);
	return height === undefined
		? new ImageDataConstructor(dataOrWidth, widthOrHeight)
		: new ImageDataConstructor(dataOrWidth, widthOrHeight, height);
}
