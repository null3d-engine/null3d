// Checks that a scene's textures outlive only the scene that made them across swaps: a graded,
// mapped scene draws its grade the first and the second time it is swapped in, and the ungraded
// scene between them draws with no texture that the swap freed. It reads the middle pixel, which
// the marker covers, and the engine's failures and console warnings.
import { createEngine, type Engine } from '@null3d/engine';
import { progress, progressTrail, run } from './lib/result';

const GRADE = new URL('./sketches/scene-swap-grade-sketch.ts', import.meta.url);

interface Center {
	r: number;
	g: number;
	b: number;
}

/** Rejects a step that does not finish in the bound, so a stopped engine names its failure. */
function bounded<T>(what: Promise<T>, ms: number, note: string): Promise<T> {
	return Promise.race([
		what,
		new Promise<T>((_, reject) =>
			setTimeout(() => reject(new Error(`${note} did not settle within ${ms} ms`)), ms),
		),
	]);
}

/** The pixel at the middle of the next frame, where the marker covers the view. */
async function center(engine: Engine): Promise<Center> {
	const frame = await bounded(engine.captureFrame(), 15_000, 'a frame');
	const at = ((frame.height >> 1) * frame.width + (frame.width >> 1)) * 4;
	return {
		r: frame.pixels[at] as number,
		g: frame.pixels[at + 1] as number,
		b: frame.pixels[at + 2] as number,
	};
}

/** The difference between two readings of one place, as the largest channel's step. */
function gap(a: Center, b: Center): number {
	return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
}

/** True while the white balance tints the picture warm: a higher red than blue. */
const isWarm = (c: Center): boolean => c.r - c.b >= 16;

run('scene-swap-grade', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const failures: string[] = [];
	const engine = await createEngine({
		canvas,
		sketch: GRADE,
		sketchData: { grade: false, environment: false, grid: false },
		preset: 'low',
		maxPixelRatio: 1,
	});
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	const check = () => {
		if (failures.length > 0) throw new Error(failures.join(' | '));
	};
	/** Waits for the grade's bake to land and keep the same reading twice in a row. */
	const settledGrade = async (): Promise<Center> => {
		let previous: Center | undefined;
		let last: Center | undefined;
		for (let attempt = 0; attempt < 60; attempt++) {
			check();
			last = await center(engine);
			if (isWarm(last) && previous !== undefined && gap(previous, last) <= 2) return last;
			previous = last;
		}
		return last as Center;
	};
	/** Draws a few frames, so a stale binding reaches the thread that draws. */
	const drawSome = async (count: number): Promise<Center> => {
		let last = await center(engine);
		for (let k = 1; k < count; k++) {
			check();
			last = await center(engine);
		}
		return last;
	};

	await Promise.all([engine.firstFrame, engine.settled]);
	const plain = await center(engine);
	progress('the ungraded scene draws');

	// The first graded scene bakes the built-in table and draws with it.
	await bounded(engine.swapScene({ sketch: GRADE }), 30_000, 'the first graded swap');
	progress('the first graded swap resolved');
	const gradeOnce = await settledGrade();
	// The environment and the grid upload over the frames after the swap, and the frame group binds
	// them once they are ready.
	await drawSome(2);

	// The scene between the graded ones is ungraded, and it sets a color lookup table after two
	// updates: the final pass builds its group again, which names the previous scene's freed
	// textures if they stay. It also has no environment and no light probe grid, so the frame
	// group must not name the previous scene's grid, whose texture the swap freed.
	await bounded(
		engine.swapScene({
			sketch: GRADE,
			sketchData: { grade: false, lutAfter: 2, environment: false, grid: false },
		}),
		30_000,
		'the ungraded swap',
	);
	progress('the ungraded swap resolved');
	const afterGrade = await drawSome(8);

	// The second graded scene must bake another table and draw the same grade as the first.
	await bounded(engine.swapScene({ sketch: GRADE }), 30_000, 'the second graded swap');
	progress('the second graded swap resolved');
	const gradeTwice = await settledGrade();

	// A last ungraded scene draws with no table from the graded ones.
	await bounded(
		engine.swapScene({
			sketch: GRADE,
			sketchData: { grade: false, environment: false, grid: false },
		}),
		30_000,
		'the last ungraded swap',
	);
	progress('the last ungraded swap resolved');
	const final = await drawSome(4);

	const trail = progressTrail().filter(
		(entry) => entry.includes('console.') || entry.includes('error:'),
	);
	const result = {
		ok: true,
		failures,
		plain,
		gradeOnce,
		afterGrade,
		gradeTwice,
		final,
		trail,
	};
	progress('every swap drew');
	return result;
});
