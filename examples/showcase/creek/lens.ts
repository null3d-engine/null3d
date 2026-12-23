// The depth of field of the route's close shots. A wide view keeps the whole garden sharp, as a real
// lens does over that distance. Where the camera comes close to the bank, the lens opens slowly on
// the point that the camera looks at, so the stones there stand out from the garden behind.
import { math, type SketchContext } from '@null3d/engine';

/** The distance to the point in focus where the lens starts to open, and where it is wide open. */
const OPENS = { from: 16, full: 10 } as const;
/** The apertures of the lens as it starts to open, where nothing blurs yet, and wide open. */
const APERTURE = { closed: 22, open: 6.4 } as const;
/** The focal length that sets the blur, in millimeters: a little longer than the view's own. */
const FOCAL_LENGTH = 60;
/** The largest blur, as a share of the picture's height. */
const MAX_BLUR = 0.004;
/**
 * The camera's height over the water, in meters, under which the lens is closed and over which it
 * may open wide. Low over the stream the near water fills the picture, so it stays sharp.
 */
const HEIGHT = { closed: 2, open: 3.5 } as const;

/**
 * The lens's aperture where the camera stands `distance` meters from the point in focus and `height`
 * meters over the water, or 0 where the picture needs no depth of field.
 */
export function closeAperture(distance: number, height: number): number {
	const near = 1 - math.smoothstep(distance, OPENS.full, OPENS.from);
	const share = near * math.smoothstep(height, HEIGHT.closed, HEIGHT.open);
	if (share <= 0) return 0;
	// Equal steps of the share are equal steps of the f-stops.
	return APERTURE.closed * (APERTURE.open / APERTURE.closed) ** share;
}

/**
 * Makes the lens of the close shots, focused on `focus`, which the scene keeps up to date. Call the
 * function each frame, once the camera stands: `on` is false while the lens must stay closed.
 */
export function createCloseLens(
	{ post }: Pick<SketchContext, 'post'>,
	focus: readonly [number, number, number],
	water: number,
): (eye: ArrayLike<number>, on: boolean) => void {
	const dof = {
		aperture: APERTURE.closed as number,
		focalLength: FOCAL_LENGTH,
		maxBlur: MAX_BLUR,
		focusPoint: focus,
	};
	const settings = { dof };
	let open = false;
	return (eye, on) => {
		const aperture = on
			? closeAperture(
					Math.hypot(
						(eye[0] as number) - focus[0],
						(eye[1] as number) - focus[1],
						(eye[2] as number) - focus[2],
					),
					(eye[1] as number) - water,
				)
			: 0;
		if (aperture > 0) {
			dof.aperture = aperture;
			post.set(settings);
			open = true;
		} else if (open) {
			post.set({ dof: false });
			open = false;
		}
	};
}
