// The names and places of the GPU scopes that the engine writes into its frame records, and the
// names of the pass roles beside them.
import { describe, expect, it } from 'bun:test';
import {
	SCOPE_BLOOM,
	SCOPE_CULL,
	SCOPE_NONE,
	SCOPE_OPAQUE,
	SCOPE_TRANSPARENT,
} from '../generated/core';
import { PASS_ROLE_NAMES, PASS_ROLE_PLACE_SHIFT } from '../generated/gpu';
import {
	passRoleName,
	passStepName,
	scopeIndex,
	scopeKind,
	scopeName,
	scopePlace,
} from './gpu-scope';

/** A scope of `kind` for the step at `index`. */
const at = (kind: number, index: number) => kind | (index << 16);
/** A pass label of `role` at `place`. */
const label = (role: string, place = 0) => {
	const code = PASS_ROLE_NAMES.indexOf(role);
	if (code < 0) throw new Error(`no pass role ${role}`);
	return (code | (place << PASS_ROLE_PLACE_SHIFT)) >>> 0;
};

describe('the scope of a GPU pass', () => {
	it('splits a code into its kind and its place among steps of that kind', () => {
		expect(scopeKind(at(SCOPE_BLOOM, 2))).toBe(SCOPE_BLOOM);
		expect(scopeIndex(at(SCOPE_BLOOM, 2))).toBe(2);
		expect(scopeKind(SCOPE_NONE)).toBe(SCOPE_NONE);
	});

	it('names an engine step in the overlay’s words', () => {
		expect(scopeName(SCOPE_OPAQUE)).toBe('opaque');
		expect(scopeName(SCOPE_TRANSPARENT)).toBe('transparent');
		expect(scopeName(at(SCOPE_BLOOM, 1))).toBe('bloom 2');
		expect(scopeName(SCOPE_NONE)).toBe('other');
	});

	it('names a sketch pass by its own name where the page knows it', () => {
		const pass = at(SCOPE_OPAQUE, 3);
		expect(scopeName(pass)).toBe('opaque 3');
		expect(scopeName(pass, (place) => (place === 3 ? 'water' : undefined))).toBe('water');
	});

	it('gives a step of a view its pass’s place, and no other step a place', () => {
		expect(scopePlace(at(SCOPE_OPAQUE, 3))).toBe(3);
		expect(scopePlace(SCOPE_OPAQUE)).toBe(0);
		expect(scopePlace(at(SCOPE_BLOOM, 2))).toBe(0);
	});

	it('names a pass by its role where it has one, with its place where the role prints it', () => {
		expect(passRoleName(label('shadow cascade', 2))).toBe('shadow cascade 2');
		expect(passRoleName(label('still cascade', 2))).toBe('still cascade 2');
		expect(passRoleName(label('opaque'))).toBe('opaque');
		expect(passRoleName(label('opaque', 3))).toBe('opaque 3');
		expect(passRoleName(0)).toBeNull();
	});

	it('names a pass by its scope where its role is the compute form or absent', () => {
		// The still cascades share a scope with the cascades but carry their own role.
		const shadow = at(9, 2);
		expect(passStepName(label('shadow cascade', 2), shadow)).toBe('shadow cascade 2');
		expect(passStepName(label('still cascade', 2), shadow)).toBe('still cascade 2');
		// A compute step that holds passes of more than one role keeps its first pass's scope.
		expect(passStepName(label('compute'), at(SCOPE_CULL, 1))).toBe('culling 1');
		expect(passStepName(label('compute'), SCOPE_NONE)).toBe('compute');
		// A pass with no role keeps the scope's name, or `other` without one.
		expect(passStepName(0, SCOPE_OPAQUE)).toBe('opaque');
		expect(passStepName(0, SCOPE_NONE)).toBe('other');
	});
});
