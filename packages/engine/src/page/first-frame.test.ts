import { describe, expect, it } from 'bun:test';
import { EngineError } from '../errors/engine-error';
import { FirstFrame, ResidentGroups, TexturesResident } from './first-frame';

describe('FirstFrame', () => {
	it('resolves once the GPU has finished the first frame, and a later stop changes nothing', async () => {
		const first = new FirstFrame();
		first.drawn();
		first.stopped(false, new EngineError('E1404', 'the render worker failed.'));
		await expect(first.promise).resolves.toBeUndefined();
	});

	it('rejects with the failure that ended the frames before the first one', async () => {
		const first = new FirstFrame();
		const failure = new EngineError('E1404', 'the render worker failed: Unable to create texture.');
		first.stopped(false, failure);
		first.drawn();
		await expect(first.promise).rejects.toBe(failure);
	});

	it('rejects with E1420 when the page stops the engine before its first frame', async () => {
		const first = new FirstFrame();
		first.stopped(false);
		const error = await first.promise.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(EngineError);
		expect((error as EngineError).code).toBe('E1420');
	});

	it('resolves at a stop once the GPU has finished the first frame, before the page saw it', async () => {
		const first = new FirstFrame();
		first.stopped(true);
		await expect(first.promise).resolves.toBeUndefined();
	});

	it('leaves no unhandled rejection when nothing waits for the first frame', async () => {
		const unhandled: unknown[] = [];
		const listen = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', listen);
		try {
			new FirstFrame().stopped(false);
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', listen);
		}
	});
});

describe('TexturesResident', () => {
	it('rejects with the stall error, and a later reached changes nothing', async () => {
		const resident = new TexturesResident();
		const failure = new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.');
		resident.stalled(failure);
		resident.reached();
		await expect(resident.promise).rejects.toBe(failure);
	});

	it('keeps its resolution when the textures reached the GPU before a later stall', async () => {
		const resident = new TexturesResident();
		resident.reached();
		resident.stalled(
			new EngineError('E1109', 'texture upload stalled: 4 textures wait to upload.'),
		);
		await expect(resident.promise).resolves.toBeUndefined();
	});

	it('does not reject while the textures are still uploading', async () => {
		const resident = new TexturesResident();
		await Promise.race([
			new Promise((resolve) => setTimeout(resolve, 10)),
			resident.promise.then(() => expect.unreachable()),
		]);
		resident.reached();
		await expect(resident.promise).resolves.toBeUndefined();
	});
});

describe('ResidentGroups', () => {
	it('resolves each group once the sketch thread reports it, before or after the page asks', async () => {
		const groups = new ResidentGroups();
		const detail = groups.of('detail').promise;
		groups.reached('first-view');
		groups.reached('detail');
		await expect(detail).resolves.toBeUndefined();
		await expect(groups.of('first-view').promise).resolves.toBeUndefined();
	});

	it('warns in development of a wait for a group that no load named once every named group is resident', () => {
		const warnings: string[] = [];
		const warn = console.warn;
		console.warn = (text: string) => warnings.push(text);
		try {
			const groups = new ResidentGroups();
			void groups.of('detial');
			void groups.of('late');
			groups.reached('first-view');
			groups.everyReached();
			expect(warnings).toHaveLength(2);
			expect(warnings[0]).toContain("engine.resident('detial') waits for a residency group");
			// A group that a load names after the start reports as it is resident, with no warning.
			groups.reached('late');
			void groups.of('late');
			void groups.of('first-view');
			void groups.of('typo');
			expect(warnings).toHaveLength(3);
			expect(warnings[2]).toContain("engine.resident('typo')");
		} finally {
			console.warn = warn;
		}
	});

	it('fails every waiting group at a stop, and a group asked for after it at once', async () => {
		const groups = new ResidentGroups();
		const waiting = groups.of('detail').promise;
		const failure = new EngineError('E1404', 'the render worker failed.');
		groups.stopped(failure);
		await expect(waiting).rejects.toBe(failure);
		await expect(groups.of('after').promise).rejects.toBe(failure);
	});
});
