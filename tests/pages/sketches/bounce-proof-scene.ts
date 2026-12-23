// The two scenes of the bounce light proof, as data that both the page and a tool on the CPU read: a
// street between two rows of houses, and a valley between two ridges.

export type Triple = [number, number, number];

/** An upright box of one color: its center, its size and its color. */
export interface Box {
	at: Triple;
	size: Triple;
	color: Triple;
}

/** The place, spacing and counts of a scene's probes. */
export interface ProbeBox {
	min: Triple;
	max: Triple;
	spacing: Triple;
}

const PLASTER: Triple = [0.72, 0.68, 0.6];
const TERRACOTTA: Triple = [0.68, 0.3, 0.16];
const STONE: Triple = [0.42, 0.39, 0.35];
const BLUE: Triple = [0.25, 0.36, 0.55];

/** The street runs along x. The row at positive z stands between the street and the sun. */
export const STREET: Box[] = [
	{ at: [0, -0.5, 0], size: [80, 1, 60], color: STONE },
	// The sunlit row, with a dead-end alley between its houses.
	{ at: [-13.5, 5, -9], size: [23, 10, 10], color: TERRACOTTA },
	{ at: [11.5, 4.5, -9], size: [21, 9, 10], color: PLASTER },
	{ at: [-0.5, 4, -12.5], size: [3, 8, 3], color: BLUE },
	// The shaded row: a covered passage through its middle, whose floor no sun reaches.
	{ at: [-13, 4, 9], size: [22, 8, 10], color: PLASTER },
	{ at: [12, 4.5, 9], size: [20, 9, 10], color: TERRACOTTA },
	{ at: [0, 5.5, 9], size: [4, 4, 10], color: PLASTER },
	{ at: [0, 1.75, 13.5], size: [4, 3.5, 1], color: BLUE },
	// Things in the street's shade that show the light's direction.
	{ at: [-6, 0.6, 2.4], size: [1.2, 1.2, 1.2], color: PLASTER },
	{ at: [5, 1, 2.6], size: [1, 2, 1], color: PLASTER },
];

export const STREET_PROBES: ProbeBox = {
	min: [-22, 0.4, -11],
	max: [22, 11, 13],
	spacing: [2, 1.75, 2],
};

/** The valley's half extent along x and z, in meters. */
export const VALLEY_HALF = 120;

/** The height of the valley's ground. The ridge at positive z is the steeper one. */
export function valleyHeight(x: number, z: number): number {
	const bend = 10 * Math.sin(x * 0.03);
	const across = z - bend;
	const side = across > 0 ? 2.1 : 0.9;
	const top = across > 0 ? 46 : 40;
	const rise = Math.max(0, Math.abs(across) - 9) * side;
	const wall = top * (1 - Math.exp(-((rise / top) ** 1.6)));
	const rough =
		2.2 * Math.sin(x * 0.11 + z * 0.05) * Math.sin(z * 0.13 - x * 0.04) +
		0.9 * Math.sin(x * 0.31) * Math.sin(z * 0.27 + 1);
	return wall + rough * Math.min(1, rise / 8 + 0.15);
}

/** The valley ground's normal at a place, from its slopes. */
export function valleyNormal(x: number, z: number): Triple {
	const e = 0.25;
	const dx = (valleyHeight(x + e, z) - valleyHeight(x - e, z)) / (2 * e);
	const dz = (valleyHeight(x, z + e) - valleyHeight(x, z - e)) / (2 * e);
	const l = Math.hypot(dx, 1, dz);
	return [-dx / l, 1 / l, -dz / l];
}

/** The valley ground's color: grass on gentle ground and rock on steep ground. */
export function valleyColor(normalY: number): Triple {
	const t = Math.min(1, Math.max(0, (normalY - 0.68) / 0.2));
	return [0.4 + (0.2 - 0.4) * t, 0.34 + (0.3 - 0.34) * t, 0.27 + (0.09 - 0.27) * t];
}

export const VALLEY_PROBES: ProbeBox = {
	min: [-70, 1, -60],
	max: [70, 61, 60],
	spacing: [7, 5, 6],
};

/** An hour of the proof: the sun, and the sky's radiance overhead and at the horizon. */
export interface Hour {
	name: string;
	/** Toward the sun, as a height and a compass angle in degrees. 0 is positive z. */
	height: number;
	turn: number;
	/** The sun's irradiance on a surface that faces it. */
	sun: Triple;
	zenith: Triple;
	horizon: Triple;
}

export const HOURS: Hour[] = [
	{
		name: 'high',
		height: 58,
		turn: 20,
		sun: [10, 9.4, 8.6],
		zenith: [0.28, 0.5, 1.0],
		horizon: [0.6, 0.75, 0.95],
	},
	{
		name: 'low',
		height: 14,
		turn: 55,
		sun: [5, 2.9, 1.35],
		zenith: [0.13, 0.2, 0.36],
		horizon: [0.42, 0.32, 0.28],
	},
];

export function sunDirection(hour: Hour): Triple {
	const h = (hour.height * Math.PI) / 180;
	const t = (hour.turn * Math.PI) / 180;
	return [Math.cos(h) * Math.sin(t), Math.sin(h), Math.cos(h) * Math.cos(t)];
}

/** The sky's radiance along a direction whose height is `y`. Under the horizon it is dim ground. */
export function skyRadiance(hour: Hour, y: number, out: Triple): Triple {
	const t = y > 0 ? Math.sqrt(y) : 0;
	const dim = y > 0 ? 1 : 0.35;
	for (let c = 0; c < 3; c++)
		out[c] =
			dim *
			((hour.horizon[c] as number) +
				((hour.zenith[c] as number) - (hour.horizon[c] as number)) * t);
	return out;
}
