import { beforeEach, describe, expect, it } from 'bun:test';
import { EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import { READ_FAILED } from '../shared/control';
import type { CoreGlue } from '../shared/core';
import { PassRead0 } from '../shared/slot';
import { CoreMemory } from './memory';
import { PassReads } from './pass-reads';

beforeEach(() => setErrorFixes(ERROR_FIXES));

describe('PassReads', () => {
	it('fails a read whose bytes the browser failed to give, and sends the next one', async () => {
		const asked: number[] = [];
		const glue = {
			requestPassRead(place: number): number {
				asked.push(place);
				return 1;
			},
		} as unknown as CoreGlue;
		const slots = new Int32Array(PassRead0 + 4);
		const reads = new PassReads(new CoreMemory(glue, new WebAssembly.Memory({ initial: 1 })));
		reads.attach(slots);
		const region = { x: 0, y: 0, width: 1, height: 1, layer: 0 };
		const first = reads.read(2, region).catch((error: unknown) => error);
		void reads.read(3, region);
		Atomics.store(slots, PassRead0, READ_FAILED);
		reads.poll(slots);
		const error = (await first) as EngineError;
		expect(error).toBeInstanceOf(EngineError);
		expect(error.message).toContain('the browser failed to give the bytes');
		expect(asked).toEqual([2, 3]);
	});
});
