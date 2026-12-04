import { describe, expect, test } from 'bun:test';
import * as entry from '../../textures/index.js';
import { ktx2Format } from '../../textures/ktx2.js';
import {
	BLOCK,
	BLOCK_BYTES,
	fullChain,
	TEXEL_BYTES,
	type TextureMemoryFormat,
	textureBytes,
} from '../../textures/memory.js';
import {
	FORMAT_ASTC_4X4_UNORM,
	FORMAT_BC6H_RGB_UFLOAT,
	FORMAT_BC7_RGBA_UNORM,
	FORMAT_BLOCK_BYTES,
	FORMAT_BLOCK_SIZE,
	FORMAT_ETC2_RGB8_UNORM,
	FORMAT_ETC2_RGBA8_UNORM,
	FORMAT_RGB9E5_UFLOAT,
	FORMAT_RGBA8_UNORM,
	FORMAT_RGBA16_FLOAT,
} from '../generated/gpu';

/** The core's code of each format of the shared tables. */
const CORE_CODES: Record<TextureMemoryFormat, number> = {
	'astc-4x4-unorm': FORMAT_ASTC_4X4_UNORM,
	'bc6h-rgb-ufloat': FORMAT_BC6H_RGB_UFLOAT,
	'bc7-rgba-unorm': FORMAT_BC7_RGBA_UNORM,
	'etc2-rgb8unorm': FORMAT_ETC2_RGB8_UNORM,
	'etc2-rgba8unorm': FORMAT_ETC2_RGBA8_UNORM,
	rgba8unorm: FORMAT_RGBA8_UNORM,
	rgba16float: FORMAT_RGBA16_FLOAT,
	rgb9e5ufloat: FORMAT_RGB9E5_UFLOAT,
};

describe('the texture memory rules that the asset tool shares', () => {
	test("hold the core's block size and bytes for every format", () => {
		for (const [format, bytes] of Object.entries(BLOCK_BYTES)) {
			const code = CORE_CODES[format as TextureMemoryFormat];
			expect([format, FORMAT_BLOCK_SIZE[code], FORMAT_BLOCK_BYTES[code]]).toEqual([
				format,
				BLOCK,
				bytes,
			]);
		}
		for (const [format, bytes] of Object.entries(TEXEL_BYTES)) {
			const code = CORE_CODES[format as TextureMemoryFormat];
			expect([format, FORMAT_BLOCK_SIZE[code], FORMAT_BLOCK_BYTES[code]]).toEqual([
				format,
				1,
				bytes,
			]);
		}
		expect(Object.keys({ ...BLOCK_BYTES, ...TEXEL_BYTES }).sort()).toEqual(
			Object.keys(CORE_CODES).sort(),
		);
	});

	test('count a full chain down to one texel', () => {
		expect([fullChain(1, 1), fullChain(4, 4), fullChain(1024, 512), fullChain(1000, 3)]).toEqual([
			1, 3, 11, 10,
		]);
	});

	test('round each level up to whole blocks, and count every layer', () => {
		// 6 x 6 takes 2 x 2 blocks, 3 x 3 one block and 1 x 1 one block.
		expect(textureBytes('bc7-rgba-unorm', 6, 6, 1, 3)).toBe((4 + 1 + 1) * 16);
		expect(textureBytes('etc2-rgb8unorm', 8, 4, 2, 2)).toBe((2 + 1) * 8 * 2);
		expect(textureBytes('rgba8unorm', 4, 2, 1, fullChain(4, 2))).toBe((8 + 2 + 1) * 4);
		expect(textureBytes('rgba16float', 2, 2, 6, 1)).toBe(2 * 2 * 8 * 6);
	});

	test('refuse a format the engine does not have', () => {
		expect(() => textureBytes('r8unorm' as TextureMemoryFormat, 4, 4, 1, 1)).toThrow(
			'the engine has no texture format "r8unorm"',
		);
	});

	test('pick a KTX2 format by the codec and the formats the device has', () => {
		const uastc = { codec: 'uastc', alpha: false, width: 8, height: 8 } as const;
		const etc1s = { ...uastc, codec: 'etc1s' } as const;
		const phone = { astc: true, etc2: true };
		expect([ktx2Format(phone, uastc), ktx2Format(phone, etc1s)]).toEqual([
			'astc-4x4-unorm',
			'etc2-rgb8unorm',
		]);
		expect(ktx2Format(phone, { ...etc1s, alpha: true })).toBe('etc2-rgba8unorm');
		expect(ktx2Format({ ...phone, bc: true }, etc1s, true)).toBe('bc7-rgba-unorm');
		expect(ktx2Format({ bc: true }, uastc)).toBe('bc7-rgba-unorm');
		expect(ktx2Format({}, uastc)).toBe('rgba8unorm');
		expect(ktx2Format(phone, { ...uastc, width: 6 })).toBe('rgba8unorm');
		expect(ktx2Format({ bc: true }, { ...uastc, codec: 'uastc-hdr' })).toBe('bc6h-rgb-ufloat');
		expect(ktx2Format(phone, { ...uastc, codec: 'uastc-hdr' })).toBe('rgb9e5ufloat');
	});

	test('give both modules through one entry point', () => {
		expect(Object.keys(entry).sort()).toEqual(
			[
				'BLOCK',
				'BLOCK_BYTES',
				'Ktx2Refusal',
				'TEXEL_BYTES',
				'fullChain',
				'ktx2Format',
				'readKtx2Header',
				'textureBytes',
			].sort(),
		);
	});
});
