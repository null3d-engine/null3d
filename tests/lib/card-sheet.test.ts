// The sun's shadow maps draw each far card as one flat quad, where a camera's view draws a sheet of
// many corners. Both cast one shadow only while the card's vertex code leaves the sheet flat in the
// sun's view. This runs that code on the CPU.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runWgsl } from '../../examples/lib/run-wgsl';

const CARDS = readFileSync(
	new URL('../../packages/impostors/src/cards.wgsl', import.meta.url),
	'utf8',
);
/** Cards and suns that the test draws, and the corners of a sheet along each side. */
const CARD_COUNT = 40;
const CORNERS = 5;

type Vec = number[];
const add = (a: Vec, b: Vec, scale = 1) => a.map((v, k) => v + (b[k] as number) * scale);
const unit = (v: Vec) => v.map((x) => x / Math.hypot(...v));

const cross = ([a = 0, b = 0, c = 0]: Vec, [x = 0, y = 0, z = 0]: Vec): Vec => [
	b * z - c * y,
	c * x - a * z,
	a * y - b * x,
];
const level = (at: Vec) => unit(cross([0, 1, 0], [at[0] as number, 0, at[2] as number]));

/** The most that a corner of a card's sheet lies off its place on the flat quad, in card heights. */
function bend(direction: Vec, size: Vec, turn: number, fromCamera: boolean): number {
	const eye = unit(direction);
	const world = [
		[Math.cos(turn) * (size[0] as number), 0, -Math.sin(turn) * (size[0] as number), 0],
		[0, size[1] as number, 0, 0],
		[Math.sin(turn), 0, Math.cos(turn), 0],
		[12, 3, -7, 1],
	];
	const view = [
		[1, 0, 0, 0],
		[0, 1, 0, 0],
		[0, 0, 1, 0],
		[0, 0, 0, 1],
	];
	const run = runWgsl(
		CARDS,
		{
			object: { worldMatrix: world, values: [turn, 0, 0, 0] },
			engine_frame: {
				view_proj: view,
				camera_view_proj: view,
				// A sun's view keeps its direction here with a w of 0, and a camera's its place.
				camera_position: fromCamera ? [...add([12, 3, -7], eye, 30), 1] : [...eye, 0],
			},
			material: {
				cells: [8, 8, 0, 0.8],
				picture: [1.1, 0.9, 0.5, 0],
				offset: [0.02, 0.5, -0.03, 0],
				leafMask: [0, 0, 0, 0],
			},
		},
		{
			length: ((v: Vec) => Math.hypot(...v)) as never,
			// The runner sets no field of a structure. The frame hangs on the direction alone.
			cardFrame: ((at: Vec) => {
				const right = Math.hypot(at[0] as number, at[2] as number) > 1e-4 ? level(at) : [1, 0, 0];
				return { right, up: cross(at, right) };
			}) as never,
			// A bumpy depth, so a corner that moves by it leaves the plane.
			reliefAt: (([u, v]: Vec) => 0.3 * Math.sin(40 * (u as number) + 23 * (v as number))) as never,
		},
	);
	const place = (x: number, y: number): Vec => {
		const position = [x - 0.5, y, 0];
		const offset = run('vertexOffset', { position, normal: [0, 0, 1], uv: [x, 1 - y] }) as Vec;
		return add(position, offset).reduce(
			(sum, v, k) => add(sum, (world[k] as Vec).slice(0, 3), v),
			[12, 3, -7],
		);
	};
	const [a, b, c] = [place(0, 0), place(1, 0), place(0, 1)];
	let most = 0;
	for (let j = 0; j < CORNERS; j++)
		for (let i = 0; i < CORNERS; i++) {
			const [x, y] = [i / (CORNERS - 1), j / (CORNERS - 1)];
			const flat = add(add(a, add(b, a, -1), x), add(c, a, -1), y);
			most = Math.max(most, Math.hypot(...add(place(x, y), flat, -1)));
		}
	return most / (size[1] as number);
}

test('a card is flat in the view of a sun at any height, and takes its depth in a camera', () => {
	let seed = 7;
	const next = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	for (let k = 0; k < CARD_COUNT; k++) {
		const heading = next() * 2 * Math.PI;
		// The first sun stands straight overhead and the second lies on the horizon.
		const climb = k === 0 ? Math.PI / 2 : k === 1 ? 0 : next() * (Math.PI / 2);
		const sun = [
			Math.cos(climb) * Math.cos(heading),
			Math.sin(climb),
			Math.cos(climb) * Math.sin(heading),
		];
		const size = [2 + next() * 8, 2 + next() * 12];
		const turn = next() * 2 * Math.PI;
		expect(bend(sun, size, turn, false), `sun ${sun}`).toBeLessThan(1e-9);
		expect(bend(sun, size, turn, true), `camera ${sun}`).toBeGreaterThan(0.01);
	}
});
