// Engine errors keep their code and their full message wherever they are raised: a start that fails
// in the thread that runs the sketch, and calls of the scene API inside a running sketch. Each
// thread mode runs the sketch in another thread, and the engine starts again after the errors. The
// test runs on the production build too, where the sketch worker holds two copies of the engine's
// error code: `instanceof EngineError` and the fix in each message must hold for both.
import { expect, test } from '@playwright/test';
import { ERROR_FIXES, type ErrorCode } from '../../packages/engine/src/errors/fixes.ts';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { pageResult } from '../lib/page-result.ts';

const DOCS = 'https://github.com/null3d-engine/null3d/blob/generated/docs/errors/';

/** The file of fixes, on the dev server and in a production build. */
const FIXES_FILE = /\/errors\/fixes\.ts$|\/fixes-[\w-]{8}\.js$/;

interface Raised {
	code: string;
	message: string;
	name: string;
	/** True when the code that caught the error saw it as an EngineError. */
	engineError: boolean;
}

interface ErrorsResult {
	error?: string;
	mode: { build: string; latency: string };
	notASketch: string;
	missingSketch: string;
	failedStarts: Raised[];
	/** The errors that the sketch caught at once, before the fixes' text arrived. */
	inSketch: Raised[];
	/** The same errors once the fixes' text has arrived. */
	patched: Raised[];
	/** The errors of queries with input that is not finite in 32 bits, then two hits. */
	queries: { errors: Raised[]; tiny: number; huge: boolean };
	/** A start beside a running engine: an error, or a note that it started. */
	beside: Raised;
	framesAfterRestart: number;
}

/** An engine error as the engine raises it: the code, the detail, the code's fix and its page. */
const engineError = (code: ErrorCode, detail: string): Raised => ({
	code,
	message: `${code}: ${detail} ${ERROR_FIXES[code]} See ${DOCS}${code}.md`,
	name: 'EngineError',
	engineError: true,
});

/** The detail of the error that the background's bad color raises, with the range of the call. */
const BAD_COLOR_DETAIL =
	'setBackground() got the color "blue-ish". Its linear components run from 0 to 65504.';
const BAD_COLOR = engineError('E1204', BAD_COLOR_DETAIL);

for (const mode of ENGINE_MODES) {
	test(`errors keep their code and full message, and the engine starts again, ${mode.name}`, async ({
		page,
	}) => {
		// The pipelined start pays the built page's first load, which CI's software GPU took 52.1
		// seconds for on one run and more than 60 on the next, where the other four modes took 10
		// to 18. Both waits allow a run twice as slow as that, and the test's limit clears them.
		test.setTimeout(150_000);
		const requests: string[] = [];
		page.context().on('request', (request) => requests.push(new URL(request.url()).pathname));
		await page.goto(`errors.html?gpu=webgpu&${mode.query}`);
		const result = await pageResult<ErrorsResult>(page, 120_000);
		expect(result.error).toBeUndefined();
		// The fixes' text is a file of its own, which the first error loads.
		expect(requests.filter((path) => FIXES_FILE.test(path)).length).toBeGreaterThan(0);
		expect(result.mode).toMatchObject({ build: mode.build, latency: mode.latency });
		expect(result.failedStarts).toHaveLength(4);
		expect(result.failedStarts.slice(0, 3)).toEqual([
			engineError('E1401', `${result.notASketch} must export default defineSketch(...).`),
			BAD_COLOR,
			engineError(
				'E1409',
				'the memory.maximumMiB option 8192 is not a whole number of MiB from 256 to 4096.',
			),
		]);
		// The browser words the reason, so the test checks what the engine adds around it.
		const notLoaded = result.failedStarts[3] as Raised;
		expect(notLoaded).toMatchObject({ code: 'E1410', name: 'EngineError', engineError: true });
		const prefix = `E1410: the sketch module ${result.missingSketch} did not load: `;
		const suffix = `. ${ERROR_FIXES.E1410} See ${DOCS}E1410.md`;
		const { message } = notLoaded;
		expect(message.startsWith(prefix) && message.endsWith(suffix), message).toBe(true);
		// The thread that runs the sketch loads the fixes' text at its first error. The errors that
		// the sketch catches at once hold their code and detail, and the text then completes each
		// message. The page's own threads had already loaded the text, so their messages are whole.
		const bodies = [
			['E1204', BAD_COLOR_DETAIL],
			['E1108', 'setActiveCount() got 11, above the limit of 10.'],
			[
				'E1206',
				'geometry.fromArrays() got the index 3 at indices[2], past the last of 3 vertices.',
			],
			['E1206', 'geometry.fromArrays() got NaN at uvs[4].'],
			['E1108', 'the sketch asked for row 11 of 10.'],
			['E1502', ''],
			[
				'E1223',
				`setSkyLayer() got the feature 'broken-layer' with the frame "opaque"; a sky layer records at 'background'.`,
			],
		];
		expect(result.inSketch).toHaveLength(bodies.length);
		for (const [index, [code, detail]] of bodies.entries()) {
			const error = result.inSketch[index] as Raised;
			expect(error).toMatchObject({ code, name: 'EngineError', engineError: true });
			expect(error.message.startsWith(`${code}: ${detail}`), error.message).toBe(true);
			expect(error.message.endsWith(`See ${DOCS}${code}.md`), error.message).toBe(true);
		}
		// Once the text has arrived, each error reports the message the engine always gave.
		expect(result.patched.slice(0, 5)).toEqual([
			BAD_COLOR,
			engineError('E1108', 'setActiveCount() got 11, above the limit of 10.'),
			engineError(
				'E1206',
				'geometry.fromArrays() got the index 3 at indices[2], past the last of 3 vertices.',
			),
			engineError('E1206', 'geometry.fromArrays() got NaN at uvs[4].'),
			engineError('E1108', 'the sketch asked for row 11 of 10.'),
		]);
		// The core's render graph words the error, and it names the pass and the texture.
		const graph = result.patched[5] as Raised;
		expect(graph).toMatchObject({ code: 'E1502', name: 'EngineError', engineError: true });
		expect(graph.message).toContain('"broken"');
		expect(graph.message).toContain('"nothing"');
		expect(graph.message).toContain(`${ERROR_FIXES.E1502} See ${DOCS}E1502.md`);
		// The engine refuses a sky layer whose description names the wrong frame, before it reads
		// the WGSL.
		expect(result.patched[6]).toEqual(
			engineError(
				'E1223',
				`setSkyLayer() got the feature 'broken-layer' with the frame "opaque"; a sky layer records at 'background'.`,
			),
		);
		// Every build refuses query input that is not finite in 32 bits, which the core's trees
		// could not stand on, and the engine answers the queries after them.
		const F32 = 'pass a number from -3.4e38 to 3.4e38, the range of 32-bit floats.';
		expect(result.queries).toEqual({
			errors: [
				engineError(
					'E1108',
					'raycast() got a direction of length 0: pass a direction of any length above 0.',
				),
				engineError('E1203', 'raycastAny() got NaN for y of the origin.'),
				engineError('E1108', `raycastAll() got 1e+39 for z of the origin: ${F32}`),
				engineError('E1203', 'overlapBox() got -Infinity for z of the lowest corner.'),
				engineError('E1108', `overlapBox() got -1e+39 for x of the lowest corner: ${F32}`),
				engineError(
					'E1108',
					'overlapSphere() got 1e+39 for radius: pass a number from 0 to 3.4e38.',
				),
				engineError(
					'E1108',
					'raycastBatch() got 7 numbers for its rays: pass six numbers per ray, its origin and then its direction.',
				),
			],
			tiny: 9.5,
			huge: true,
		});
		// The page's thread runs one engine's sketch at a time; workers run any number.
		expect(result.beside).toEqual(
			mode.sketchThread === 'main'
				? engineError(
						'E1415',
						'createEngine() found another engine that runs its sketch on this page, which has not stopped.',
					)
				: { code: 'none', message: 'the engine started', name: '', engineError: false },
		);
		expect(result.framesAfterRestart).toBeGreaterThan(0);
	});
}
