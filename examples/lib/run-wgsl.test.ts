// The small WGSL runner gives the numbers that WGSL's own rules give.
import { expect, test } from 'bun:test';
import { runWgsl, type Value } from './run-wgsl';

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
}
fn shares(taps: f32, far: f32) -> array<f32, 6> {
    var count = u32(taps);
    let half = count / 2u;
    let pair = vec2u(5u, 7u);
    let size = f32(count);
    let third = count / 3u + u32(select(0.6, 1.8, count == 16u) / 2.0);
    count /= 2u;
    return array(third, u32(taps) * 2u / 3u, far / 2, pair.x / 2u, 5 / 2, min(half, count));
}
fn turned(v: vec2f, by: f32) -> vec2f {
    return seen.matrix * (v / by);
}`,
		{
			seen: {
				on: true,
				matrix: [
					[-1, 1],
					[2, 2],
				],
			},
		},
		{ continue_here: () => undefined, array: (...of: Value[]) => of },
	);
	expect(run('sum', [1, 2, 3], 3)).toEqual([4, 8, 12]);
	expect(run('pick', [2, 0, 7, 4])).toEqual([-3, -1]);
	expect(run('pick', [2, 0, 7, 0])).toEqual([7, 7]);
	expect(run('bits', 6)).toBe(3 | (3 << 2));
	expect(run('shares', 16, 5)).toEqual([5, 10, 2.5, 2, 2, 8]);
	expect(run('turned', [3, 4], 1)).toEqual([5, 11]);
	expect(() => run('none')).toThrow('no function none');
});

test('blends numbers and vectors, and takes the part after the point', () => {
	const run = runWgsl(
		`fn blend(a: vec2f, b: vec2f, share: f32) -> vec2f {
    return mix(a, b, share) + mix(a, b, vec2f(0.0, 1.0));
}
fn part(v: vec2f) -> vec2f {
    return fract(v);
}`,
		{},
	);
	expect(run('blend', [0, 8], [4, 16], 0.25)).toEqual([1, 26]);
	expect(run('part', [2.25, -0.25])).toEqual([0.25, 0.75]);
});

test('a division of whole numbers drops its remainder, and one of decimals keeps it', () => {
	const run = runWgsl(
		`const SIDE: u32 = 8u;
struct Frame {
    turns: vec4u,
    share: vec4f,
}
fn third(v: u32) -> u32 {
    return v / 3u;
}
fn blocks(position: vec2f, frame: Frame) -> vec2u {
    let block = vec2u(position) / SIDE;
    return block + min(frame.turns.xy, vec2u(9u)) / 2u;
}
fn whole(v: i32, share: f32) -> vec4f {
    var half = v;
    half /= 2;
    let typed: i32 = -v;
    return vec4f(f32(half), f32(typed / 2), f32(third(0x1fu) / 4u), share / 2.0);
}
fn decimals(v: vec3f, frame: Frame) -> vec3f {
    return vec3f(v.x / 2.0, f32(u32(v.y)) / 2.0, frame.share.y / 2.0);
}`,
		{},
	);
	const frame = { turns: [7, 40, 0, 0], share: [0, 5, 0, 0] };
	expect(run('blocks', [17.5, 31.9], frame)).toEqual([2 + 3, 3 + 4]);
	expect(run('whole', 7, 5)).toEqual([3, -3, 2, 2.5]);
	expect(run('decimals', [7, 7.9, 0], frame)).toEqual([3.5, 3.5, 2.5]);
});

test('a matrix turns a vector by its columns', () => {
	const run = runWgsl(
		`fn turned(m: mat4x4f, v: vec4f) -> vec4f {
    return m * v;
}`,
		{},
	);
	const columns = [
		[1, 0, 0, 0],
		[0, 2, 0, 1],
		[0, 0, 3, 0],
		[5, 6, 7, 1],
	];
	expect(run('turned', columns, [1, 1, 1, 2])).toEqual([11, 14, 17, 3]);
});

test('a continue goes on with the next round of the loop round it', () => {
	const run = runWgsl(
		`fn odd(rows: i32) -> i32 {
    var sum = 0;
    for (var row = 0; row < rows; row++) {
        if (row / 2) * 2 == row {
            continue;
        }
        sum += row;
    }
    return sum;
}`,
		{},
	);
	expect(run('odd', 6)).toBe(9);
});

test('an assignment to a part changes that part alone, and no value that it was copied from', () => {
	const run = runWgsl(
		`fn parts(from: vec2f, at: Point) -> vec4f {
    var to = from;
    to.x = 5.0;
    to.y += to.x;
    var next = at;
    next.up = 7.0;
    return vec4f(to, from.x + at.up, next.up);
}`,
		{},
	);
	expect(run('parts', [1, 2], { up: 3 })).toEqual([5, 7, 4, 7]);
});

test('a break ends the loop round it alone, and an assignment writes the global of its name', () => {
	const globals = { met: 0 };
	const run = runWgsl(
		`fn count(rows: i32) -> i32 {
    var steps = 0;
    for (var row = 0; row < rows; row++) {
        for (var k = 0; k < 9; k++) {
            if k == 2 {
                break;
            }
            steps += 1;
        }
        met += 1.0;
    }
    return steps;
}
fn own() -> f32 {
    var met = 5.0;
    met += 1.0;
    return met;
}`,
		globals,
	);
	expect(run('count', 3)).toBe(6);
	expect(globals.met).toBe(3);
	expect(run('own')).toBe(6);
	expect(globals.met).toBe(3);
});

test('a remainder and a choice for each part of a vector', () => {
	const run = runWgsl(
		`fn left(cell: vec2u) -> vec2f {
    return vec2f(cell % 3u);
}
fn sides(v: vec2f) -> vec2f {
    return select(vec2f(0.25), vec2f(0.75), v > vec2f(0.0));
}`,
		{},
	);
	expect(run('left', [7, 9])).toEqual([1, 0]);
	expect(run('sides', [2, -2])).toEqual([0.75, 0.25]);
});
