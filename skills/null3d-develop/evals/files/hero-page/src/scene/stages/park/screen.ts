// The screens exhibit: a security camera on a pole at the park's east edge sweeps the park, a scene
// pass draws its view into a texture, and a big monitor shows the picture with the camera's name,
// a blinking REC and the visitor's own clock, through the engine's screens example add-on. The pass
// draws a few times a second, as such cameras do, and only while the park can be on screen.
import type { Mesh } from '@null3d/engine';
import { createFeedScreen } from '../../addons/screens/feed.ts';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { AT, facing, lawnHeight } from './layout.ts';

/** The monitor's size in meters, and the height of its foot above the lawn. */
const SIZE = [16, 9] as const;
const FOOT = 4.5;
/** The camera's height on its pole, and the canvas's size in texels. */
const POLE_H = 14;
const [W, H] = [512, 288];
/** Where the camera's sweep turns: the two points it looks at, and its speed in radians a second. */
const SWEEP = { from: [6, 1, 690], to: [40, 1, 600], speed: 0.18 } as const;

export async function build({ sc, counts }: ExhibitEnv): Promise<Exhibit> {
	const { scene, geometry, materials, textures, render } = sc.ctx;

	// The camera on its pole. Its housing hangs from the camera, so it turns with the lens.
	const [cx, cz] = AT.cctv;
	const cy = lawnHeight(cx, cz);
	const metal = materials.standard({ color: '#d8d8d4', roughness: 0.4 });
	const dark = materials.standard({ color: '#2a2d33', roughness: 0.5, metalness: 0.6 });
	const parts: Mesh[] = [];
	parts.push(
		scene.createMesh({
			mesh: geometry.cylinder({ radiusTop: 0.16, radiusBottom: 0.22, height: POLE_H, radialSegments: 10 }),
			material: dark,
			position: [cx, cy + POLE_H / 2, cz],
			castShadows: true,
		}),
	);
	const security = scene.createPerspectiveCamera({ fov: 46, near: 0.5, far: 600, position: [cx, cy + POLE_H + 0.4, cz] });
	parts.push(scene.createMesh({ mesh: geometry.box({ width: 0.7, height: 0.55, depth: 1.3 }), material: metal, parent: security, position: [0, 0.1, 0.7] }));
	const ledMaterial = materials.standard({ color: '#000000', emissive: '#ff2a20', emissiveIntensity: 8 });
	parts.push(scene.createMesh({ mesh: geometry.sphere({ radius: 0.08 }), material: ledMaterial, parent: security, position: [0.25, 0.3, 0.05] }));

	// The pass: the camera's view at the preset's size, a few times a second.
	const [width, every] = counts.feed;
	const pass = render.addPass({ kind: 'scene', camera: security, writes: 'park-security', size: [width, Math.round((width * 9) / 16)] });
	render.setPassEvery(pass, every);
	render.setPassEnabled(pass, false);

	// The monitor on two posts, facing the stop's camera.
	const [mx, mz] = AT.screen;
	const my = lawnHeight(mx, mz);
	const turn = facing(AT.screen);
	const stand = scene.createGroup({ position: [mx, my, mz], rotation: [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)] });
	for (const side of [-1, 1])
		parts.push(
			scene.createMesh({
				mesh: geometry.box({ width: 0.5, height: FOOT + SIZE[1] * 0.5, depth: 0.5 }),
				material: dark,
				parent: stand,
				position: [side * SIZE[0] * 0.32, (FOOT + SIZE[1] * 0.5) / 2, -0.4],
				castShadows: true,
			}),
		);
	parts.push(
		scene.createMesh({
			mesh: geometry.box({ width: SIZE[0] + 0.6, height: SIZE[1] + 0.6, depth: 0.5 }),
			material: dark,
			parent: stand,
			position: [0, FOOT + SIZE[1] / 2, -0.3],
			castShadows: true,
			receiveShadows: true,
		}),
	);
	const monitor = createFeedScreen(sc.ctx, { feed: textures.fromPass(pass), width: W, height: H, refreshHz: 2, size: SIZE });
	monitor.mesh.setParent(stand);
	monitor.mesh.setPosition(0, FOOT + SIZE[1] / 2, 0);
	parts.push(monitor.mesh);

	// The camera's text: its name and the REC light at the top, the visitor's date and time below.
	const pad = (v: number) => String(v).padStart(2, '0');
	const drawText = (context: OffscreenCanvasRenderingContext2D, blink: boolean) => {
		context.clearRect(0, 0, W, H);
		context.font = '600 22px ui-monospace, Menlo, monospace';
		context.textBaseline = 'middle';
		context.fillStyle = 'rgba(255, 255, 255, 0.92)';
		context.fillText('CAM 01  PARK', 22, 28);
		context.fillText('REC', W - 70, 28);
		if (blink) {
			context.fillStyle = '#ff3030';
			context.beginPath();
			context.arc(W - 86, 28, 8, 0, Math.PI * 2);
			context.fill();
		}
		const d = new Date();
		context.fillStyle = 'rgba(255, 255, 255, 0.92)';
		context.fillText(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`, 22, H - 28);
		context.strokeStyle = 'rgba(255, 255, 255, 0.7)';
		context.lineWidth = 2;
		for (const [x, y, sx, sy] of [
			[10, 10, 1, 1],
			[W - 10, 10, -1, 1],
			[10, H - 10, 1, -1],
			[W - 10, H - 10, -1, -1],
		] as const) {
			context.beginPath();
			context.moveTo(x, y + sy * 20);
			context.lineTo(x, y);
			context.lineTo(x + sx * 20, y);
			context.stroke();
		}
	};
	monitor.paint((context) => drawText(context, true));
	for (const part of parts) part.setVisible(false);

	let shown = false;
	let near = false;
	let second = -1;
	const apply = () => {
		for (const part of parts) part.setVisible(near && shown);
		render.setPassEnabled(pass, near && shown);
	};
	return {
		setShown(on) {
			shown = on;
			apply();
		},
		update(frame, isNear) {
			if (isNear !== near) {
				near = isNear;
				apply();
			}
			if (!near || !shown) return;
			// The camera sweeps from one side of the park to the other and back.
			const k = 0.5 - 0.5 * Math.cos(frame.t * SWEEP.speed);
			security.lookAt(
				SWEEP.from[0] + (SWEEP.to[0] - SWEEP.from[0]) * k,
				SWEEP.from[1],
				SWEEP.from[2] + (SWEEP.to[2] - SWEEP.from[2]) * k,
			);
			const layers = sc.camera.getLayers();
			if (security.getLayers() !== layers) security.setLayers(layers);
			// New text once a second. Under reduced motion the REC light stays on.
			const now = Math.floor(Date.now() / 1000);
			if (now !== second) {
				second = now;
				const blink = frame.reducedMotion || now % 2 === 0;
				monitor.paint((context) => drawText(context, blink));
				ledMaterial.setUniform('emissiveIntensity', blink ? 8 : 0);
			}
		},
	};
}
