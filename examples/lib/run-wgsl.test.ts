// The small WGSL runner gives the numbers that WGSL's own rules give.
import { expect, test } from 'bun:test';
import { runWgsl } from './run-wgsl';

test('runs numbers, vectors, branches, loops and the functions of the text', () => {
	const run = runWgsl(
		`const SCALE: f32 = 2.0;
/// A comment with a brace {
fn sum(from: vec3f, times: i32) -> vec3f {
    var total = vec3f(0.0);
    for (var k = 0; k < times; k++) {
        if k == 1 { continue_here(); } else { total += from * SCALE; }
    }
    return total;
}
fn pick(v: vec4f) -> vec2f {
    let turned = v.wx - 1.0;
    if all(turned >= vec2f(0.0)) && !(v.y < 0.0) {
        return -turned;
    }
    return select(v.xy, v.zz, seen.on);
}
fn bits(a: u32) -> u32 {
    return ((a >> 1u) & 3u) | ((a ^ 5u) << 2u);
}`,
		{ seen: { on: true } },
		{ continue_here: () => undefined },
	);
	expect(run('sum', [1, 2, 3], 3)).toEqual([4, 8, 12]);
	expect(run('pick', [2, 0, 7, 4])).toEqual([-3, -1]);
	expect(run('pick', [2, 0, 7, 0])).toEqual([7, 7]);
	expect(run('bits', 6)).toBe(3 | (3 << 2));
	expect(() => run('none')).toThrow('no function none');
});
