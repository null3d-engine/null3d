import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CoreGlue } from '../shared/core';
import { CoreMemory } from './memory';

const BUILD = join(import.meta.dir, '../../dist/wasm/single');
const WASM = join(BUILD, 'null3d_bg.wasm');
const GLUE = join(BUILD, 'null3d.js');

type InitGlue = CoreGlue & {
	initSync(options: { module: WebAssembly.Module }): { memory: WebAssembly.Memory };
};

/** The material row bytes of a live material: the core's fixed row of floats. */
function materialRow(memory: WebAssembly.Memory, address: number): Uint8Array {
	return new Uint8Array(memory.buffer, address, 608).slice();
}

describe('scene batch against the wasm core', () => {
	it('writes the same material row as separate calls', async () => {
		if (!existsSync(WASM) || !existsSync(GLUE)) return;
		const glue = (await import(/* @vite-ignore */ pathToFileURL(GLUE).href)) as InitGlue;
		const module = new WebAssembly.Module(readFileSync(WASM));
		const { memory } = glue.initSync({ module });
		if (!memory) throw new Error('the single-threaded core has no memory');
		const status = glue.initEngine(
			0,
			64,
			1,
			64,
			0,
			true,
			0,
			2048,
			0,
			false,
			0,
			false,
			true,
			false,
			0,
			0,
			false,
			false,
			false,
			false,
			16,
		);
		expect(status).toBe(0);
		const direct = glue.createMaterial(0, 0, 1, 1, 1, 1, 0, 0, 0, 0);
		const batched = glue.createMaterial(0, 0, 1, 1, 1, 1, 0, 0, 0, 0);
		expect(direct).not.toBe(0);
		expect(batched).not.toBe(0);
		const core = new CoreMemory(glue, memory);
		const rawNumbers = new Float64Array(memory.buffer, glue.callValues(), 4);
		const batchNumbers = core.callValues();
		for (const values of [
			[0.25, -1.5, 2.75, 3.5],
			[Number.MIN_VALUE, 1e-30, 1e30, -0],
		]) {
			rawNumbers.set(values as number[]);
			expect(glue.setMaterialValues(direct, 0, 4)).toBe(0);
			batchNumbers.set(values as number[]);
			core.glue.setMaterialValues(batched, 0, 4);
		}
		for (const values of [
			[0.375, 0, 0],
			[0.125, 0, 0],
		]) {
			rawNumbers.set(values);
			expect(glue.setMaterialValue(direct, 9)).toBe(0);
			batchNumbers.set(values);
			core.glue.setMaterialValue(batched, 9);
		}
		const directRow = materialRow(memory, glue.materialRow(direct));
		const batchedRow = materialRow(memory, core.glue.materialRow(batched));
		expect(batchedRow).toEqual(directRow);
		glue.destroyEngine();
	});
});
