// The life of cloth in a live view, on every GPU path, with shared memory and without it. A flag on a
// pole that moves stays on its pole in every frame. Its free end glides with no shake, also after
// slow frames and late answers. A ball that moves pushes a sheet. Pieces and whole cloth systems that
// were removed give back what they took, so a page can make them without end. The meshes that wait
// for the solver draw no triangle.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result.ts';
import { endRoutes, routeUntilEnded } from '../lib/routes.ts';

interface Ride {
	solved: number;
	apart: number;
	born: number;
	lantern: number[];
	end: number[];
	at: number[];
}

interface LifeResult {
	error?: string;
	tier: string;
	shared: boolean;
	/** A ride with nothing slow on purpose, and one with slow frames and busy workers. */
	steady: Ride;
	ride: Ride;
	/** The hem's depth before a ball pushes it, while the ball stands there, and after it went. */
	touch: [number, number, number];
	before: number;
	churn: { made: number; bytes: number; refusals: string[] };
	after: number;
	triangles: number;
}

/** What a far piece's row holds where the piece does not lean. */
const NO_LEAN = 2048 * 4096 + 2048;
/** The triangles of 64 far flags and their shadows, with room for one near flag. */
const MOST_TRIANGLES = 90_000;
/**
 * The fastest that the free end may move, seen from its pole, in meters a second. A flag that flies
 * by itself stays well below it, and one that a late answer throws about goes well above it. The
 * software GPU samples the motion at a few frames a second and allows a little more, as its slow
 * frames can stretch one solver answer.
 */
const FASTEST = SOFTWARE_GPU ? 8 : 6;

/** The least movement of a frame that counts as one, in meters, above what rounding makes. */
const LEAST_MOVE = 1e-5;
/**
 * The most frames of the steady ride in which the lantern may stand still, as a share. On the
 * software GPU a loaded run left 10 of 50 frames still, while a lantern that only moves on solver
 * answers left 21 of 50; a real GPU stays under a fifth.
 */
const LANT_STILL = SOFTWARE_GPU ? 0.3 : 0.2;
/**
 * The least frames of the hard ride that wait for the late workers. The software GPU's slow frames
 * leave fewer of them, and the next frames still test that the late answers throw nothing about.
 */
const WAITED = SOFTWARE_GPU ? 1 : 10;
/**
 * The preset that the page runs: the desktop preset that the spec was written for. The touch sheet
 * hangs 8 m from its camera, and the solver's reach on Low stops at about 7.1 m for a sheet of its
 * radius, so Low never solves it. Naming the preset skips the calibration, whose choice on a slow
 * software GPU can be Low.
 */
const PRESET = 'high';
/** The longest that the one live page may take. */
const PAGE_MS = 220_000;
/** The lighter page that the software GPU draws. */
const SOFTWARE = SOFTWARE_GPU
	? '&rideFrames=50&settleFrames=30&crowdFrames=5&touchSpeed=0.4&size=160x90'
	: '';

/** The frames in which a place did not move. */
const still = (list: number[]) =>
	list.filter((x, k) => k > 0 && Math.abs(x - (list[k - 1] as number)) < LEAST_MOVE).length;

/** The fastest that the free end moved in a ride, seen from its pole, in meters a second. */
function fastest({ end, at }: Ride): number {
	const speeds = end.slice(1).map((x, k) => {
		const took = (at[k + 1] as number) - (at[k] as number);
		return Math.abs(x - (end[k] as number)) / Math.max(took, 1 / 60);
	});
	return Math.max(...speeds);
}

for (const [path, isolated] of [
	['gpu=webgpu', true],
	['gpu=compat&threads=off', true],
	['gpu=webgl2', true],
	['gpu=webgpu', false],
	['gpu=webgl2', false],
] as const)
	testInOwnBrowser(
		`cloth follows its pole and gives back what it took, on ${path}, ${isolated ? 'with' : 'without'} shared memory`,
		async ({ page }) => {
			test.setTimeout(PAGE_MS);
			// A page without the isolation headers has no shared memory.
			if (!isolated)
				await routeUntilEnded(page, '**/*', async (route) => {
					const response = await route.fetch();
					const headers = { ...response.headers() };
					delete headers['cross-origin-opener-policy'];
					delete headers['cross-origin-embedder-policy'];
					await route.fulfill({ response, headers });
				});
			await page.goto(`cloth-life.html?${path}&preset=${PRESET}${SOFTWARE}`);
			const result = await pageResult<LifeResult>(page, PAGE_MS);
			// The page may still ask for a file when the test ends.
			endRoutes(page);
			expect(result.error).toBeUndefined();
			expect(result.shared).toBe(isolated);
			const { steady, ride, churn } = result;
			expect(ride.solved).toBeGreaterThan(SOFTWARE_GPU ? 40 : 200);
			expect(ride.apart).toBeLessThan(1e-3);
			// The hard ride has a frame of 100 ms and one of 500 ms, which the engine counts in part. Then
			// other tasks hold the job workers, so the solver's answer is late. The steady ride has
			// neither.
			const gaps = ride.at.map((at, k) => at - (ride.at[k - 1] ?? at));
			expect(gaps.filter((gap) => gap > 0.08).length).toBeGreaterThanOrEqual(2);
			// A slow software frame spans more of the workers' busy time, so fewer frames wait there.
			expect(still(ride.end), 'frames that waited for the workers').toBeGreaterThan(WAITED);
			expect(fastest(steady), 'the steady ride').toBeLessThan(FASTEST);
			expect(fastest(ride), 'the hard ride').toBeLessThan(FASTEST);
			// A lantern moves in about every frame, as its rope does, and not once for each solver step.
			const lanternStill = still(steady.lantern);
			expect(
				lanternStill,
				`${lanternStill} of ${steady.lantern.length} lantern frames stood still`,
			).toBeLessThan(LANT_STILL * steady.lantern.length);
			for (const { lantern } of [steady, ride])
				expect(Math.max(...lantern.map(Math.abs))).toBeLessThan(0.7);
			expect(ride.born).toBe(NO_LEAN);

			const [before, pushed, after] = result.touch;
			expect(
				pushed - before,
				`the sheet's push, from ${JSON.stringify(result.touch)}`,
			).toBeGreaterThan(0.15);
			expect(
				Math.abs(after - before),
				`the sheet's return, from ${JSON.stringify(result.touch)}`,
			).toBeLessThan(0.05);

			expect(churn.refusals[0]).toContain('this sketch has a cloth already');
			expect(churn.refusals[1]).toContain('after cloth.destroy()');
			expect(churn.made).toBeGreaterThan(1_024);
			expect(churn.bytes).toBeLessThanOrEqual(0);
			expect(result.after).toBeLessThanOrEqual(result.before);
			expect(result.triangles).toBeLessThan(MOST_TRIANGLES);
		},
	);
