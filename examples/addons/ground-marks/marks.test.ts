// What the add-on asks its pass to press, over a fake pass, and the pass's two shader files. The block
// that presses a mark is one piece of WGSL in two files, the compute pass and its WebGL2
// form, because a shader cannot import another file of an add-on. This test fails when one of them is
// edited alone, and when the script and the shader space a tire's ribs apart.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createGroundMarks, type GroundMarksOptions } from './index';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const block = (text: string) =>
	text.slice(text.indexOf('// <ground-marks>'), text.indexOf('// </ground-marks>'));

test('both forms of the pass press a mark with the same code', () => {
	const compute = block(read('./marks.wgsl'));
	expect(compute).toContain('fn mark_press(');
	expect(block(read('./marks.fallback.wgsl'))).toBe(compute);
});

test('the script counts the ribs at the distance that the shader draws them', () => {
	const drawn = read('./marks.wgsl').match(/MARK_RIBS: f32 = ([\d.]+)/)?.[1];
	expect(read('./index.ts')).toContain(`const RIBS = ${drawn};`);
});

/** One run of the pass, as the script asked for it: the healing and the four marks. */
interface Run {
	heal: number;
	marks: { line: number[]; radius: number }[];
}

/**
 * The add-on over a fake pass that keeps what each drawn frame asked for. With `loading`, the page's
 * first frame comes at `show`, and not at once.
 */
async function fake(options: GroundMarksOptions = {}, loading = false) {
	const runs: Run[] = [];
	const time = { drawn: true };
	const page = { loads: loading };
	const first = {
		layer: 0,
		uploaded: true,
		destroyed: false,
		destroy() {
			this.destroyed = true;
		},
	};
	let [steps, values] = [0, [] as number[]];
	const render = {
		addPass: () => ({}),
		setPassSteps: (_: unknown, count: number) => {
			steps = count;
		},
		setPassUniforms: (_: unknown, next: readonly number[]) => {
			values = [...next];
		},
		resetPass: () => {},
		removePass: () => {},
	};
	const map = { layer: 0, destroy: () => {} };
	const textures = { fromData: () => first, fromPass: () => map };
	let show = () => {};
	const firstFrame = new Promise<void>((resolve) => {
		show = resolve;
	});
	const engine = { firstFrame };
	const ground = { setUniform: () => {} };
	const marks = createGroundMarks({ render, textures, time, engine } as never, options);
	if (!loading) {
		show();
		await firstFrame;
	}
	return {
		marks,
		runs,
		time,
		first,
		show: async () => {
			page.loads = false;
			show();
			await firstFrame;
		},
		frame(dt = 1 / 60) {
			marks.update(dt, ground as never);
			if (!time.drawn || page.loads || steps === 0) return;
			runs.push({
				heal: values[3] as number,
				marks: [0, 1, 2, 3].map((k) => ({
					line: values.slice(4 + k * 4, 8 + k * 4),
					radius: values[20 + k] as number,
				})),
			});
		},
	};
}

/** Whether a run presses a point: it lies within a mark's radius of the mark's line. */
const covers = ({ marks }: Run, x: number, z: number) =>
	marks.some(({ line: [ax = 0, az = 0, bx = 0, bz = 0], radius }) => {
		const [dx, dz] = [bx - ax, bz - az];
		const t = Math.min(
			Math.max(((x - ax) * dx + (z - az) * dz) / Math.max(dx * dx + dz * dz, 1e-9), 0),
			1,
		);
		return Math.hypot(x - ax - dx * t, z - az - dz * t) < radius;
	});

test('a slow healing smooths a mark that half floats hold, at any frame rate', async () => {
	for (const rate of [30, 60, 144]) {
		const { marks, runs, frame } = await fake({ heal: 0.0006 });
		marks.foot(0, 0, 0, { depth: 0.055 });
		for (let k = 0; k < 100 * rate; k++) frame(1 / rate);
		// The map as the GPU keeps it: each run rounds to the nearest half float.
		let depth = Math.f16round(0.055);
		for (const { heal } of runs) depth = Math.f16round(Math.max(depth - heal, 0));
		expect(depth).toBeLessThan(0.002);
		// The pass sleeps in most of the frames between.
		expect(runs.length).toBeLessThan(400);
	}
});

test('feet press while four wheels roll, and the wheels leave no gap', async () => {
	const { marks, runs, frame } = await fake();
	const steps = [0, 12, 24, 36];
	for (let k = 0; k < 60; k++) {
		for (let wheel = 0; wheel < 4; wheel++) marks.roll(wheel, k * 0.05, wheel, { radius: 0.1 });
		if (steps.includes(k)) marks.foot(k, 10, 0);
		frame();
	}
	for (const x of steps)
		expect(runs.filter((run) => covers(run, x, 10)).length).toBeGreaterThanOrEqual(4);
	for (let wheel = 0; wheel < 4; wheel++)
		for (let x = 0; x <= 2.9; x += 0.05)
			expect({ wheel, x, pressed: runs.some((run) => covers(run, x, wheel)) }).toEqual({
				wheel,
				x,
				pressed: true,
			});
});

test('a full line of feet takes no wheel out of a curve', async () => {
	const { marks, runs, frame } = await fake();
	// Four wheels at 6 m/s round a ring of 6 m, with a foot waiting at each moment.
	const at = (k: number, wheel: number): [number, number] => {
		const angle = k / 60 + (wheel * Math.PI) / 2;
		return [Math.cos(angle) * 6, Math.sin(angle) * 6];
	};
	for (let k = 0; k < 120; k++) {
		for (let wheel = 0; wheel < 4; wheel++) marks.roll(wheel, ...at(k, wheel), { radius: 0.03 });
		if (k < 12) marks.foot(20 + k, 10, 0);
		frame();
	}
	for (let k = 0; k < 12; k++) expect(runs.some((run) => covers(run, 20 + k, 10))).toBe(true);
	const missed = [0, 1, 2, 3].map(
		(wheel) =>
			Array.from({ length: 116 }, (_, k) => at(k, wheel)).filter(
				([x, z]) => !runs.some((run) => covers(run, x, z)),
			).length,
	);
	expect(missed).toEqual([0, 0, 0, 0]);
});

test('a fast wheel presses each stretch in more than one frame, so a dropped frame leaves no hole', async () => {
	const { marks, runs, frame } = await fake();
	for (let k = 0; k < 30; k++) {
		marks.roll(0, k * 0.5, 0, { radius: 0.1 });
		frame();
	}
	for (let x = 1; x < 13; x += 0.1)
		expect(runs.filter((run) => covers(run, x, 0)).length).toBeGreaterThanOrEqual(3);
});

test('a held picture, which draws one frame, shows the newest prints', async () => {
	const { marks, runs, time, frame } = await fake();
	time.drawn = false;
	for (let k = 0; k < 20; k++) {
		marks.foot(k, 0, 0);
		frame();
	}
	time.drawn = true;
	frame();
	expect([15, 16, 17, 18, 19].map((x) => covers(runs[0] as Run, x, 0))).toEqual([
		false,
		true,
		true,
		true,
		true,
	]);
});

test('a wheel that does not exist is refused', async () => {
	const { marks } = await fake();
	expect(() => marks.roll(4, 0, 0)).toThrow(RangeError);
});

test('marks wait while the page only loads, and the start waits for its map', async () => {
	const { marks, runs, first, show, frame } = await fake({ start: () => 0.04 }, true);
	first.uploaded = false;
	for (let k = 0; k < 6; k++) marks.foot(k, 0, 0);
	for (let k = 0; k < 90; k++) frame();
	expect(runs).toEqual([]);
	await show();
	for (let k = 0; k < 40; k++) frame();
	expect(first.destroyed).toBe(false);
	for (let x = 0; x < 6; x++) expect(runs.some((run) => covers(run, x, 0))).toBe(true);
	const before = runs.length;
	first.uploaded = true;
	for (let k = 0; k < 60; k++) frame();
	expect(runs.length - before).toBeGreaterThanOrEqual(26);
	expect(first.destroyed).toBe(true);
});
