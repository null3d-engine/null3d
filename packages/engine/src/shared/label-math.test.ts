import { describe, expect, test } from 'bun:test';
import {
	applyHomography,
	cameraTransform,
	LABEL_MIN_MOVE,
	LABEL_READ_TRIES,
	labelHomography,
	matrixTransform,
	screenLabelPoint,
} from './label-math.ts';
import {
	CAMERA_CENTER_X,
	CAMERA_CENTER_Y,
	CAMERA_HALF_HEIGHT,
	CAMERA_ORTHO,
	CAMERA_SHIFT_X,
	CAMERA_SHIFT_Y,
} from './labels.ts';

const WIDTH = 800;
const HEIGHT = 600;

type Fixture = {
	readonly name: string;
	readonly camera: number[];
	readonly world: number[];
	/** Projected CSS point of an anchor-relative offset (3, 4), measured in Chromium. */
	readonly offset: readonly [number, number];
	/** Projected CSS point of the anchor itself, measured in Chromium. */
	readonly center: readonly [number, number];
	readonly ortho?: boolean;
	readonly shift?: readonly [number, number];
	readonly centerOffset?: readonly [number, number];
};

function camera({
	rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1],
	position = [0, 0, 0],
	halfHeight = 0.5,
	ortho = 0,
	center = [0, 0],
	shift = [0, 0],
}: {
	rotation?: number[];
	position?: number[];
	halfHeight?: number;
	ortho?: number;
	center?: number[];
	shift?: number[];
}): number[] {
	const record = new Array<number>(18).fill(0);
	record.splice(0, 9, ...rotation);
	record.splice(9, 3, ...position);
	record[CAMERA_HALF_HEIGHT] = halfHeight;
	record[CAMERA_ORTHO] = ortho;
	record[CAMERA_CENTER_X] = center[0] as number;
	record[CAMERA_CENTER_Y] = center[1] as number;
	record[CAMERA_SHIFT_X] = shift[0] as number;
	record[CAMERA_SHIFT_Y] = shift[1] as number;
	return record;
}

function world({
	linear = [1, 0, 0, 0, 1, 0, 0, 0, 1],
	position = [0, 0, -5],
}: {
	linear?: number[];
	position?: number[];
} = {}): number[] {
	return [
		linear[0] as number,
		linear[1] as number,
		linear[2] as number,
		position[0] as number,
		linear[3] as number,
		linear[4] as number,
		linear[5] as number,
		position[1] as number,
		linear[6] as number,
		linear[7] as number,
		linear[8] as number,
		position[2] as number,
	];
}

// The expected points come from applying the CSS transforms that LabelLoop writes to the same
// DOM structure in Chromium, with a 100x100 label element and a marker at offset (3, 4).
const FIXTURES: Fixture[] = [
	{
		name: 'identity perspective',
		camera: camera({}),
		world: world({ position: [0, 0, -5] }),
		offset: [760, 780],
		center: [400, 300],
	},
	{
		name: 'perspective farther away',
		camera: camera({}),
		world: world({ position: [0, 0, -8] }),
		offset: [625, 600],
		center: [400, 300],
	},
	{
		name: 'perspective offset',
		camera: camera({}),
		world: world({ position: [1.5, 2.5, -7] }),
		offset: [785.7143, 428.5714],
		center: [528.5714, 85.7143],
	},
	{
		name: 'turned camera',
		camera: camera({
			rotation: [0.8, 0.6, 0, -0.6, 0.8, 0, 0, 0, 1],
			position: [0.25, 0.5, 0.1],
		}),
		world: world({ position: [1, 2, -8] }),
		offset: [511.111, 614.8148],
		center: [511.111, 244.4443],
	},
	{
		name: 'orthographic',
		camera: camera({ halfHeight: 4, ortho: 1 }),
		world: world({ position: [1, -2, -8] }),
		offset: [700, 750],
		center: [475, 450],
		ortho: true,
	},
	{
		name: 'orthographic with center',
		camera: camera({ halfHeight: 4, ortho: 1, center: [1, -1] }),
		world: world({ position: [1, -2, -8] }),
		offset: [625, 675],
		center: [400, 375],
		ortho: true,
		centerOffset: [1, -1],
	},
	{
		name: 'lens shift',
		camera: camera({ shift: [0.1, -0.05] }),
		world: world({ position: [0, 0, -6] }),
		offset: [620, 670],
		center: [320, 270],
		shift: [0.1, -0.05],
	},
	{
		name: 'billboard turn',
		camera: camera({ rotation: [0.8, 0.6, 0, -0.6, 0.8, 0, 0, 0, 1] }),
		world: world({
			linear: [0.8, 0.6, 0, -0.6, 0.8, 0, 0, 0, 1],
			position: [2, 1, -6],
		}),
		offset: [320, 740],
		center: [620, 340],
	},
];

describe('label math', () => {
	test('the homography agrees with the CSS transforms in Chromium for every lens and turn', () => {
		for (const fixture of FIXTURES) {
			const h = new Float32Array(9);
			expect(
				labelHomography(fixture.world, 0, fixture.camera, WIDTH, HEIGHT, h),
				fixture.name,
			).toBe(true);
			const offset = new Float64Array(3);
			expect(applyHomography(h, 3, 4, offset), fixture.name).toBe(true);
			expect(offset[0], `${fixture.name} offset x`).toBeCloseTo(fixture.offset[0], 2);
			expect(offset[1], `${fixture.name} offset y`).toBeCloseTo(fixture.offset[1], 2);
			const center = new Float64Array(3);
			expect(applyHomography(h, 0, 0, center), fixture.name).toBe(true);
			expect(center[0], `${fixture.name} center x`).toBeCloseTo(fixture.center[0], 2);
			expect(center[1], `${fixture.name} center y`).toBeCloseTo(fixture.center[1], 2);
			if (fixture.ortho) expect(cameraTransform(fixture.camera, WIDTH, HEIGHT)).toContain('scale(');
			else expect(cameraTransform(fixture.camera, WIDTH, HEIGHT)).toContain('perspective(');
		}
	});

	test('the homography composes the camera, lens shift and center around the anchor', () => {
		const base = FIXTURES[0] as Fixture;
		const shifted = FIXTURES[6] as Fixture;
		expect(matrixTransform(base.world, 0)).toContain('translate(-50%,-50%) matrix3d(');
		const baseText = cameraTransform(base.camera, WIDTH, HEIGHT);
		const shiftedText = cameraTransform(shifted.camera, WIDTH, HEIGHT);
		expect(baseText).toEndWith(`translate(${WIDTH / 2}px,${HEIGHT / 2}px)`);
		expect(shiftedText).toStartWith(
			`translate(${-(0.1 * WIDTH)}px,${-0.05 * HEIGHT}px) ${baseText}`,
		);
		const h = new Float32Array(9);
		labelHomography(base.world, 0, base.camera, WIDTH, HEIGHT, h);
		const atCenter = screenLabelPoint(0, 0, WIDTH, HEIGHT);
		expect(atCenter).toEqual({ x: WIDTH / 2, y: HEIGHT / 2 });
		const out = new Float64Array(3);
		applyHomography(h, 0, 0, out);
		expect(out[0]).toBeCloseTo(WIDTH / 2, 2);
		expect(out[1]).toBeCloseTo(HEIGHT / 2, 2);
	});

	test('screen label placement converts normalized coordinates to CSS pixels', () => {
		expect(screenLabelPoint(-1, 1, 640, 360)).toEqual({ x: 0, y: 0 });
		expect(screenLabelPoint(1, -1, 640, 360)).toEqual({ x: 640, y: 360 });
		expect(screenLabelPoint(0, 0, 640, 360)).toEqual({ x: 320, y: 180 });
	});

	test('rejects non-finite or degenerate inputs and planes at the camera', () => {
		const base = FIXTURES[0] as Fixture;
		const h = new Float32Array(9);
		const badCamera = (index: number, value: number) => {
			const record = [...base.camera];
			record[index] = value;
			return record;
		};
		for (let i = 0; i < 18; i++) {
			expect(
				labelHomography(base.world, 0, badCamera(i, Number.NaN), WIDTH, HEIGHT, h),
				`camera ${i}`,
			).toBe(false);
		}
		const badWorld = [...base.world];
		badWorld[8] = Number.POSITIVE_INFINITY;
		expect(labelHomography(badWorld, 0, base.camera, WIDTH, HEIGHT, h)).toBe(false);
		expect(labelHomography(base.world, 0, base.camera, 0, HEIGHT, h)).toBe(false);
		expect(labelHomography(base.world, 0, base.camera, WIDTH, -1, h)).toBe(false);
		expect(labelHomography(base.world, 0, base.camera, Number.POSITIVE_INFINITY, HEIGHT, h)).toBe(
			false,
		);
		expect(labelHomography(base.world, 0, camera({ halfHeight: 0 }), WIDTH, HEIGHT, h)).toBe(false);
		// A plane at the camera's z=0 plane has no finite projection.
		expect(labelHomography(world({ position: [0, 0, 0] }), 0, camera({}), WIDTH, HEIGHT, h)).toBe(
			false,
		);
		// A zero linear part collapses the plane.
		expect(
			labelHomography(
				world({ linear: [0, 0, 0, 0, 0, 0, 0, 0, 0], position: [0, 0, -5] }),
				0,
				camera({}),
				WIDTH,
				HEIGHT,
				h,
			),
		).toBe(false);
	});

	test('applyHomography rejects points at or behind the camera plane', () => {
		// A label plane turned so that its +x offsets cross behind the camera.
		const side = world({
			linear: [0, 0, 1, 0, 1, 0, 1, 0, 0],
			position: [1, 0, -5],
		});
		const h = new Float32Array(9);
		expect(labelHomography(side, 0, camera({}), WIDTH, HEIGHT, h)).toBe(true);
		const front = new Float64Array(3);
		const back = new Float64Array(3);
		expect(applyHomography(h, -1, 0, front)).toBe(true);
		expect(applyHomography(h, 5, 0, back)).toBe(false);
		expect(applyHomography(h, 10, 0, back)).toBe(false);
	});

	test('keeps the shared thresholds and retry count', () => {
		expect(LABEL_MIN_MOVE).toBe(0.5);
		expect(LABEL_READ_TRIES).toBe(3);
	});
});
