// The scene that times the lighting check and report: a grid of boxes of one dielectric, under a
// grid of lamps whose ranges each cover a block of the boxes. No environment, directional, ambient
// or hemisphere light lights them, so the check asks the engine about the lamps in turn, for each
// box, until one reaches it: the slow case. The page's data sets the boxes and the lamps; a casting
// case also makes the lamps cast shadows and the boxes receive them, so the check's near-shadow walk
// measures too. The check runs with 'error', so it judges in every build and prints nothing. Once the
// play has run a few frames, the sketch times the check with no change, the check after a change, and
// the report, and posts the median of each.
import { defineSketch, type Mesh } from '@null3d/engine';

/** The case that the page asks for. */
export interface LightingCostData {
	/** The boxes, each a mesh object of its own. */
	meshes: number;
	/** The lamps: a power of 2. */
	lamps: number;
	/** True makes the lamps cast shadows and the boxes receive them, which adds the near-shadow walk. */
	casting?: boolean;
}

/** What the sketch posts: the medians of its rounds. */
export interface LightingCostFigures {
	/** A check with no change, in nanoseconds. */
	idleNs: number;
	/** A check after a change, in milliseconds. */
	checkMs: number;
	/** A report, in milliseconds. */
	reportMs: number;
}

/** The meters between two boxes. */
const SPACING = 2;
/** Rounds of each timing, whose median counts. */
const ROUNDS = 15;
/** Calls of the check with no change in each round. */
const IDLE_CALLS = 100_000;
/** The frame of the play that times, once the frames before it placed the scene. */
const TIMED_FRAME = 5;

const median = (values: number[]): number =>
	[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

export default defineSketch<LightingCostData>(
	({ scene, geometry, materials, page, data }) => {
		const { meshes: count, lamps } = data ?? { meshes: 1000, lamps: 16 };
		const casting = data?.casting === true;
		scene.setBackground('#000000');
		const side = Math.ceil(Math.sqrt(count));
		const width = side * SPACING;
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				position: [0, width, width],
				target: [0, 0, 0],
				far: width * 4,
			}),
		);
		const box = geometry.box({ width: 0.5, height: 0.5, depth: 0.5 });
		const paint = materials.standard({ color: '#b0b4b8' });
		const boxes: Mesh[] = [];
		for (let k = 0; k < count; k++) {
			const x = (k % side) * SPACING - width / 2;
			const z = Math.floor(k / side) * SPACING - width / 2;
			boxes.push(
				scene.createMesh({
					mesh: box,
					material: paint,
					position: [x, 0, z],
					receiveShadows: casting,
				}),
			);
		}
		// The lamps stand in columns and rows over the boxes, each lamp over a block of its own. Its
		// range reaches the corners of its block, and the boxes just past them. A casting lamp stands
		// higher, so its gap to every box exceeds the near-shadow distance and the walk costs its calls
		// alone: the timing measures the walk without raising W1447.
		const columns = 2 ** Math.ceil(Math.log2(lamps) / 2);
		const rows = lamps / columns;
		const [blockX, blockZ] = [width / columns, width / rows];
		const height = casting ? 3 : 1;
		// The lamps that cast stand higher, so their ranges grow to reach the boxes below.
		const range = casting
			? Math.hypot(blockX / 2 + SPACING, blockZ / 2 + SPACING, height)
			: Math.hypot(blockX, blockZ) / 2 + SPACING;
		for (let k = 0; k < lamps; k++) {
			const x = ((k % columns) + 0.5) * blockX - width / 2;
			const z = (Math.floor(k / columns) + 0.5) * blockZ - width / 2;
			scene.createPointLight({
				position: [x, height, z],
				range,
				intensity: 20,
				castShadows: casting,
			});
		}

		/** Times the check and the report, and posts their medians. */
		const time = async () => {
			// Runs the check of any change before the rounds, so the first round compares only.
			scene.checkLighting();
			const idle: number[] = [];
			for (let round = 0; round < ROUNDS; round++) {
				const start = performance.now();
				for (let k = 0; k < IDLE_CALLS; k++) scene.checkLighting();
				idle.push(((performance.now() - start) * 1e6) / IDLE_CALLS);
			}
			// Hiding or showing a box is a change, so the next check judges every box again.
			const changed: number[] = [];
			let shown = true;
			for (let round = 0; round < ROUNDS; round++) {
				shown = !shown;
				boxes[0]?.setVisible(shown);
				const start = performance.now();
				const fault = scene.checkLighting();
				changed.push(performance.now() - start);
				if (fault) throw fault;
			}
			boxes[0]?.setVisible(true);
			const report: number[] = [];
			for (let round = 0; round < ROUNDS; round++) {
				const start = performance.now();
				await scene.lightingReport();
				report.push(performance.now() - start);
			}
			const figures: LightingCostFigures = {
				idleNs: median(idle),
				checkMs: median(changed),
				reportMs: median(report),
			};
			page.post('timed', figures);
		};

		let frame = 0;
		return {
			onUpdate() {
				if (++frame === TIMED_FRAME)
					void time().catch((error) => page.post('failed', String(error)));
			},
		};
	},
	{ lightingCheck: 'error' },
);
