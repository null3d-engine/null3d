// The pages that run a short benchmark of each scene in the benchmark page tests. A real GPU runs
// every page. SwiftShader takes tens of seconds for each, and the run checks only that frames came
// and that the figures exist, so there a scene runs on one page, and S1 on all of them. The hold
// frames and the parity check draw each scene on the other pages (D-523).
import { type BenchScene, PAGE_KINDS, type PageKind } from './parity';

/**
 * The scenes whose canvas fills the window at the quality preset's pixel ratio, as a full-screen
 * app on a phone does, and whose pages record a trace of each second.
 */
export const PHONE_SCENES: readonly BenchScene[] = ['s4', 's5', 's6'];

/**
 * Pages that SwiftShader draws too slowly for the tests: S4's three.js twins take minutes over their
 * first frames, with shadows in cascades over 5,000 objects. S6's twin on WebGPURenderer held no
 * frame of the whole city in 90 seconds. On CI's runners, S6's null3D pages took 30 to 45 seconds
 * to start and drew 0.14 to 0.23 frames a second at 1,000 objects, so two of five short runs gave no
 * result in 90 seconds. S6's twin on WebGLRenderer draws about one frame in 8 seconds there, and
 * the busy software GPU then held the next test's browser context past its time limit. The tests
 * run these pages on real GPUs only. S6's image tests still draw null3D's held frames on
 * SwiftShader, and its scene-code page still runs here.
 */
export const TOO_SLOW_FOR_SWIFTSHADER: readonly string[] = [
	's4 on threejs-webgl',
	's4 on threejs-webgpu',
	's6 on threejs-webgl',
	's6 on threejs-webgpu',
	's6 on null3d-webgpu',
	's6 on null3d-webgl2',
	's6 on null3d-compat',
	's6 on null3d-webgpu-low',
	's6 on null3d-webgl2-low',
];

/** The scene whose short run covers every page's own code. */
const EVERY_PAGE_SCENE: BenchScene = 's1';

/**
 * The first phone scene whose page on WebGLRenderer SwiftShader draws in time. A phone scene's page
 * records a trace of each second, and a three.js page fills that trace in another way.
 */
const THREE_TRACE_SCENE = PHONE_SCENES.find(
	(scene) => !TOO_SLOW_FOR_SWIFTSHADER.includes(`${scene} on threejs-webgl`),
);

/** The pages that run a short benchmark of a scene. A new scene gets its page from here. */
export function shortRunKinds(scene: BenchScene, software: boolean): readonly PageKind[] {
	if (!software || scene === EVERY_PAGE_SCENE) return PAGE_KINDS;
	return scene === THREE_TRACE_SCENE ? ['null3d-webgl2', 'threejs-webgl'] : ['null3d-webgl2'];
}
