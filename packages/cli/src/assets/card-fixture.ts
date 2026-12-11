// Documents for the tests of the leaf card step: a tree whose mesh holds a crown of separate
// cut-out cards and a trunk, and a floor of separate quads that has the cards' shape but no
// crown's cover.
import { Document, type Material, type Mesh, type Primitive } from '@gltf-transform/core';
import { leafCrown } from '../../../../tests/lib/level-meshes.ts';

/** The cards of the test crown: enough that their area covers the crown's box several times. */
export const CROWN_CARDS = 600;

/** A triangle list in the document's first buffer, with flat normals that point up. */
function list(
	doc: Document,
	material: Material,
	positions: ArrayLike<number>,
	indices: ArrayLike<number>,
): Primitive {
	const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
	const normals = new Float32Array(positions.length);
	for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
	return doc
		.createPrimitive()
		.setMaterial(material)
		.setAttribute(
			'POSITION',
			doc.createAccessor().setType('VEC3').setArray(Float32Array.from(positions)).setBuffer(buffer),
		)
		.setAttribute(
			'NORMAL',
			doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer),
		)
		.setIndices(
			doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(indices)).setBuffer(buffer),
		);
}

/** A closed tube of eight sides and four rings below the crown, which simplifies the usual way. */
function trunk(doc: Document): Primitive {
	const positions: number[] = [];
	const indices: number[] = [];
	const [sides, rings] = [8, 4];
	for (let r = 0; r < rings; r++)
		for (let s = 0; s < sides; s++) {
			const angle = (s / sides) * Math.PI * 2;
			positions.push(Math.cos(angle) * 0.3, -6 + r * 1.5, Math.sin(angle) * 0.3);
		}
	for (let r = 0; r < rings - 1; r++)
		for (let s = 0; s < sides; s++) {
			const a = r * sides + s;
			const b = r * sides + ((s + 1) % sides);
			indices.push(a, b, a + sides, b, b + sides, a + sides);
		}
	return list(doc, doc.createMaterial('bark'), positions, indices);
}

/**
 * A floor of `side` by `side` square tiles a metre apart, each a separate quad with a gap around
 * it, as the cards of a paved floor or a deck are.
 */
function floorQuads(side: number) {
	const tile = 0.9;
	const positions: number[] = [];
	const indices: number[] = [];
	for (let z = 0; z < side; z++)
		for (let x = 0; x < side; x++) {
			const first = positions.length / 3;
			positions.push(x, 0, z, x + tile, 0, z, x + tile, 0, z + tile, x, 0, z + tile);
			indices.push(first, first + 2, first + 1, first, first + 3, first + 2);
		}
	return { positions, indices };
}

/**
 * A document with one node that draws a tree mesh: each crown a list of leaf cards whose material
 * has the given alpha mode, then a trunk. A floor puts a floor of separate quads where the crown
 * would be.
 */
export function crownDocument({
	alphaMode = 'MASK',
	crowns = 1,
	floor = false,
}: {
	alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
	crowns?: number;
	floor?: boolean;
} = {}): { doc: Document; mesh: Mesh; cards: Primitive; wood: Primitive } {
	const doc = new Document();
	doc.createBuffer();
	const mesh = doc.createMesh('tree');
	const lists: Primitive[] = [];
	for (let c = 0; c < crowns; c++) {
		const leaves = doc.createMaterial(`leaves ${c}`).setAlphaMode(alphaMode).setDoubleSided(true);
		const { positions, indices } = floor ? floorQuads(20) : leafCrown(CROWN_CARDS);
		lists.push(list(doc, leaves, positions, indices));
	}
	for (const prim of lists) mesh.addPrimitive(prim);
	const wood = trunk(doc);
	mesh.addPrimitive(wood);
	doc.createScene().addChild(doc.createNode('tree').setMesh(mesh));
	return { doc, mesh, cards: lists[0] as Primitive, wood };
}
