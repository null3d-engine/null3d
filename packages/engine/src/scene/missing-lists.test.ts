import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { VERTEX_MORPH, VERTEX_TANGENT, VERTEX_UV0 } from '../generated/gpu';
import { checkListsRead, noteListsRead } from './missing-lists';

describe('a mesh that lacks a list of its custom shader', () => {
	const layout = (format: number) => () => ({ count: 187, format });
	const material = (reads: number) => {
		const made = { name: 'cloth' };
		noteListsRead(made, reads);
		return made;
	};
	let said: ReturnType<typeof spyOn<Console, 'error'>>;
	beforeEach(() => {
		said = spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => said.mockRestore());

	test('gets one message that names every missing list, the material and the call', () => {
		const cloth = material(VERTEX_UV0 | VERTEX_TANGENT | VERTEX_MORPH);
		const mesh = {};
		checkListsRead(mesh, layout(VERTEX_UV0), cloth, 'createInstances');
		checkListsRead(mesh, layout(VERTEX_UV0), cloth, 'setMesh');
		expect(said).toHaveBeenCalledTimes(1);
		expect(String(said.mock.calls[0]?.[0])).toStartWith(
			'E1206: createInstances() got a mesh of 187 vertices that is valid but lacks the vertex lists tangents and targets, which the shader of cloth reads. The mesh does not draw with this material. Give geometry.fromArrays the lists, or take the inputs out of the shader.',
		);
	});

	test('gets a message for each mesh and each material', () => {
		const [a, b] = [material(VERTEX_TANGENT), material(VERTEX_TANGENT)];
		const mesh = {};
		checkListsRead(mesh, layout(0), a, 'createMesh');
		checkListsRead(mesh, layout(0), b, 'createMesh');
		checkListsRead({}, layout(0), a, 'createMesh');
		expect(said).toHaveBeenCalledTimes(3);
	});

	test('gets no message when it has every list, or when the material is no custom one', () => {
		checkListsRead({}, layout(VERTEX_TANGENT), material(VERTEX_TANGENT), 'createMesh');
		checkListsRead({}, layout(0), { name: 'plain' }, 'createMesh');
		expect(said).not.toHaveBeenCalled();
	});
});
