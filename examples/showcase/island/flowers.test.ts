import { expect, test } from 'bun:test';
import { FLOWER_ERRORS, type FlowerKind, flowerClump } from './flowers';

const KINDS: readonly FlowerKind[] = ['dry', 'poppy', 'chamomile', 'mallow'];

/** The middle and the top of a mesh, in meters. */
const middle = ({ positions }: { positions: number[] }) => {
	const axis = (k: number) => positions.filter((_, i) => i % 3 === k);
	const span = (k: number) => (Math.min(...axis(k)) + Math.max(...axis(k))) / 2;
	return [span(0), Math.max(...axis(1)), span(2)];
};

test('a clump of flowers stands in one place in all its forms, and each form is lighter', () => {
	for (const kind of KINDS) {
		const forms = FLOWER_ERRORS.map((_, level) => flowerClump(kind, level));
		for (const form of forms) {
			expect([...form.positions, ...form.colors].every(Number.isFinite)).toBe(true);
			expect(Math.max(...form.indices)).toBeLessThan(form.positions.length / 3);
		}
		const [near, ...plainer] = forms as [(typeof forms)[number], ...typeof forms];
		plainer.forEach((form, k) => {
			expect(form.indices.length).toBeLessThan((forms[k] as typeof near).indices.length);
			middle(form).forEach((at, i) => {
				expect(Math.abs(at - (middle(near)[i] as number))).toBeLessThan(0.01);
			});
		});
	}
});

test('the petals and the stalks of a clump make up the whole clump', () => {
	for (const kind of KINDS)
		for (const level of FLOWER_ERRORS.keys()) {
			const [petals, stalks] = [
				flowerClump(kind, level, 'petals'),
				flowerClump(kind, level, 'stalks'),
			];
			expect(petals.indices.length + stalks.indices.length).toBe(
				flowerClump(kind, level).indices.length,
			);
		}
});
