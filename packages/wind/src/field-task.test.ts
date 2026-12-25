import { describe, expect, it } from 'bun:test';
import { COUNT, MAX_PLACES } from './field-layout';
import { COUNT as TASK_COUNT, MAX_PLACES as TASK_MAX_PLACES } from './field-task';

describe('wind field task constants', () => {
	it('matches the shared field layout', () => {
		expect(TASK_COUNT).toBe(COUNT);
		expect(TASK_MAX_PLACES).toBe(MAX_PLACES);
	});
});
