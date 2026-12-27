// Pairs of objects that should draw the same: on the left, geometry at scale [-1, 1, 1]; on the
// right, the same geometry with its vertices mirrored in x and its triangles wound back, at
// scale [1, 1, 1]. A mirror of the vertices and a mirror in the transform make the same surface,
// so each pair must match. A directional light from one side lights the front of the pair, and the
// camera is orthographic and looks along z. `?case=` picks the pair: a two-sided sheet, a two-sided closed sphere, a
// normal-mapped sheet, a masked sheet, a blended mesh whose back face stands in front of its front
// face, a mixed-sign two-sided batch, a one-sided closed sphere, a mixed-sign one-sided batch, a
// shadowed ground under one-sided spheres, or a sheet pair seen in a mirror pass.
import { defineSketch } from '@null3d/engine';

const CASE = new URL(import.meta.url).searchParams.get('case') ?? 'sheet';

/** Arrays for `geometry.fromArrays`. */
interface Arrays {
	positions: Float32Array;
	normals: Float32Array;
	uvs?: Float32Array;
	tangents?: Float32Array;
	colors?: Float32Array;
	indices: Uint16Array;
}

/** A flat square in the xy plane facing +z, centered on the origin. */
function sheet(size: number, cells = 1): Arrays {
	const side = cells + 1;
	const positions = new Float32Array(side * side * 3);
	const normals = new Float32Array(side * side * 3);
	const uvs = new Float32Array(side * side * 2);
	const tangents = new Float32Array(side * side * 4);
	for (let row = 0; row < side; row++)
		for (let column = 0; column < side; column++) {
			const u = column / cells;
			const v = row / cells;
			const k = row * side + column;
			positions.set([(u - 0.5) * size, (v - 0.5) * size, 0], k * 3);
			normals.set([0, 0, 1], k * 3);
			uvs.set([u, v], k * 2);
			tangents.set([1, 0, 0, 1], k * 4);
		}
	const indices = new Uint16Array(cells * cells * 6);
	let at = 0;
	for (let row = 0; row < cells; row++)
		for (let column = 0; column < cells; column++) {
			const a = row * side + column;
			const b = a + 1;
			const c = a + side;
			const d = c + 1;
			indices.set([a, b, d, a, d, c], at);
			at += 6;
		}
	return { positions, normals, uvs, tangents, indices };
}

/** A sphere centered on the origin, with outward normals, coordinates and tangents. */
function sphere(radius: number, rings = 16, sectors = 24): Arrays {
	const side = sectors + 1;
	const positions = new Float32Array((rings + 1) * side * 3);
	const normals = new Float32Array((rings + 1) * side * 3);
	const uvs = new Float32Array((rings + 1) * side * 2);
	const tangents = new Float32Array((rings + 1) * side * 4);
	for (let ring = 0; ring <= rings; ring++) {
		const theta = (ring / rings) * Math.PI;
		const [sin, cos] = [Math.sin(theta), Math.cos(theta)];
		for (let sector = 0; sector <= sectors; sector++) {
			const phi = (sector / sectors) * Math.PI * 2;
			const [sp, cp] = [Math.sin(phi), Math.cos(phi)];
			const k = ring * side + sector;
			const x = sin * cp;
			const y = cos;
			const z = sin * sp;
			positions.set([x * radius, y * radius, z * radius], k * 3);
			normals.set([x, y, z], k * 3);
			uvs.set([sector / sectors, ring / rings], k * 2);
			tangents.set([-sp, 0, cp, 1], k * 4);
		}
	}
	const indices: number[] = [];
	for (let ring = 0; ring < rings; ring++)
		for (let sector = 0; sector < sectors; sector++) {
			const a = ring * side + sector;
			const b = a + 1;
			const c = a + side;
			const d = c + 1;
			indices.push(a, b, c, b, d, c);
		}
	return { positions, normals, uvs, tangents, indices: new Uint16Array(indices) };
}

/**
 * The same surface with its vertices mirrored in x and every triangle wound the other way, so the
 * outside stays the outside. Normals, tangents and positions mirror across x; colours and
 * coordinates do not change.
 */
function mirrored(arrays: Arrays): Arrays {
	const flip3 = (source: Float32Array) => {
		const out = new Float32Array(source);
		for (let k = 0; k < out.length; k += 3) out[k] = -(out[k] as number);
		return out;
	};
	const flip4 = (source: Float32Array) => {
		const out = new Float32Array(source);
		for (let k = 0; k < out.length; k += 4) out[k] = -(out[k] as number);
		return out;
	};
	const indices = new Uint16Array(arrays.indices);
	for (let k = 0; k < indices.length; k += 3) {
		const b = indices[k + 1] as number;
		indices[k + 1] = indices[k + 2] as number;
		indices[k + 2] = b;
	}
	return {
		...arrays,
		positions: flip3(arrays.positions),
		normals: flip3(arrays.normals),
		...(arrays.tangents && { tangents: flip4(arrays.tangents) }),
		indices,
	};
}

/** A sheet whose center is cut by its vertex alpha, in a pattern symmetric across x. */
function maskedSheet(): Arrays {
	const base = sheet(1.3, 4);
	const side = 5;
	const colors = new Float32Array(side * side * 4);
	for (let k = 0; k < side * side; k++) {
		const [x, y] = [base.positions[k * 3] as number, base.positions[k * 3 + 1] as number];
		const hole = Math.abs(x) < 0.36 && Math.abs(y) < 0.36;
		colors.set([1, 1, 1, hole ? 0.2 : 1], k * 4);
	}
	return { ...base, colors };
}

/** A quad at `z` facing `+z` or `-z`, with its own color. */
function coloredQuad(color: readonly [number, number, number], z: number, facing: 1 | -1): Arrays {
	const quad = sheet(1.3);
	const buffer = new Float32Array(4 * 4);
	for (let k = 0; k < 4; k++) buffer.set([color[0], color[1], color[2], 1], k * 4);
	const outPositions = new Float32Array(quad.positions);
	const outNormals = new Float32Array(quad.normals);
	for (let k = 0; k < outPositions.length; k += 3) {
		outPositions[k + 2] = (outPositions[k + 2] as number) * facing + z;
		outNormals[k + 2] = facing;
	}
	const outIndices = new Uint16Array(quad.indices);
	for (let k = 0; k < outIndices.length; k += 3) {
		const b = outIndices[k + 1] as number;
		outIndices[k + 1] = outIndices[k + 2] as number;
		outIndices[k + 2] = b;
	}
	return {
		positions: outPositions,
		normals: outNormals,
		tangents: quad.tangents,
		colors: buffer,
		indices: outIndices,
	};
}

/** Joins arrays one after another, with indices shifted to match. */
function joined(parts: readonly Arrays[]): Arrays {
	const positions: number[] = [];
	const normals: number[] = [];
	const tangents: number[] = [];
	const colors: number[] = [];
	const indices: number[] = [];
	for (const part of parts) {
		const base = positions.length / 3;
		positions.push(...part.positions);
		normals.push(...part.normals);
		if (part.tangents) tangents.push(...part.tangents);
		if (part.colors) colors.push(...part.colors);
		for (const index of part.indices) indices.push(index + base);
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		...(tangents.length > 0 && { tangents: new Float32Array(tangents) }),
		...(colors.length > 0 && { colors: new Float32Array(colors) }),
		indices: new Uint16Array(indices),
	};
}

/** A near quad facing away from the camera, in front of a far quad that faces it. */
function folded(): Arrays {
	return joined([coloredQuad([1, 0.1, 0.1], 0, 1), coloredQuad([0.1, 0.2, 1], 0.35, -1)]);
}

/** The light: from the upper left of the camera, toward the scene. */
const LIGHT = [-0.35, -0.5, -0.8] as const;
/** The places of the left and right objects. */
const AT = [-1.2, 0, 1.2] as const;

const pondWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let uv = reflection_uv(clip, vec2f(0.0));
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 1.0);
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry, textures, render, quality }) => {
	quality.set({ governor: false });
	scene.setBackground('#000000');
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.18 });
	scene.createDirectionalLight({ direction: LIGHT, color: '#ffffff', intensity: 3.2 });

	// The camera is orthographic, so every pixel sees the pair from the same direction: the left
	// object shifted right by the distance between the places draws the same pixels as the right
	// one, to a step of color. The height keeps that shift a whole number of pixels: 2.4 m over
	// 180 pixels of 4.8 m is 90 pixels.
	const height = 4.8;
	const from = CASE === 'shadow' ? [0, 2.2, 18] : CASE === 'mirror' ? [0, 2.4, 14] : [0, 0, 30];
	const target = CASE === 'shadow' ? [0, -0.25, 0] : CASE === 'mirror' ? [0, -0.35, 0] : [0, 0, 0];
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height,
			near: 0.5,
			far: 100,
			position: from as [number, number, number],
			target: target as [number, number, number],
		}),
	);

	const standard = (options: Record<string, unknown> = {}) =>
		materials.standard({ color: '#c9a27e', roughness: 0.75, metalness: 0, ...options } as never);
	const twoSided = (options: Record<string, unknown> = {}) =>
		standard({ doubleSided: true, ...options });

	const sheetArrays = sheet(1.3);
	const sphereArrays = sphere(0.72);
	const sheetMesh = geometry.fromArrays(sheetArrays);
	const sheetMirror = geometry.fromArrays(mirrored(sheetArrays));
	const sphereMesh = geometry.fromArrays(sphereArrays);
	const sphereMirror = geometry.fromArrays(mirrored(sphereArrays));

	if (CASE === 'sheet' || CASE === 'normal' || CASE === 'masked') {
		const material =
			CASE === 'normal'
				? twoSided({
						normalMap: textures.fromData({
							width: 4,
							height: 4,
							data: (() => {
								const tilted = [0.45, 0.3, 0.84];
								const length = Math.hypot(...tilted);
								const data = new Uint8Array(4 * 4 * 4);
								for (let k = 0; k < 16; k++)
									data.set(
										tilted.map((v) => Math.round((v / length) * 0.5 * 255 + 127.5)),
										k * 4,
									);
								return data;
							})(),
							colorSpace: 'linear',
							mipmaps: false,
						}),
						normalScale: [1.5, 1.5],
					})
				: CASE === 'masked'
					? twoSided({ vertexColors: true, alphaMode: 'mask', alphaCutoff: 0.5 })
					: twoSided();
		const leftMesh = CASE === 'masked' ? geometry.fromArrays(maskedSheet()) : sheetMesh;
		const rightMesh =
			CASE === 'masked' ? geometry.fromArrays(mirrored(maskedSheet())) : sheetMirror;
		scene.createMesh({ mesh: leftMesh, material, position: [AT[0], 0, 0], scale: [-1, 1, 1] });
		scene.createMesh({ mesh: rightMesh, material, position: [AT[2], 0, 0] });
	} else if (CASE === 'closed' || CASE === 'solid') {
		const material = CASE === 'closed' ? twoSided() : standard({ color: '#4f9a68' });
		scene.createMesh({ mesh: sphereMesh, material, position: [AT[0], 0, 0], scale: [-1, 1, 1] });
		scene.createMesh({ mesh: sphereMirror, material, position: [AT[2], 0, 0] });
	} else if (CASE === 'blended') {
		const arrays = folded();
		const material = twoSided({
			vertexColors: true,
			alphaMode: 'blend',
			opacity: 0.5,
			roughness: 0.85,
		});
		scene.createMesh({
			mesh: geometry.fromArrays(arrays),
			material,
			position: [AT[0], 0, 0],
			scale: [-1, 1, 1],
		});
		scene.createMesh({
			mesh: geometry.fromArrays(mirrored(arrays)),
			material,
			position: [AT[2], 0, 0],
		});
	} else if (CASE === 'mixed' || CASE === 'mixedSolid') {
		const material =
			CASE === 'mixed' ? twoSided({ color: '#b080c0' }) : standard({ color: '#b080c0' });
		const batch = scene.createInstances(sphereMesh, 2, { material });
		batch.positions.set([AT[0], 0, 0, AT[2], 0, 0]);
		batch.scales.set([-1, 1, 1, 1, 1, 1]);
		batch.markDirty();
	} else if (CASE === 'shadow') {
		const ground = geometry.plane({ width: 14, height: 8 });
		scene.createMesh({
			mesh: ground,
			material: standard({ color: '#909090', roughness: 0.95 }),
			position: [0, -0.95, 0],
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
			receiveShadows: true,
		});
		const material = standard({ color: '#d0a070' });
		scene.createMesh({
			mesh: sphereMesh,
			material,
			position: [AT[0], 0.2, 0],
			scale: [-1, 1, 1],
			castShadows: true,
		});
		scene.createMesh({
			mesh: sphereMirror,
			material,
			position: [AT[2], 0.2, 0],
			castShadows: true,
		});
		// The sun casts from the front left.
		scene.createDirectionalLight({
			direction: [-0.5, -0.9, -0.55],
			color: '#ffffff',
			intensity: 3.2,
			castShadows: true,
			shadow: { cascades: 1, mapSize: 1024, distance: 20, bias: 0, normalBias: 0 },
		});
	} else if (CASE === 'mirror') {
		const mirror = textures.fromPass(
			render.addPass({ kind: 'reflection', writes: 'pond', plane: { point: [0, -0.8, 0] } }),
		);
		scene.createMesh({
			mesh: geometry.box({ width: 10, height: 0.02, depth: 8 }),
			material: materials.shader({
				wgsl: pondWgsl,
				textures: { mirror },
				metalness: 1,
				roughness: 0,
				sceneInputs: [],
			}),
			position: [0, -0.81, 1],
		});
		const material = twoSided({ color: '#c9a27e' });
		scene.createMesh({
			mesh: sheetMesh,
			material,
			position: [AT[0], 0.55, 0],
			scale: [-1, 1, 1],
		});
		scene.createMesh({ mesh: sheetMirror, material, position: [AT[2], 0.55, 0] });
	} else {
		throw new Error(`unknown case ${CASE}`);
	}
});
