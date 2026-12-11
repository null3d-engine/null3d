// Writes each named plant's leaf map again from the built trees file, twice: with the encoder's
// ordinary mip levels, and with mip levels that keep the cut-out's cover. Prints, for each level of
// the built map and of both new maps, the share of texels that the cut-out covers, as a plain mask
// reads it and as the wind material reads it, whose alpha grows with the level.
//   bun make-cover-maps.ts <trees.glb> <out dir> <kind,kind>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COPY =
	'/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/preview-thin';
const { decodeKtx2, encodeTexture, ktx2Size } = await import(
	`${COPY}/packages/cli/src/assets/encoder.js`
);
const { encodePng } = await import(`${COPY}/packages/cli/src/png.js`);
const [glbPath, out, kindsText] = process.argv.slice(2) as [string, string, string];
const glb = readFileSync(glbPath);
const jsonLength = glb.readUInt32LE(12);
const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
const binStart = 20 + jsonLength + 8;

const levelsOf = (ktx2: Uint8Array): number => {
	const view = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength);
	return view.getUint32(40, true);
};
async function coverByLevel(ktx2: Uint8Array): Promise<string> {
	const rows: string[] = [];
	for (let level = 0; level < levelsOf(ktx2); level++) {
		const { data, width, height } = await decodeKtx2(ktx2, level);
		let mask = 0;
		let wind = 0;
		for (let i = 3; i < data.length; i += 4) {
			const a = (data[i] as number) / 255;
			if (a >= 0.5) mask++;
			if (a * (1 + 0.25 * level) >= 0.5) wind++;
		}
		const n = width * height;
		rows.push(`${level}:${width} mask ${(mask / n).toFixed(3)} wind ${(wind / n).toFixed(3)}`);
	}
	return rows.join(' | ');
}

for (const kind of kindsText.split(',')) {
	const index = json.images.findIndex(
		(image: { name?: string }) => image.name === `${kind}-leaves`,
	);
	const image = json.images[index];
	const view = json.bufferViews[image.bufferView];
	const built = new Uint8Array(
		glb.subarray(
			binStart + (view.byteOffset ?? 0),
			binStart + (view.byteOffset ?? 0) + view.byteLength,
		),
	);
	const texture = json.textures.find(
		(t: { source?: number; extensions?: Record<string, { source: number }> }) =>
			t.source === index || t.extensions?.KHR_texture_basisu?.source === index,
	);
	const sampler = texture?.sampler === undefined ? {} : json.samplers[texture.sampler];
	const wrapS = sampler.wrapS ?? 10497;
	const wrapT = sampler.wrapT ?? 10497;
	const top = await decodeKtx2(built, 0);
	const png = encodePng({ width: top.width, height: top.height, data: top.data });
	const [side] = ktx2Size(built);
	const job = {
		bytes: png,
		mimeType: 'image/png',
		kind: 'color',
		codec: 'uastc',
		maxSide: Math.max(side, top.height),
	};
	const plain = (await encodeTexture(job)).ktx2 as Uint8Array;
	const cover = (await encodeTexture({ ...job, keepCover: { cutoff: 0.5, wrapS, wrapT } }))
		.ktx2 as Uint8Array;
	writeFileSync(join(out, `${kind}-leaves-plain.ktx2`), plain);
	writeFileSync(join(out, `${kind}-leaves-cover.ktx2`), cover);
	console.log(`${kind}: ${top.width}x${top.height}, srgb ${top.srgb}, wrap ${wrapS}/${wrapT}`);
	console.log(`  built  ${await coverByLevel(built)}`);
	console.log(`  plain  ${await coverByLevel(plain)}`);
	console.log(`  cover  ${await coverByLevel(cover)}`);
}
