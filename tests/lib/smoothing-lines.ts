// The thin lines of the smoothing place test, which its sketch and its page both read, so this
// module imports nothing. One world unit at the lines' distance is one pixel of the canvas.

/** The canvas, in pixels. */
export const [WIDTH, HEIGHT] = [640, 360];
/** The distance from the camera to the lines. */
export const FAR = 1000;
/** The camera's field of view in degrees, which makes one unit one pixel at that distance. */
export const FOV = (2 * Math.atan(HEIGHT / 2 / FAR) * 180) / Math.PI;
/** A line's thickness and length. */
export const [THICK, LONG] = [1.5, 30];

/**
 * How the lines move: not at all, with a camera that turns fast, or by themselves before a still
 * camera.
 */
export type Move = 'still' | 'turn' | 'object';

/** The camera's turn in a frame, in radians: ten pixels in the middle of the view. */
const TURN = 0.01;
/** The pixels that the lines move across in a frame by themselves, and the span that they wrap in. */
const [ACROSS, SPAN] = [7.3, 800];
/** The lines that stand upright, and those that lie. The turning camera sees upright ones alone. */
const COUNT = 20;
const AROUND = 160;

export interface Line {
	/** Its middle in the world, and whether it stands upright. */
	at: [number, number, number];
	upright: boolean;
}

/** The camera's heading in frame `frame`, in radians to the left. */
export const heading = (move: Move, frame: number) => (move === 'turn' ? TURN * frame : 0);

/** Where the lines are in frame `frame`. */
export function lines(move: Move, frame: number): Line[] {
	if (move === 'turn')
		return Array.from({ length: AROUND }, (_, k) => {
			const angle = (2 * Math.PI * k) / AROUND;
			return { at: [-FAR * Math.sin(angle), 0, -FAR * Math.cos(angle)], upright: true };
		});
	const [across, down] = move === 'object' ? [ACROSS * frame, 30 * Math.sin(frame * 0.15)] : [0, 0];
	return Array.from({ length: 2 * COUNT }, (_, k) => {
		const upright = k < COUNT;
		const column = k % COUNT;
		// The parts of a pixel differ from line to line.
		const x = column * (SPAN / COUNT) + 0.37 * column + across;
		const y = upright ? 70 : -70 + ((0.23 * column) % 1) + down;
		return { at: [(((x % SPAN) + SPAN) % SPAN) - SPAN / 2, y, -FAR], upright };
	});
}

/** A line's middle on the canvas in frame `frame`, in pixels from the top left; none out of view. */
export function placeOf({ at: [x, y, z] }: Line, move: Move, frame: number) {
	const turn = heading(move, frame);
	const [across, ahead] = [
		x * Math.cos(turn) - z * Math.sin(turn),
		-x * Math.sin(turn) - z * Math.cos(turn),
	];
	if (ahead <= 0) return undefined;
	const place = [WIDTH / 2 + (FAR * across) / ahead, HEIGHT / 2 - (FAR * y) / ahead] as const;
	const inside = place[0] > 40 && place[0] < WIDTH - 40 && place[1] > 40 && place[1] < HEIGHT - 40;
	return inside ? place : undefined;
}
