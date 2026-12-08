// The places of the coarse-shadows sketch's scene, which the coarse-shadows spec measures the image
// with. Lengths are in meters, at the scale of small things on a table lit by a tea light.

/** The camera, which the spec projects the scene with. */
export const CAMERA = { fov: 40, position: [0, 0.06, 0.3], target: [0, 0.04, 0] } as const;
/** Each ring's distance from its center to its tube's center, and its tube's radius. */
export const RING = { radius: 0.05, tube: 0.014 } as const;
/** The faces around each ring's tube, and around the ring. */
export const RING_FACES = [12, 24] as const;
/** The centers of the ring that a light behind it shines through, and of the ring lit from the front. */
export const THROUGH = [-0.065, 0.05, 0] as const;
export const FRONT = [0.065, 0.05, 0] as const;
/** Each ring's light: 2 cm behind the top of its tube, or 2 cm in front of it. */
export const THROUGH_LIGHT = [-0.065, 0.1, -0.035] as const;
export const FRONT_LIGHT = [0.065, 0.1, 0.035] as const;
/**
 * A small cube between the first light and the top of its ring, and the point on the ring's front
 * where the middle of its shadow shows through.
 */
export const CUBE = { size: 0.003, position: [-0.072, 0.101, -0.024] } as const;
export const CUBE_SHADOW = [-0.095, 0.105, 0.012] as const;
/** The top of the floor, and a box standing on it beside the second ring, whose shadow falls away. */
export const FLOOR_TOP = -0.014;
export const BOX = { size: 0.012, position: [0.115, FLOOR_TOP + 0.006, 0.05] } as const;
