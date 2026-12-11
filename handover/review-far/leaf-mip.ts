// For each plant of a raw island model: the leaf map's size, the texels each screen pixel spans at a
// distance on the card comparison page (1080 px, 45 degree view), the mip the sway material reads,
// its alpha boost, and the share of the leaf map past the cutoff at full size against the share
// past it at that mip after the boost. Also: the mean alpha of the texels that pass at full size,
// which is what the bake counts per covered sample.
//   bun leaf-mip.ts <raw glb> <distance> [pixels] [fov degrees]
import { readFileSync } from 'node:fs';
import { decodeImage } from '/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/assets/images.js';

const [file, distArg, pxArg, fovArg] = process.argv.slice(2);
const dist = Number(distArg ?? 260);
const pixels = Number(pxArg ?? 1080);
const fov = (Number(fovArg ?? 45) * Math.PI) / 180;
const bytes = new Uint8Array(readFileSync(file as string));
const view = new DataView(bytes.buffer);
const jsonLength = view.getUint32(12, true);
const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
const at = 20 + jsonLength;
const bin = bytes.subarray(at + 8, at + 8 + view.getUint32(at, true));

function floats(index: number): Float32Array {
	const a = json.accessors[index];
	const v = json.bufferViews[a.bufferView];
	const comps = a.type === 'SCALAR' ? 1 : Number(a.type.slice(3));
	const size = a.componentType === 5126 || a.componentType === 5125 ? 4 : a.componentType === 5123 ? 2 : 1;
	const stride = v.byteStride ?? comps * size;
	const dv = new DataView(bin.buffer, bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0));
	const out = new Float32Array(a.count * comps);
	for (let i = 0; i < a.count; i++)
		for (let c = 0; c < comps; c++) {
			const o = i * stride + c * size;
			out[i * comps + c] =
				a.componentType === 5126
					? dv.getFloat32(o, true)
					: a.componentType === 5125
						? dv.getUint32(o, true)
						: a.componentType === 5123
							? dv.getUint16(o, true)
							: dv.getUint8(o);
		}
	return out;
}

const metersPerPixel = (2 * dist * Math.tan(fov / 2)) / pixels;
for (const node of json.nodes) {
	if (!/-leaves$/.test(node.name ?? '')) continue;
	const prim = json.meshes[node.mesh].primitives[0];
	const mat = json.materials[prim.material];
	const tex = json.textures[mat.pbrMetallicRoughness.baseColorTexture.index];
	const image = json.images[tex.source];
	const bv = json.bufferViews[image.bufferView];
	const pic = decodeImage(bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength), image.mimeType);
	const pos = floats(prim.attributes.POSITION);
	const uv = floats(prim.attributes.TEXCOORD_0);
	const idx = floats(prim.indices);
	// Texels per meter: the area-weighted ratio of texture area to world area over all triangles.
	let worldArea = 0;
	let texArea = 0;
	for (let t = 0; t < idx.length; t += 3) {
		const [a, b, c] = [idx[t] as number, idx[t + 1] as number, idx[t + 2] as number];
		const ab = [0, 1, 2].map((k) => (pos[b * 3 + k] as number) - (pos[a * 3 + k] as number));
		const ac = [0, 1, 2].map((k) => (pos[c * 3 + k] as number) - (pos[a * 3 + k] as number));
		const cx = ab[1]! * ac[2]! - ab[2]! * ac[1]!;
		const cy = ab[2]! * ac[0]! - ab[0]! * ac[2]!;
		const cz = ab[0]! * ac[1]! - ab[1]! * ac[0]!;
		worldArea += Math.hypot(cx, cy, cz) / 2;
		const u1 = ((uv[b * 2] as number) - (uv[a * 2] as number)) * pic.width;
		const v1 = ((uv[b * 2 + 1] as number) - (uv[a * 2 + 1] as number)) * pic.height;
		const u2 = ((uv[c * 2] as number) - (uv[a * 2] as number)) * pic.width;
		const v2 = ((uv[c * 2 + 1] as number) - (uv[a * 2 + 1] as number)) * pic.height;
		texArea += Math.abs(u1 * v2 - u2 * v1) / 2;
	}
	const texelsPerMeter = Math.sqrt(texArea / worldArea);
	const texelsPerPixel = texelsPerMeter * metersPerPixel;
	const mip = Math.max(0, Math.log2(texelsPerPixel));
	const boost = 1 + 0.25 * mip;
	// Alpha mip chain by box filter.
	let w = pic.width;
	let h = pic.height;
	let alpha = new Float32Array(w * h);
	for (let i = 0; i < w * h; i++) alpha[i] = (pic.data[i * 4 + 3] as number) / 255;
	const share = (a: Float32Array, scale: number) => {
		let n = 0;
		for (const v of a) if (v * scale >= 0.5) n++;
		return n / a.length;
	};
	let sumPass = 0;
	let nPass = 0;
	for (const v of alpha)
		if (v >= 0.5) {
			sumPass += v;
			nPass++;
		}
	const top = share(alpha, 1);
	const levels: Float32Array[] = [alpha];
	while (w > 1 && h > 1) {
		const nw = w >> 1;
		const nh = h >> 1;
		const next = new Float32Array(nw * nh);
		for (let y = 0; y < nh; y++)
			for (let x = 0; x < nw; x++)
				next[y * nw + x] =
					((alpha[2 * y * w + 2 * x] as number) +
						(alpha[2 * y * w + 2 * x + 1] as number) +
						(alpha[(2 * y + 1) * w + 2 * x] as number) +
						(alpha[(2 * y + 1) * w + 2 * x + 1] as number)) /
					4;
		alpha = next;
		w = nw;
		h = nh;
		levels.push(alpha);
	}
	const lo = Math.floor(mip);
	const hi = Math.min(levels.length - 1, lo + 1);
	const f = mip - lo;
	const plain = (1 - f) * share(levels[lo]!, 1) + f * share(levels[hi]!, 1);
	const boosted = (1 - f) * share(levels[lo]!, boost) + f * share(levels[hi]!, boost);
	console.log(
		`${node.name}: map ${pic.width}x${pic.height}, ${texelsPerMeter.toFixed(0)} texels/m, ` +
			`${texelsPerPixel.toFixed(1)} texels/px at ${dist} m -> mip ${mip.toFixed(2)}, boost x${boost.toFixed(2)}; ` +
			`share past cutoff: full size ${(top * 100).toFixed(1)}%, at mip plain ${(plain * 100).toFixed(1)}%, ` +
			`at mip boosted ${(boosted * 100).toFixed(1)}% (x${(boosted / top).toFixed(2)}); ` +
			`mean alpha of passing texels ${(sumPass / Math.max(1, nPass)).toFixed(3)}`,
	);
}
