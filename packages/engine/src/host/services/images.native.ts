// The image host service, native side. Decoded images arrive from the platform decoder through the
// shared hooks, which apply orientation, alpha and resizing; ImageData is the JavaScriptCore host's
// pixel buffer.

import type { HostBlob } from '../helpers.ts';
import {
	HostImageBitmap,
	HostImageData,
	toArrayBuffer,
	transformDecodedImage,
} from '../helpers.ts';
import { requireNativeHostHooks } from '../native-hooks.ts';
import type {
	HostImageBitmapLike,
	HostImageBitmapOptions,
	HostImageDataLike,
	HostImageSource,
	NativeImageDecodeOptions,
} from '../types.ts';

function isBitmapLike(value: HostImageSource): value is HostImageBitmapLike {
	if (value === null || typeof value !== 'object') return false;
	const bitmap = value as Partial<HostImageBitmapLike>;
	return (
		typeof bitmap.width === 'number' &&
		typeof bitmap.height === 'number' &&
		ArrayBuffer.isView(bitmap.data) &&
		typeof bitmap.close === 'function'
	);
}

function isImageDataLike(value: HostImageSource): value is HostImageDataLike {
	if (value === null || typeof value !== 'object') return false;
	const image = value as Partial<HostImageDataLike>;
	return (
		typeof image.width === 'number' &&
		typeof image.height === 'number' &&
		ArrayBuffer.isView(image.data)
	);
}

async function imageSourceBytes(source: HostImageSource): Promise<ArrayBuffer> {
	if (source === null || typeof source !== 'object')
		throw new Error('null3D: createImageBitmap source is not supported by the native host.');
	const blob = source as Partial<HostBlob>;
	if (typeof blob.arrayBuffer === 'function' && typeof blob.size === 'number') {
		const buffer = await blob.arrayBuffer();
		if (!(buffer instanceof ArrayBuffer))
			throw new TypeError('The image source did not give an ArrayBuffer.');
		return buffer;
	}
	if (source instanceof ArrayBuffer) return source;
	if (ArrayBuffer.isView(source)) return toArrayBuffer(source);
	throw new Error('null3D: createImageBitmap source is not supported by the native host.');
}

function mapImageOptions(options?: HostImageBitmapOptions): NativeImageDecodeOptions {
	const mapped: NativeImageDecodeOptions = {};
	if (options === undefined) return mapped;
	const premultiply = options.premultiplyAlpha;
	if (premultiply !== undefined) {
		if (premultiply === 'none' || premultiply === 'premultiply')
			mapped.premultiplyAlpha = premultiply;
		else if (premultiply !== 'default')
			throw new TypeError(`Unsupported premultiplyAlpha value: ${String(premultiply)}`);
	}
	const color = options.colorSpaceConversion;
	if (color !== undefined) {
		if (color === 'none' || color === 'default') mapped.colorSpaceConversion = color;
		else throw new TypeError(`Unsupported colorSpaceConversion value: ${String(color)}`);
	}
	const orientation = options.imageOrientation;
	if (orientation !== undefined) {
		if (orientation === 'from-image' || orientation === 'flipY')
			mapped.imageOrientation = orientation;
		else
			throw new Error(
				`null3D: createImageBitmap imageOrientation '${String(orientation)}' is not supported by the native host.`,
			);
	}
	const quality = options.resizeQuality;
	if (quality !== undefined) {
		if (quality === 'low' || quality === 'medium' || quality === 'high')
			mapped.resizeQuality = quality;
		else
			throw new Error(
				`null3D: createImageBitmap resizeQuality '${String(quality)}' is not supported by the native host.`,
			);
	}
	if (options.resizeWidth !== undefined) {
		if (!Number.isFinite(options.resizeWidth) || options.resizeWidth <= 0)
			throw new RangeError('The requested image width must be positive and finite.');
		mapped.resizeWidth = options.resizeWidth;
	}
	if (options.resizeHeight !== undefined) {
		if (!Number.isFinite(options.resizeHeight) || options.resizeHeight <= 0)
			throw new RangeError('The requested image height must be positive and finite.');
		mapped.resizeHeight = options.resizeHeight;
	}
	return mapped;
}

/** Decodes an image source through the platform decoder. */
export async function createImageBitmap(
	source: unknown,
	options?: HostImageBitmapOptions,
): Promise<HostImageBitmapLike> {
	const input = source as HostImageSource;
	if (isBitmapLike(input)) return transformDecodedImage(input, options);
	if (isImageDataLike(input)) {
		const format = options?.colorSpaceConversion === 'none' ? 'rgba8' : 'rgba8-srgb';
		return transformDecodedImage(
			new HostImageBitmap(input.width, input.height, input.data, format),
			options,
		);
	}
	const hooks = requireNativeHostHooks();
	const bytes = await imageSourceBytes(input);
	const decoded = await hooks.decodeImage(bytes, mapImageOptions(options));
	return new HostImageBitmap(
		decoded.width,
		decoded.height,
		new Uint8ClampedArray(decoded.pixels),
		decoded.format,
	);
}

/** Makes ImageData from pixels and a size, or blank from a width and height. */
export function createImageData(
	dataOrWidth: Uint8ClampedArray | number,
	widthOrHeight: number,
	height?: number,
): HostImageDataLike {
	return new HostImageData(dataOrWidth, widthOrHeight, height);
}
