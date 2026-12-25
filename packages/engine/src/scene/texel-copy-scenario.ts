// Test support for texel-copy.test.ts, which runs it as a development build and as a release
// build. A texture's texels copy into the core's memory through the memory's kept whole-memory
// views. The fake core below hands out texel addresses in a real WebAssembly memory, and grows the
// memory on the calls that a case names, with the next address past the memory's old end, as a
// growth that moves the texels does. Each case copies texels across such a growth, or copies data
// that is too long for its texture between sentinel values.

import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import { TEXTURE_STAT_MAX_SIZE } from '../generated/core';
import { createMemory } from '../host/services/wasm';
import type { CoreGlue } from '../shared/core';
import { MemoryViews } from '../shared/memory-views';
import { CoreMemory } from './memory';
import { Textures } from './textures';

/** What the copies left in memory. */
export interface TexelCopyResult {
	/**
	 * The values at the address of each case's last copy after the memory grew, with the values
	 * just before them, which the copy must leave at 0, and whether the address moved past the
	 * memory's first size.
	 */
	grown: Record<string, { texels: number[]; before: number[]; moved: boolean }>;
	/** The error code that each case's data, too long for its texture, threw, or 'none'. */
	tooLong: Record<string, string>;
	/** The values just after each too-long case's texels, which must keep their sentinels. */
	after: Record<string, number[]>;
}

/** The bytes of one memory page. */
const PAGE = 65536;
/** The sentinel value of the bytes after a texture's texels. */
const SENTINEL = 0xaa;

/** Textures over a fake core whose memory grows on the texel copies that `growOnCall` names. */
function rig(growOnCall: number[]) {
	const memory = createMemory({ initial: 1, maximum: 64 });
	const views = new MemoryViews(memory);
	let calls = 0;
	let address = 1024;
	const base: Record<string, unknown> = {
		createTexture: () => 7,
		setTextureData: () => {
			calls++;
			if (growOnCall.includes(calls)) {
				const before = views.bytes;
				memory.grow(1);
				address = before + 64;
			}
			return address;
		},
		turnRows: () => {},
		textureStat: (field: number) => (field === TEXTURE_STAT_MAX_SIZE ? 64 : 0),
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
		destroyTexture: () => 0,
	};
	const glue = new Proxy(base, {
		get: (target, key) => (typeof key === 'string' && key in target ? target[key] : () => 0),
	}) as unknown as CoreGlue;
	const core = new CoreMemory(glue, memory);
	const textures = new Textures(core, () => 0 as never, { frame: 3, now: 0 }, 0);
	return { memory: views, textures, core, address: () => address };
}

const bytes = (memory: MemoryViews, at: number, count: number) =>
	Array.from(memory.view(Uint8Array, at, count));
const halves = (memory: MemoryViews, at: number, count: number) =>
	Array.from(memory.view(Uint16Array, at, count));

/** The code of the error that `copy` throws, or 'none'. */
function errorOf(copy: () => void): string {
	try {
		copy();
		return 'none';
	} catch (error) {
		return (error as { code?: string }).code ?? (error as Error).name;
	}
}

/** Runs every case and returns what the copies left. */
export function texelCopies(): TexelCopyResult {
	setErrorFixes(ERROR_FIXES);
	const grown: TexelCopyResult['grown'] = {};
	const tooLong: TexelCopyResult['tooLong'] = {};
	const after: TexelCopyResult['after'] = {};

	// rgba8: the third copy moves past the old end, after the kept view was made.
	{
		const r = rig([3]);
		const texture = r.textures.fromData({ width: 2, height: 2, data: new Uint8Array(16).fill(1) });
		texture.update(new Uint8Array(16).fill(2));
		r.core.heap(Uint8Array);
		texture.update(new Uint8Array(16).fill(3));
		const at = r.address();
		grown.rgba8 = {
			texels: bytes(r.memory, at, 16),
			before: bytes(r.memory, at - 4, 4),
			moved: at >= PAGE,
		};
	}
	// rgb8: the second texture's copy moves, and each texel gains an alpha of 255.
	{
		const r = rig([2]);
		r.textures.fromData({ width: 1, height: 1, data: new Uint8Array(4).fill(9) });
		r.core.heap(Uint8Array);
		r.textures.fromData({
			width: 2,
			height: 1,
			data: Uint8Array.from([1, 2, 3, 4, 5, 6]),
			sourceFormat: 'rgb8',
		});
		const at = r.address();
		grown.rgb8 = {
			texels: bytes(r.memory, at, 8),
			before: bytes(r.memory, at - 4, 4),
			moved: at >= PAGE,
		};
	}
	// Half floats, from half-float data and then from full floats, each copy past a growth.
	{
		const r = rig([3, 4]);
		const texture = r.textures.fromData({
			width: 1,
			height: 2,
			format: 'rgba16float',
			data: new Uint16Array(8).fill(0x1111),
		});
		texture.update(new Uint16Array(8).fill(0x2222));
		r.core.heap(Uint16Array);
		texture.update(new Uint16Array(8).fill(0x3c00));
		let at = r.address();
		grown.halves = {
			texels: halves(r.memory, at, 8),
			before: halves(r.memory, at - 4, 2),
			moved: at >= PAGE,
		};
		texture.update(new Float32Array(8).fill(-2));
		at = r.address();
		grown.floats = {
			texels: halves(r.memory, at, 8),
			before: halves(r.memory, at - 4, 2),
			moved: at >= 2 * PAGE,
		};
	}
	// Data that is too long, with sentinels after the texels.
	{
		const r = rig([]);
		const texture = r.textures.fromData({ width: 2, height: 2, data: new Uint8Array(16).fill(1) });
		const at = r.address();
		r.memory.view(Uint8Array, at + 16, 16).fill(SENTINEL);
		tooLong.rgba8 = errorOf(() => texture.update(new Uint8Array(32).fill(5)));
		after.rgba8 = bytes(r.memory, at + 16, 16);
	}
	for (const [name, data] of [
		['halves', new Uint16Array(8).fill(0x3c00)],
		['floats', new Float32Array(8).fill(1)],
	] as const) {
		const r = rig([]);
		const texture = r.textures.fromData({
			width: 1,
			height: 1,
			format: 'rgba16float',
			data: new Uint16Array(4),
		});
		const at = r.address();
		r.memory.view(Uint8Array, at + 8, 8).fill(SENTINEL);
		tooLong[name] = errorOf(() => texture.update(data));
		after[name] = bytes(r.memory, at + 8, 8);
	}
	return { grown, tooLong, after };
}
