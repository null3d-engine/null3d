import { afterEach, describe, expect, test } from 'bun:test';
import { TEXTURE_RESIDENCY_GROUPS } from '../generated/core';
import { checkResidentOptions, type TextureProgressFigures } from '../shared/texture-progress';
import { type GroupedTexture, ResidencyGroups } from './residency';

interface Report {
	phase: 'decode' | 'upload';
	done: number;
	total: number;
	group: string;
	figures?: TextureProgressFigures;
}

/** Waits past the reporter's interval, so every queued figure has sent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

/** The groups that the current test made, whose timers stop when the test ends. */
const trackers: ResidencyGroups[] = [];

afterEach(() => {
	// A group this test left waiting keeps a heartbeat of its own, which would fire in a later
	// test file of this process.
	for (const groups of trackers.splice(0)) groups.abandon();
});

/** A scene's groups whose reports and group moves the test reads. */
function groupsOf() {
	const reports: Report[] = [];
	const moves: string[] = [];
	const groups = new ResidencyGroups((phase, done, total, figures, group) =>
		reports.push({ phase, done, total, group, figures }),
	);
	trackers.push(groups);
	groups.textures = {
		setGroup: (texture, id) => moves.push(`set ${texture.handle} ${id}`),
		joinGroup: (texture, id) => moves.push(`join ${texture.handle} ${id}`),
		setPriority: (texture, priority) => moves.push(`priority ${texture.handle} ${priority}`),
		waitingGroups: 0,
		waitingFullGroups: 0,
	};
	return { groups, reports, moves };
}

/** A texture whose upload the test sets. */
function fakeTexture(handle: number): GroupedTexture & { uploaded: boolean; live: boolean } {
	return { handle, uploaded: false, live: true, decodedBytes: 16 };
}

/** The last report of a phase for one group. */
function lastOf(reports: readonly Report[], phase: Report['phase'], group: string) {
	return reports.filter((report) => report.phase === phase && report.group === group).at(-1);
}

describe('residency groups', () => {
	test('gives the first view id 0 and each new name the next id, and refuses a bad name', () => {
		const { groups } = groupsOf();
		expect(groups.id(undefined, 'assets.loadTexture')).toBe(0);
		expect(groups.id('first-view', 'assets.loadTexture')).toBe(0);
		expect(groups.id('detail', 'assets.loadTexture')).toBe(1);
		expect(groups.id('far', 'assets.loadTexture')).toBe(2);
		expect(groups.id('detail', 'assets.loadTexture')).toBe(1);
		expect(groups.named).toBe(0b111);
		expect(() => groups.id('', 'assets.loadTexture')).toThrow('E1226');
		expect(() => groups.id(3, 'assets.loadTexture')).toThrow('E1226');
		const heard: string[] = [];
		groups.onNamed = (name, id) => heard.push(`${name} ${id}`);
		expect(groups.known('waited')).toBeUndefined();
		expect(groups.id('waited', 'assets.loadTexture')).toBe(3);
		expect(groups.id('waited', 'assets.loadTexture')).toBe(3);
		expect(heard).toEqual(['waited 3']);
		expect(groups.named).toBe(0b1111);
		for (let k = groups.named.toString(2).length; k < TEXTURE_RESIDENCY_GROUPS; k++)
			groups.id(`group ${k}`, 'assets.loadTexture');
		expect(groups.named).toBe(2 ** TEXTURE_RESIDENCY_GROUPS - 1);
		expect(() => groups.id('one too many', 'assets.loadTexture')).toThrow('E1226');
		groups.beginSetup();
		expect(groups.named).toBe(0b1);
		expect(groups.known('waited')).toBeUndefined();
	});

	test('keeps a group busy from a load’s start to its end, and a call that waits keeps every group busy', () => {
		const { groups } = groupsOf();
		groups.beginSetup();
		const first = groups.begin(undefined, 'assets.loadTexture');
		const detail = groups.begin('detail', 'assets.loadGltf');
		const again = groups.begin('detail', 'assets.loadGltf');
		expect(groups.loads).toBe(0b11);
		first.end();
		first.end();
		expect(groups.loads).toBe(0b10);
		detail.end();
		expect(groups.loads).toBe(0b10);
		again.end();
		expect(groups.loads).toBe(0);
		const release = groups.holdCall();
		expect(groups.loads).toBe(0b11);
		release();
		release();
		expect(groups.loads).toBe(0);
	});

	test('a load of a freed scene counts nothing in the next scene', () => {
		const { groups } = groupsOf();
		groups.beginSetup();
		const old = groups.begin(undefined, 'assets.loadTexture');
		const release = groups.holdCall();
		groups.beginSetup();
		const fresh = groups.begin(undefined, 'assets.loadTexture');
		old.end();
		release();
		expect(groups.loads).toBe(0b1);
		fresh.end();
		expect(groups.loads).toBe(0);
	});

	test('counts a first view’s load that started in the setup and lands after it ends', async () => {
		const { groups, reports } = groupsOf();
		groups.beginSetup();
		const load = groups.begin(undefined, 'assets.loadTexture');
		load.expect('/late.ktx2');
		groups.endSetup();
		const texture = fakeTexture(7);
		load.decodedTexture(texture, '/late.ktx2');
		load.end();
		texture.uploaded = true;
		groups.poll();
		await settle();
		expect(lastOf(reports, 'decode', 'first-view')).toMatchObject({ done: 1, total: 1 });
		expect(lastOf(reports, 'upload', 'first-view')).toMatchObject({ done: 1, total: 1 });
	});

	test('the first view counts the loads of the start until its textures are resident', async () => {
		const { groups, reports } = groupsOf();
		groups.beginSetup();
		groups.endSetup();
		// A load at the first frame still counts: the start waits for it.
		const atFirstFrame = groups.begin(undefined, 'assets.loadTexture', undefined, '/first.png');
		atFirstFrame.expect('/first.png');
		const texture = fakeTexture(3);
		atFirstFrame.decodedTexture(texture, '/first.png');
		atFirstFrame.end();
		texture.uploaded = true;
		groups.poll();
		await settle();
		expect(lastOf(reports, 'upload', 'first-view')).toMatchObject({ done: 1, total: 1 });
	});

	test('the first view takes no new load once the start’s textures are resident, and a later group takes loads at any time', async () => {
		const { groups, reports } = groupsOf();
		groups.beginSetup();
		groups.endSetup();
		groups.closeFirstView();
		await settle();
		const sent = reports.length;
		const first = groups.begin(undefined, 'assets.loadTexture');
		first.expect('/after.png');
		first.failedTexture('/after.png');
		first.end();
		await settle();
		expect(reports.length).toBe(sent);
		const detail = groups.begin('detail', 'assets.loadTexture');
		detail.expect('/detail.png');
		const texture = fakeTexture(9);
		detail.decodedTexture(texture, '/detail.png');
		await settle();
		expect(lastOf(reports, 'decode', 'detail')).toMatchObject({ done: 1, total: 1 });
		expect(lastOf(reports, 'upload', 'detail')).toMatchObject({ done: 0, total: 1 });
		texture.uploaded = true;
		groups.poll();
		await settle();
		expect(lastOf(reports, 'upload', 'detail')).toMatchObject({ done: 1, total: 1 });
	});

	test('puts a texture that a load makes into its group, and one that it shares into the earlier group', () => {
		const { groups, moves } = groupsOf();
		groups.beginSetup();
		const detail = groups.begin('detail', 'assets.loadGltf');
		detail.trackUpload(fakeTexture(4), '/a.png');
		detail.trackShared(fakeTexture(5), '/b.png');
		expect(moves).toEqual(['set 4 1', 'join 5 1']);
		groups.beginSetup();
		detail.trackUpload(fakeTexture(6), '/c.png');
		expect(moves).toEqual(['set 4 1', 'join 5 1']);
	});

	test('a wait for a group refuses options that it does not take', () => {
		expect(() => checkResidentOptions(undefined, 'engine.resident')).not.toThrow();
		expect(() => checkResidentOptions({}, 'engine.resident')).not.toThrow();
		expect(() => checkResidentOptions({ full: true }, 'engine.resident')).not.toThrow();
		expect(() => checkResidentOptions({ full: false }, 'engine.resident')).not.toThrow();
		expect(() => checkResidentOptions({ full: 'yes' }, 'engine.resident')).toThrow(
			'E1213: engine.resident() got full yes: give true for the full chains, or leave it out for the first maps.',
		);
		expect(() => checkResidentOptions({ everything: true }, 'engine.resident')).toThrow(
			'E1213: engine.resident() got the option "everything", which a wait for a residency group does not take.',
		);
		expect(() => checkResidentOptions(3, 'engine.resident')).toThrow('E1213');
		expect(() => checkResidentOptions(null, 'engine.resident')).toThrow('E1213');
	});

	describe('the progress of a group as the runner drives it', () => {
		test('keeps the upload total at the started textures while the decoded total grows between batches', async () => {
			const { groups, reports } = groupsOf();
			groups.beginSetup();
			const model = groups.begin('detail', 'assets.loadGltf', undefined, '/props.glb');
			for (let k = 0; k < 437; k++) model.expect(`<gltf> image ${k}`);
			const made: (GroupedTexture & { uploaded: boolean })[] = [];
			// Decodes land in batches: 121 first, and the rest later.
			for (const [from, to] of [
				[0, 121],
				[121, 437],
			] as const) {
				for (let k = from; k < to; k++) model.decodeFinished(`<gltf> image ${k}`);
				for (let k = from; k < to; k++) {
					const texture = fakeTexture(100 + k);
					model.trackUpload(texture, `<gltf> image ${k}`);
					made.push(texture);
				}
				await settle();
				for (const texture of made) texture.uploaded = true;
				groups.poll();
				await settle();
				if (to === 121)
					expect(lastOf(reports, 'upload', 'detail')).toMatchObject({ done: 121, total: 437 });
			}
			model.end();
			await settle();
			const uploads = reports.filter((report) => report.phase === 'upload');
			expect(uploads.length).toBeGreaterThan(1);
			expect(uploads.every((report) => report.total === 437)).toBe(true);
			const fractions = uploads.map((report) => report.figures?.fraction ?? -1);
			expect(fractions.every((fraction, k) => k === 0 || fraction >= fractions[k - 1]!)).toBe(true);
			// The share stays below 99% while a texture still uploads.
			const uploading = uploads.filter((report) => report.done < report.total);
			expect(uploading.length).toBeGreaterThan(0);
			expect(uploading.every((report) => (report.figures?.fraction ?? 1) < 0.99)).toBe(true);
			expect(lastOf(reports, 'upload', 'detail')).toMatchObject({ done: 437, total: 437 });
			expect(lastOf(reports, 'upload', 'detail')?.figures?.fraction).toBe(1);
		});

		test('reports a later group’s load that waits its turn behind the first view’s full chains', async () => {
			const { groups, reports } = groupsOf();
			let fullWaiting = 0b1;
			groups.textures = {
				setGroup: () => {},
				joinGroup: () => {},
				setPriority: () => {},
				waitingGroups: 0,
				get waitingFullGroups() {
					return fullWaiting;
				},
			};
			groups.beginSetup();
			groups.fullChainsHeld = true;
			const room = groups.begin(undefined, 'assets.loadTexture', undefined, '/room.ktx2');
			room.expect('/room.ktx2');
			const floor = { ...fakeTexture(1), bytes: 4, heldBackLevels: 1 };
			room.decodedTexture(floor, '/room.ktx2');
			room.end();
			floor.uploaded = true;
			groups.poll();
			groups.endSetup();
			groups.fullChainsHeld = false;
			const detail = groups.begin('detail', 'assets.loadGltf', undefined, '/detail/boat.glb');
			let turned = false;
			void detail.waitForTurn().then(() => {
				turned = true;
			});
			// Both groups keep reporting: the first view's full chain, and the load that waits for it.
			await new Promise((resolve) => setTimeout(resolve, 1200));
			expect(lastOf(reports, 'upload', 'first-view')?.figures?.current).toMatchObject({
				address: '/room.ktx2',
				reason: 'full-chain',
			});
			expect(lastOf(reports, 'decode', 'detail')?.figures?.current).toMatchObject({
				address: '/detail/boat.glb',
				reason: 'turn',
				stalled: false,
			});
			expect(turned).toBe(false);
			fullWaiting = 0;
			floor.heldBackLevels = 0;
			groups.poll();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(turned).toBe(true);
			expect(lastOf(reports, 'upload', 'first-view')?.figures?.fraction).toBe(1);
			detail.end();
			await settle();
			expect(lastOf(reports, 'decode', 'detail')?.figures?.fraction).toBe(1);
		});

		test('a load that ends counts its undecided textures as failed and its unmade ones as done', async () => {
			const { groups, reports } = groupsOf();
			groups.beginSetup();
			const model = groups.begin(undefined, 'assets.loadGltf', undefined, '/broken.glb');
			model.expect('/a.png');
			model.expect('/b.png');
			model.expect('/c.png');
			model.decodeFinished('/a.png');
			const made = fakeTexture(1);
			model.trackUpload(made, '/a.png');
			model.decodeFinished('/b.png');
			// The load fails before /b.png's texture is made, and /c.png never decodes.
			model.end();
			made.uploaded = true;
			groups.poll();
			await settle();
			expect(lastOf(reports, 'decode', 'first-view')).toMatchObject({ done: 3, total: 3 });
			expect(lastOf(reports, 'upload', 'first-view')).toMatchObject({ done: 3, total: 3 });
			expect(lastOf(reports, 'upload', 'first-view')?.figures?.fraction).toBe(1);
		});

		test('a texture that decoded and then failed to be made counts once, so its group settles', async () => {
			const { groups, reports } = groupsOf();
			groups.beginSetup();
			const model = groups.begin(undefined, 'assets.loadGltf', undefined, '/model.glb');
			model.expect('/a.png');
			model.expect('/b.png');
			const made = fakeTexture(1);
			model.decodedTexture(made, '/a.png');
			// The texture of /b.png decodes, its making throws, and the loader reports it failed.
			model.decodeFinished('/b.png');
			model.failedTexture('/b.png');
			model.end();
			made.uploaded = true;
			groups.poll();
			await settle();
			expect(lastOf(reports, 'decode', 'first-view')).toMatchObject({ done: 2, total: 2 });
			expect(lastOf(reports, 'upload', 'first-view')).toMatchObject({ done: 2, total: 2 });
			expect(lastOf(reports, 'upload', 'first-view')?.figures?.fraction).toBe(1);
		});
	});

	describe('a later group’s turn', () => {
		/** Groups whose uploads the test sets, and whether a load of the first view runs. */
		function turnGroups() {
			const groups = new ResidencyGroups();
			let uploading = 0;
			let fullUploading = 0;
			groups.textures = {
				setGroup: () => {},
				joinGroup: () => {},
				setPriority: () => {},
				get waitingGroups() {
					return uploading;
				},
				get waitingFullGroups() {
					return fullUploading;
				},
			};
			return {
				groups,
				set uploading(mask: number) {
					uploading = mask;
				},
				set fullUploading(mask: number) {
					fullUploading = mask;
				},
			};
		}

		/** True after the promise has settled, without waiting a real frame. */
		async function settled(promise: Promise<void>): Promise<boolean> {
			let done = false;
			void promise.then(() => {
				done = true;
			});
			await Promise.resolve();
			return done;
		}

		test('a load’s priority reaches each texture that it tracks, and a load without one sets none', () => {
			const groups = new ResidencyGroups();
			const priorities: [unknown, number][] = [];
			groups.textures = {
				setGroup: () => {},
				joinGroup: () => {},
				setPriority: (texture, priority) => priorities.push([texture, priority]),
				get waitingGroups() {
					return 0;
				},
				get waitingFullGroups() {
					return 0;
				},
			};
			const texture = {} as never;
			const load = groups.begin(undefined, 'assets.loadTexture', 12);
			load.trackUpload(texture);
			load.end();
			expect(priorities).toEqual([[texture, 12]]);
			const unset = groups.begin(undefined, 'assets.loadTexture');
			unset.trackUpload(texture);
			unset.end();
			expect(priorities).toEqual([[texture, 12]]);
			// A loader's priority is checked at its begin, before it reads a file.
			expect(() => groups.begin(undefined, 'assets.loadTexture', 200)).toThrow('E1208');
			expect(() => groups.begin('detail', 'assets.loadGltf', -129)).toThrow('E1208');
			expect(() => groups.begin(undefined, 'assets.loadTexture', 1.5)).toThrow('E1208');
		});

		test('the first view and the setup never wait', async () => {
			const { groups } = turnGroups();
			const first = groups.begin(undefined, 'assets.loadTexture');
			expect(await settled(first.waitForTurn())).toBe(true);
			first.end();
			groups.beginSetup();
			const later = groups.begin('detail', 'assets.loadTexture');
			expect(await settled(later.waitForTurn())).toBe(true);
			later.end();
		});

		test('a load waits while an earlier group loads, and goes when it ends', async () => {
			const { groups } = turnGroups();
			groups.endSetup();
			const earlier = groups.begin(undefined, 'assets.loadTexture');
			const later = groups.begin('detail', 'assets.loadTexture');
			expect(await settled(later.waitForTurn())).toBe(false);
			earlier.end();
			expect(await settled(later.waitForTurn())).toBe(true);
			later.end();
		});

		test('a load waits while an earlier group uploads, and goes when its uploads end', async () => {
			const context = turnGroups();
			const { groups } = context;
			groups.endSetup();
			const later = groups.begin('detail', 'assets.loadTexture');
			context.uploading = 0b1;
			expect(await settled(later.waitForTurn())).toBe(false);
			context.uploading = 0;
			groups.poll();
			expect(await settled(later.waitForTurn())).toBe(true);
			later.end();
		});

		test('a load waits for an earlier group’s full chains, and goes when they end', async () => {
			const context = turnGroups();
			const { groups } = context;
			groups.endSetup();
			const later = groups.begin('detail', 'assets.loadTexture');
			context.fullUploading = 0b1;
			expect(await settled(later.waitForTurn())).toBe(false);
			context.fullUploading = 0;
			groups.poll();
			expect(await settled(later.waitForTurn())).toBe(true);
			later.end();
		});

		test('a load of a group waits for no load of its own group', async () => {
			const { groups } = turnGroups();
			groups.endSetup();
			const one = groups.begin('detail', 'assets.loadTexture');
			const two = groups.begin('detail', 'assets.loadTexture');
			expect(await settled(two.waitForTurn())).toBe(true);
			one.end();
			two.end();
		});

		test('hold mode never waits', async () => {
			const { groups } = turnGroups();
			groups.endSetup();
			groups.holdsFrames = true;
			const earlier = groups.begin(undefined, 'assets.loadTexture');
			const later = groups.begin('detail', 'assets.loadTexture');
			expect(await settled(later.waitForTurn())).toBe(true);
			earlier.end();
			later.end();
		});

		test('a stalled earlier upload fails a later group’s turn', async () => {
			const { groups } = turnGroups();
			groups.endSetup();
			const earlier = groups.begin(undefined, 'assets.loadTexture');
			const later = groups.begin('detail', 'assets.loadTexture');
			const turn = later.waitForTurn();
			const stall = new Error('texture upload stalled');
			groups.failTurns(stall);
			await expect(turn).rejects.toBe(stall);
			earlier.end();
			later.end();
		});

		test('a scene swap resolves a waiting turn', async () => {
			const { groups } = turnGroups();
			groups.endSetup();
			const earlier = groups.begin(undefined, 'assets.loadTexture');
			const later = groups.begin('detail', 'assets.loadTexture');
			const turn = later.waitForTurn();
			groups.abandon();
			await expect(turn).resolves.toBeUndefined();
			earlier.end();
			later.end();
		});

		test('a GPU restart makes the gate wait for the earlier group again', async () => {
			const context = turnGroups();
			const { groups } = context;
			groups.endSetup();
			const later = groups.begin('detail', 'assets.loadTexture');
			expect(await settled(later.waitForTurn())).toBe(true);
			// The GPU restarted, so the earlier group's textures upload again.
			context.uploading = 0b1;
			expect(await settled(later.waitForTurn())).toBe(false);
			context.uploading = 0;
			groups.poll();
			expect(await settled(later.waitForTurn())).toBe(true);
			later.end();
		});

		test('a first view’s load goes while a later group’s load waits', async () => {
			const { groups } = turnGroups();
			groups.endSetup();
			const first = groups.begin(undefined, 'assets.loadTexture');
			const later = groups.begin('detail', 'assets.loadTexture');
			expect(await settled(later.waitForTurn())).toBe(false);
			// The first view's load is never gated, so a shared image can start at once.
			const shared = groups.begin(undefined, 'assets.loadTexture');
			expect(await settled(shared.waitForTurn())).toBe(true);
			first.end();
			shared.end();
			later.end();
		});
	});
});
