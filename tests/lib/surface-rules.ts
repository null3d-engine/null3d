// The engine's rules for the light that a surface sends on, for the light tracer: `direct_light` of
// lighting.wgsl. It joins the rough diffuse shape, the share that the shine leaves to it, and the
// GGX highlight with its lost light given back. The terms are the reference functions of the shader
// library check, which compares each with the shader on every GPU path, so the tracer cannot drift
// from the engine without a failed check.
import { dfgLut } from '../pages/lib/dfg-table.ts';
import { dGgx, roughDiffuse, type V3, vGgx } from '../pages/lib/shader-library-cases.ts';

/** A surface as the engine's `PbrMaterial` holds it, and the light that it gives of its own. */
export interface Surface {
	/** The base color, less a metal's share. */
	diffuse: V3;
	/** The mirror's reflectance straight on: of the dielectric part, and blended with a metal's. */
	specular: V3;
	blended: V3;
	/** The reflectance at a grazing angle. */
	grazing: number;
	/** The perceptual roughness, from the engine's floor to 1. */
	roughness: number;
	/** The linear radiance that the surface gives off. */
	emission: V3;
	/** True where the surface's looks are a guess, since no picture shows its place. */
	guessed?: boolean;
}

/** The lowest perceptual roughness that the engine draws, `ROUGHNESS_FLOOR` in lighting.wgsl. */
export const ROUGHNESS_FLOOR = 0.045;

const clamp = (x: number) => Math.min(Math.max(x, 0), 1);
/** The share of `f_schlick`'s way from the reflectance straight on to the grazing one. */
const schlick = (cosine: number) => 2 ** ((-5.55473 * cosine - 6.98316) * cosine);

const dotAt = (a: Float64Array, i: number, b: Float64Array, k: number): number =>
	(a[i] as number) * (b[k] as number) +
	(a[i + 1] as number) * (b[k + 1] as number) +
	(a[i + 2] as number) * (b[k + 2] as number);

/** True for a surface with a mirror part. */
const shines = ({ blended, grazing }: Surface): boolean =>
	grazing > 0 || blended[0] + blended[1] + blended[2] > 0;

/**
 * Writes the share of light from the unit direction `way` that the surface sends back along `back`,
 * with the cosine of the light in it. `normal` and `back` hold a vector at `at`. Returns false, and
 * writes nothing, where the light or the view lies behind the surface.
 */
export function reflect(
	surface: Surface,
	normal: Float64Array,
	back: Float64Array,
	at: number,
	way: Float64Array,
	out: Float64Array,
): boolean {
	const nDotL = clamp(dotAt(normal, at, way, 0));
	const nDotV = clamp(dotAt(normal, at, back, at));
	if (!(nDotL > 0) || !(nDotV > 0)) return false;
	const lDotV = dotAt(back, at, way, 0);
	const { diffuse, specular, blended, grazing, roughness } = surface;
	const shape = (nDotL * roughDiffuse(roughness, nDotL, nDotV, lDotV)) / Math.PI;
	if (!shines(surface)) {
		for (let c = 0; c < 3; c++) out[c] = (diffuse[c] as number) * shape;
		return true;
	}
	// The unit half vector's length is the root of 2 + 2 l.v, which gives its cosines directly.
	const size = Math.sqrt(Math.max(2 + 2 * lDotV, 1e-12));
	const vDotH = clamp((1 + lDotV) / size);
	const nDotH = clamp((nDotL + nDotV) / size);
	const fresnel = schlick(vDotH);
	const alpha = roughness * roughness;
	const lobe = nDotL * vGgx(alpha, nDotL, nDotV) * dGgx(alpha, nDotH);
	const [scale, bias] = dfgLut(nDotV, roughness);
	const lost = 1 / (scale + bias) - 1;
	for (let c = 0; c < 3; c++) {
		const f0 = blended[c] as number;
		const kept = 1 - ((specular[c] as number) * (1 - fresnel) + grazing * fresnel);
		const mirrored = f0 * (1 - fresnel) + grazing * fresnel;
		out[c] = (diffuse[c] as number) * shape * kept + mirrored * lobe * (1 + f0 * lost);
	}
	return true;
}

/**
 * Picks the unit direction `way` that a path goes on in from a surface, and writes the light that
 * the path keeps into `gain`. Half of a shiny surface's directions follow its mirror lobe and half
 * the cosine, and each counts by the chance of both, so no direction weighs too much. Returns false
 * for a path that ends here.
 */
export function sampleBounce(
	surface: Surface,
	normal: Float64Array,
	back: Float64Array,
	at: number,
	random: () => number,
	way: Float64Array,
	gain: Float64Array,
): boolean {
	const [x, y, z] = [normal[at], normal[at + 1], normal[at + 2]] as [number, number, number];
	const [tangent, across] = axesAcross(x, y, z);
	const shiny = shines(surface);
	const alpha = surface.roughness * surface.roughness;
	const mirror = shiny && random() < 0.5;
	const [out, turn] = [random(), 2 * Math.PI * random()];
	const cos = mirror ? Math.sqrt((1 - out) / (1 + (alpha * alpha - 1) * out)) : Math.sqrt(1 - out);
	const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
	for (let c = 0; c < 3; c++)
		way[c] =
			sin * (Math.cos(turn) * (tangent[c] as number) + Math.sin(turn) * (across[c] as number)) +
			cos * (normal[at + c] as number);
	if (mirror) {
		// The direction is the mirror's half vector so far. The view turns about it.
		const toward = 2 * dotAt(back, at, way, 0);
		for (let c = 0; c < 3; c++) way[c] = toward * (way[c] as number) - (back[at + c] as number);
	}
	if (!reflect(surface, normal, back, at, way, gain)) return false;
	const nDotL = dotAt(normal, at, way, 0);
	let chance = nDotL / Math.PI;
	if (shiny) {
		const size = Math.sqrt(Math.max(2 + 2 * dotAt(back, at, way, 0), 1e-12));
		const nDotH = clamp((nDotL + clamp(dotAt(normal, at, back, at))) / size);
		const vDotH = Math.max(size / 2, 1e-6);
		chance = 0.5 * chance + (0.5 * dGgx(alpha, nDotH) * nDotH) / (4 * vDotH);
	}
	if (!(chance > 0)) return false;
	for (let c = 0; c < 3; c++) gain[c] = (gain[c] as number) / chance;
	return true;
}

/** Two unit axes across a unit vector. */
export function axesAcross(
	x: number,
	y: number,
	z: number,
): [[number, number, number], [number, number, number]] {
	const side = z >= 0 ? 1 : -1;
	const a = -1 / (side + z);
	const b = x * y * a;
	return [
		[1 + side * x * x * a, side * b, -side * x],
		[b, side + y * y * a, -y],
	];
}
