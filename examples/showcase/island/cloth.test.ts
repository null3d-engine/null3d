import { expect, test } from 'bun:test';
import { washingClearance } from './cloth';

test('people pass under the washing over the lane', () => {
	expect(washingClearance()).toBeGreaterThan(2);
});
