// The parts that a cost run leaves out: their meshes build and stay hidden, and nothing else changes.
import { describe, expect, it } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import { contextOf, PARTS, partsWithout } from './without';

/** A scene that keeps what it makes, in a private field, as a class of the engine may. */
class FakeScene {
	readonly #made: string[] = [];
	readonly layers = 3;
	#draw(kind: string) {
		this.#made.push(kind);
		return {
			kind,
			visible: true,
			setVisible(on: boolean) {
				this.visible = on;
			},
		};
	}
	createMesh() {
		return this.#draw('mesh');
	}
	createInstances() {
		return this.#draw('batch');
	}
	async addComputeInstances() {
		return this.#draw('grass');
	}
	createPointLight() {
		return this.#draw('light');
	}
	get made() {
		return this.#made;
	}
}
const context = () => {
	const scene = new FakeScene();
	return { scene, ctx: { scene, time: { now: 4 } } as unknown as SketchContext };
};
type Faked = { scene: FakeScene; time: { now: number } };

describe('partsWithout', () => {
	it('reads the parts, and none from an address without the word', () => {
		expect([...partsWithout(null)]).toEqual([]);
		expect([...partsWithout('')]).toEqual([]);
		expect([...partsWithout('town,sea')]).toEqual(['town', 'sea']);
		expect([...partsWithout(PARTS.join())]).toEqual([...PARTS]);
	});

	it('refuses a word that names no part', () => {
		expect(() => partsWithout('town,tree')).toThrow('no part "tree"');
	});
});

describe('contextOf', () => {
	it("gives a part that draws the sketch's own context", () => {
		const { ctx } = context();
		expect(contextOf(ctx, 'trees', partsWithout('town,sea'))).toBe(ctx);
	});

	it('hides each mesh, batch and compute batch of a part that is left out, and no light', async () => {
		const { ctx, scene } = context();
		const out = contextOf(ctx, 'grass', partsWithout('grass')) as unknown as Faked;
		const { createMesh } = out.scene;
		expect(createMesh().visible).toBe(false);
		expect(out.scene.createInstances().visible).toBe(false);
		expect((await out.scene.addComputeInstances()).visible).toBe(false);
		expect(out.scene.createPointLight().visible).toBe(true);
		// The real scene made them all, and the rest of the context is the sketch's own.
		expect(scene.made).toEqual(['mesh', 'batch', 'grass', 'light']);
		expect([out.scene.layers, out.time.now]).toEqual([3, 4]);
	});
});
