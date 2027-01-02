// The demos. Each feature demo is a sketch of under 150 lines in a folder of its own, such as
// instances/sketch.ts. A showcase scene has no line limit, and its folder, such as
// showcase/creek/, holds its sketch.ts and the modules that it imports. The examples page lists the demos by group and runs each one live, and the image test
// manifest draws each one in hold mode at its hold time. Each entry names its sketch with a literal
// `new URL('./<name>/sketch.ts', import.meta.url)`, so a production build of the page ships every
// sketch, under any address prefix.

/**
 * A kind of lighting that `createEngine`'s `leaveOut` takes. This module imports nothing from the
 * engine, so the tests read it without the engine's types; the page that starts a demo hands the
 * list to `createEngine`, whose own type checks each name.
 */
type DemoLeftOut =
	| 'local_lights'
	| 'area_lights'
	| 'environment'
	| 'probes'
	| 'screen_light'
	| 'screen_reflections'
	| 'shadow_catcher';

/** The groups of demos, in the order that a page lists them. */
export const DEMO_GROUPS = [
	'Showcase',
	'Compare with three.js',
	'Building scenes',
	'Lighting',
	'Light, materials and effects',
	'Motion and interaction',
	'Scale',
	'Testing and tools',
] as const;

/** The group that a demo belongs to. */
export type DemoGroup = (typeof DEMO_GROUPS)[number];

/**
 * One line of a demo's key help: the keys, or the pointer's action, and what they do. The page shows
 * each key as a key cap.
 */
export interface DemoControl {
	keys: readonly string[];
	does: string;
}

/** The keys that every showcase scene reads, from its camera and from the controls' help. */
const SHOWCASE_CONTROLS: readonly DemoControl[] = [
	{ keys: ['C'], does: 'Auto or Manual camera' },
	{ keys: ['W', 'A', 'S', 'D'], does: 'Pan the Manual camera' },
	{ keys: ['R', 'F'], does: 'Raise or lower it' },
	{ keys: ['H', 'Esc'], does: 'Open or close the controls' },
];

/**
 * Skyway's keys: in Manual the user drives the hover car, so W, A, S and D fly the car where the
 * other showcases pan their camera.
 */
const SKYWAY_CONTROLS: readonly DemoControl[] = [
	{ keys: ['C'], does: 'Auto camera, or drive' },
	{ keys: ['W', 'S'], does: 'Speed up or slow down' },
	{ keys: ['A', 'D'], does: 'Turn left or right' },
	{ keys: ['R', 'F'], does: 'Climb or sink' },
	{ keys: ['V'], does: 'View from behind or inside' },
	{ keys: ['H', 'Esc'], does: 'Open or close the controls' },
];

/** A demo in the examples folder. */
export interface Demo {
	/** The demo's folder, which holds its sketch.ts: lowercase words joined by dashes. */
	name: string;
	/** The group that a page lists the demo under. */
	group: DemoGroup;
	/** The address of the demo's sketch module. */
	sketch: URL;
	/**
	 * The demo's code under the examples folder, for a demo that is not one `<name>/sketch.ts`: a
	 * file, or a folder of several files that ends with a slash, such as `showcase/city/`.
	 */
	code?: string;
	/** The feature that the demo shows. */
	title: string;
	/** The scene that shows it, which a page shows after the title, such as "Drone swarm". */
	scene: string;
	/** What the demo shows. */
	summary: string;
	/**
	 * How the demo takes input of its own: the keys that it reads, or the pointer's part where it
	 * does more than turn the camera. A demo with neither leaves it out.
	 */
	controls?: readonly DemoControl[];
	/**
	 * The code of the demo's own action, where it has one that a touch screen can press, such as a
	 * gust. The page's touch controls show its button on a coarse pointer, and the control sends the
	 * same key that the keyboard sends.
	 */
	/** The sketch time, in seconds, that the demo's image test holds at. */
	hold: number;
	/**
	 * True for a demo whose camera is the showcases' cinematic one: its route, its Auto and Manual
	 * modes, and, unless `focus` is off, its double-click that takes the camera to a picked object.
	 */
	cinematic?: boolean;
	/**
	 * Whether a double press focuses the camera on a picked object. A scene whose user drives a
	 * vehicle leaves it off, since the camera belongs to the vehicle. The default is on.
	 */
	focus?: boolean;
	/** True for a demo that starts the engine in large-world mode. */
	largeWorld?: boolean;
	/**
	 * The lighting that the demo never uses, which `createEngine`'s `leaveOut` leaves out of its
	 * materials' shaders so that a phone compiles them sooner.
	 */
	leaveOut?: readonly DemoLeftOut[];
	/**
	 * True for a demo whose canvas is see-through over a page backdrop: `startDemo` starts the
	 * engine on a transparent canvas, puts a page-like backdrop behind the canvas, and puts the
	 * labels' layer there too. The sketch shows its page as a `'world'` label and sets no
	 * background, so the page shows where no object draws.
	 */
	backdrop?: boolean;
	/**
	 * False starts the engine on the 8-bit path, where a material with `toneMapped: false` keeps its
	 * color as the display shows it, as it does on the HDR path. The image test adds the page's
	 * switch that takes the same path.
	 */
	hdr?: boolean;
	/** True for a demo whose lamps and glints shine brighter than white on an HDR screen. */
	hdrDisplay?: boolean;
	/**
	 * True for a demo that starts the engine with moment transparency, which no preset turns on.
	 * The image test adds the page's switch that takes the same path.
	 */
	momentTransparency?: boolean;
	/**
	 * The anti-aliasing mode that the demo asks for on every preset. A demo asks for `msaa` where
	 * lines thinner than a pixel, small lights or small text carry its picture. FXAA breaks them.
	 */
	antialias?: 'msaa';
	/**
	 * The minimum frame rate that the engine picks the demo's preset for, as the `targetFps` option
	 * of `createEngine`. It never limits the rate. Without it the minimum is 60, which the showcase
	 * scenes keep.
	 */
	targetFps?: number;
	/**
	 * True for a demo whose mouse look wants the pointer lock: a click on the canvas asks the
	 * browser for it, and Esc gives the pointer back.
	 */
	pointerLock?: boolean;
	/**
	 * How long the demo's image test may take, in seconds, for a demo that loads large files or
	 * makes the room environment.
	 */
	timeoutSeconds?: number;
	/**
	 * Page switches that only the image test's SwiftShader runs add, for a demo whose full scene is
	 * too slow on a software GPU. The real GPU draws the demo without them.
	 */
	swiftShaderSwitches?: readonly string[];
	/**
	 * Why the demo loads files. A demo makes its meshes, textures, environments and grading tables
	 * in code, and loads files only when loading them is what it shows.
	 */
	assets?: string;
	/**
	 * Choices that the page offers as buttons, such as a time of day. The page sends each pick to the
	 * sketch as a message named by the choice, with the option's text as its value.
	 */
	choices?: readonly DemoChoice[];
	/**
	 * True for a demo whose page takes the input itself, as a game's page does whose simulation a
	 * server replays. `startDemo` then starts the engine with `input: false`, and on a live page it
	 * starts the demo's page part, `examples/<name>/page.ts`. A held frame draws the sketch alone.
	 */
	pagePart?: boolean;
	/**
	 * True for a demo whose sketch plays sound with `@null3d/sound`. On a live page, `startDemo`
	 * starts the sound and adds a speaker button over the canvas's top right corner that turns it
	 * off or on. Local storage keeps that choice for every demo.
	 */
	sound?: boolean;
}

/** A choice that a page offers for a demo: one button for each option. */
export interface DemoChoice {
	/** The name of the message that the page sends to the sketch. */
	name: string;
	/** The choice's label, such as "Time of day". */
	label: string;
	/**
	 * The options, as the buttons show them. The first is the sketch's own at its start, unless the
	 * page's start data names another.
	 */
	options: readonly string[];
	/** The sketch's own option at its start for a visitor who asks for less motion. */
	reducedMotion?: string;
}

/** The demo's sketch module, from the examples folder. */
export const sketchPath = (demo: Demo) =>
	demo.code?.endsWith('/') ? `${demo.code}sketch.ts` : `${demo.name}/sketch.ts`;

export const DEMOS: readonly Demo[] = [
	{
		name: 'creek',
		group: 'Showcase',
		sketch: new URL('./showcase/creek/sketch.ts', import.meta.url),
		code: 'showcase/creek/',
		title: 'Creek',
		scene: 'A garden on a cliff above a sea of cloud',
		summary:
			'A clear creek crosses the top of a round cliff from rim to rim, fed by a spring pool, over a cobbled bed that shows through the water, and leaves over both rims in white falls. Mossy stones line its banks. Stone steps climb from the creek through a roofed gate between stone lanterns to a bronze Buddha on a terrace, above raked gravel and moss islands. Dark walls of pillars and ledges run down into the cloud, which billows and drifts in the light of the time of day.',
		assets:
			'Shows how a statue, a gate with its roof dragons, lanterns, boulders, cloud-pruned pines, ferns and hostas load from optimized glTF models, made from generated meshes and finished by script in Blender, each with levels of detail, and how the loops of the creek, the falls, the wind and the leaves load once the speaker button starts the sound.',
		controls: SHOWCASE_CONTROLS,
		sound: true,
		hold: 0.5,
		cinematic: true,
		// Its water mirrors the sky in a pass of its own. Every control and preset keeps to the sun, the
		// sky's light, the environment, the lanterns' lamps, a grid of light probes and the light that
		// the screen shows.
		leaveOut: ['area_lights', 'screen_reflections', 'shadow_catcher'],
		// A software GPU draws the scene with its bloom, its water and its models, which takes it
		// well past a minute on a loaded runner, past three on an emulated Firefox GPU, and past five
		// while the machine runs other work.
		timeoutSeconds: 600,
	},
	{
		name: 'island',
		group: 'Showcase',
		sketch: new URL('./showcase/island/sketch.ts', import.meta.url),
		code: 'showcase/island/',
		title: 'Island',
		scene: 'A Mediterranean town on a hilly island in the open sea',
		summary:
			'A hilly island alone in the sea on a summer morning, with forests of cypress, umbrella pine, olive and holm oak, oleanders along its lanes, a long beach, a golf course on its headland and a harbour town. Turn around the whole island, or zoom down to any place on it.',
		assets:
			'Shows how thousands of trees load from optimized glTF models built by script in Blender, with levels of detail and far cards, and how the loops of the sea, the surf, the wind, the leaves, the cars and the bus load once the speaker button starts the sound.',
		momentTransparency: true,
		controls: SHOWCASE_CONTROLS,
		sound: true,
		hold: 0.5,
		cinematic: true,
		// Every mood and preset keeps to the sun, the sky's light, the environment, the lamps' points of
		// light, the grid of bounced light and the light that the screen shows.
		leaveOut: ['area_lights', 'screen_reflections', 'shadow_catcher'],
		// A software GPU builds the pipelines of the town, the trees and the water, and draws the
		// island's first frame slowly while the heavy shards share a runner. The figure leaves room
		// for that load.
		timeoutSeconds: 600,
	},
	{
		name: 'skyway',
		group: 'Showcase',
		sketch: new URL('./showcase/skyway/sketch.ts', import.meta.url),
		code: 'showcase/skyway/',
		title: 'Skyway',
		scene: 'A rainy megacity from a hover car',
		summary:
			'Fly a hover car through a rainy night city: thousands of hover cars streaming along sky lanes stacked at many heights, towers whose windows light room by room, glowing shop fronts and signs, wet streets that mirror the light, and a hero car whose panels read the flight. It leads the camera under the rain, or the user drives it, from behind or from its seat.',
		assets:
			'Shows how the sounds of the hover cars, the rain, the thunder and the city load once the speaker button starts the sound; the city itself is made in code.',
		controls: SKYWAY_CONTROLS,
		sound: true,
		hold: 1,
		cinematic: true,
		focus: false,
		hdrDisplay: true,
		// Every light of the city is a point or a spot light, and its glowing signs light nothing.
		leaveOut: ['area_lights', 'probes', 'shadow_catcher'],
		timeoutSeconds: 300,
	},
	{
		name: 'generators',
		group: 'Building scenes',
		sketch: new URL('./generators/sketch.ts', import.meta.url),
		title: 'Geometry generators',
		scene: 'Shape gallery',
		summary:
			'The nine shapes that geometry makes, from a box to a ring, with the parameters of three.js geometry classes, in metal, plastic and a tile texture made in code.',
		hold: 1,
		timeoutSeconds: 60,
	},
	{
		name: 'mesh-arrays',
		group: 'Building scenes',
		sketch: new URL('./mesh-arrays/sketch.ts', import.meta.url),
		title: 'Meshes from arrays',
		scene: 'Crystal island',
		summary:
			'An island and a crystal made with geometry.fromArrays. The engine computes their normals: smooth where triangles share vertices, and hard edges where they do not. Each vertex of the island has a color of its own, and a reflection pass mirrors the island in the water.',
		hold: 1,
		timeoutSeconds: 120,
	},
	{
		name: 'extra-shapes',
		group: 'Building scenes',
		sketch: new URL('./extra-shapes/sketch.ts', import.meta.url),
		title: 'Extra shapes',
		scene: 'Mirror floor at dusk',
		summary:
			'A torus knot, polyhedra, a lathe, an extruded star, a tube and a flat heart from @null3d/geometry, with the parameters of three.js geometry classes, in glass that separates the light into colors, metals and glazed clay over a polished stone floor.',
		hold: 1,
		timeoutSeconds: 120,
	},
	{
		name: 'vertex-updates',
		group: 'Building scenes',
		sketch: new URL('./vertex-updates/sketch.ts', import.meta.url),
		title: 'Vertex updates',
		scene: 'Pool at golden hour',
		summary:
			"A glowing float leaves rings on a pool. Each frame the sketch rewrites the water's positions and normals and passes them to mesh.updateVertices, which allocates nothing.",
		hold: 2.5,
		timeoutSeconds: 60,
	},
	{
		name: 'objects',
		group: 'Building scenes',
		sketch: new URL('./objects/sketch.ts', import.meta.url),
		title: 'Objects and parents',
		scene: 'Turntable stage',
		summary:
			'Crates of six materials ride a turntable on a studio stage and step off in turn. setParent with keepWorld moves each crate between the table and the stage without moving it in the world. The Look button draws the whole stage in one material, and every crate keeps its shape and its place.',
		hold: 2.5,
		timeoutSeconds: 60,
		choices: [{ name: 'look', label: 'Look', options: ['Materials', 'One material'] }],
	},
	{
		name: 'layers',
		group: 'Building scenes',
		sketch: new URL('./layers/sketch.ts', import.meta.url),
		title: 'Render layers',
		scene: 'Cottage street',
		summary:
			'A street of brick cottages in the late afternoon sun, with roofs and map pins on layers of their own. Every 2 seconds the camera draws another set of layers.',
		hold: 5,
		timeoutSeconds: 60,
	},
	{
		name: 'vegetation-wind',
		group: 'Building scenes',
		sketch: new URL('./vegetation-wind/sketch.ts', import.meta.url),
		code: 'vegetation-wind/',
		title: 'Plants in wind',
		scene: 'A grove in a breeze',
		summary:
			"A grove of oaks, birches and beeches, with shrubs, ferns, flowers and clumps of grass at its feet, swaying in the wind add-on's field with the sun behind the leaves. Each plant's material reads the air at its root, so trunks stay firm while crowns, fronds and blades bend and flutter. In Gusts, long gusts blow hard for a few seconds, each from its own direction: the grove leans with them and springs back past rest as they calm. Sway gives a breeze that rises and falls while it turns. Set the wind's strength and its bearing on the sliders. The Hold button stops the air, so a still frame can be compared with a moving one.",
		assets:
			"The grove grows from the Creek's trees, whose vertices carry how each branch and leaf bends.",
		controls: [],
		antialias: 'msaa',
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 2,
		// The grove's crowns and grass take CI's software GPU between two minutes and a little over five
		// to draw and capture on WebGL2, by the machine, so the wait takes the 600 s ceiling that the
		// forest uses.
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 600,
	},
	{
		name: 'rooftop',
		group: 'Building scenes',
		sketch: new URL('./rooftop/sketch.ts', import.meta.url),
		code: 'rooftop/',
		title: 'Cloth',
		scene: 'Washing on a rooftop',
		summary:
			"A terrace above an old town at the end of the day. Sheets and towels hang on two lines with the low sun behind them, so the light comes through the cloth and the shadows of the posts and the other sheets move across it. An awning shades the door, a flag with a golden palm streams from its pole, and bunting runs between them. The cloth add-on makes every piece with one call. It solves the pieces near the camera on the engine's job workers and bends the ones far away in the vertex shader. The rest of the place is made in code.",
		controls: [{ keys: ['G'], does: 'Send a gust across the washing' }],
		hold: 3,
		timeoutSeconds: 180,
	},
	{
		name: 'environment',
		group: 'Lighting',
		sketch: new URL('./environment/sketch.ts', import.meta.url),
		title: 'Environment light',
		scene: 'Sphere gallery',
		summary:
			'Plastic and metal spheres, from rough to smooth, over a polished floor that reflects them, lit only by an environment. Every 4 seconds it changes: a sunset from an HDR file, a studio from an EXR file, the light of the generated sky, then a dusk sky that the sketch computes from pixels.',
		assets:
			'Shows how environment maps load from Radiance HDR and OpenEXR files, and how one is made from pixels that the sketch computes.',
		hold: 1,
		timeoutSeconds: 60,
	},
	{
		name: 'translucency',
		group: 'Lighting',
		sketch: new URL('./translucency/sketch.ts', import.meta.url),
		code: 'translucency/',
		title: 'Light through leaves',
		scene: 'Garden at golden hour',
		summary:
			'Broad leaves and coral petals let the low sun behind them through, with the shade of the leaves in front and darker veins, and the shadows they cast take the colors of the light that passes them. A paper lantern glows from the lamp inside it. Ferns, mossy stones and a birch wood stand round them. The pointer carries the lantern.',
		assets:
			"The leaves and the lantern are made in code; the garden round them is the Creek's ground and plants.",
		leaveOut: ['area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 2,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'subsurface',
		group: 'Lighting',
		sketch: new URL('./subsurface/sketch.ts', import.meta.url),
		code: 'subsurface/',
		title: 'Light under the surface',
		scene: 'Wax, jade and soap by candlelight',
		summary:
			'Light spreads under the surface of wax candles, a jade knot and a soap egg, redder the further it goes, so their shadows and edges glow soft while their highlights stay sharp, on the High and Ultra presets. The pointer carries the tea light.',
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'reflection-probes',
		group: 'Lighting',
		sketch: new URL('./reflection-probes/sketch.ts', import.meta.url),
		code: 'reflection-probes/',
		title: 'Reflection probes',
		scene: 'Two-room gallery',
		summary:
			"A warm room and a cool room over one polished stone floor, each with a reflection probe, so the floor reflects its own room where the walls stand. A chrome ball and a gold ring drift through the doorway and take each room's light in turn.",
		controls: [{ keys: ['B'], does: "The probes' box projection on or off" }],
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'time-of-day',
		group: 'Lighting',
		sketch: new URL('./time-of-day/sketch.ts', import.meta.url),
		code: 'time-of-day/',
		title: 'Time of day',
		scene: 'Lighthouse point',
		summary:
			"A day passes over a lighthouse on a rock in the sea in 40 seconds. timeOfDay gives each hour's sky, sun or moon, fog and exposure, and the sky's light follows the sun over the waves, the cliffs and the pines. At dusk the windows light up and the lighthouse beams sweep the sea. The Time of day panel runs the day in Auto or holds the hour that its dial sets in Manual.",
		assets:
			"The rock wears the Creek's scans and the Island's trees, so each hour shows on real surfaces.",
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 6,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'atmosphere',
		group: 'Lighting',
		sketch: new URL('./atmosphere/sketch.ts', import.meta.url),
		code: 'atmosphere/',
		title: 'Atmosphere',
		scene: 'Valley of ridges',
		summary:
			"A day passes over a valley in a minute, under the physical sky. The air turns the sky gold and rose at sunset and hazes each ridge by its distance. At night the moon lights the air and the stars come out. Pines made in code at four levels of detail stand in groves on the valley floor, and sway in the wind add-on's field. The Time of day panel runs the day in Auto or holds the hour that its dial sets in Manual.",
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 2,
		// The held frame builds 40 pipelines, and the physical sky's clouds draw through them, so a
		// software GPU's capture of the frame runs past a minute on a runner with few cores. The
		// budget allows three minutes, as the valley scenes do for the same reason.
		timeoutSeconds: 180,
	},
	{
		name: 'contact-shadows',
		group: 'Lighting',
		sketch: new URL('./contact-shadows/sketch.ts', import.meta.url),
		code: 'contact-shadows/',
		title: 'Contact shadows',
		scene: 'Stone garden',
		summary:
			'A stone garden in the low evening sun, made in code: raked sand, mossy granite rocks, 640 pebbles and moss clumps in one batch, tufts of grass and pines that sway in the wind, a stone lantern, and a plaster wall with bamboo beyond it. Contact shadows give each pebble, blade and stone the dark line where it meets the sand, which the shadow map is too coarse to hold. Every 3 seconds they turn off and on again.',
		controls: [{ keys: ['Move', 'Tap'], does: 'Swing the sun around the garden' }],
		hold: 1,
		// The garden draws 640 pebbles' contact shadows in one batch, and a software GPU needs past a
		// minute for its held frame: three drawings on this machine ran past seventy seconds at loads
		// from six to thirty-seven. The budget is what failed, not the scene.
		timeoutSeconds: 180,
	},
	{
		name: 'hero-shadow',
		group: 'Lighting',
		sketch: new URL('./hero-shadow/sketch.ts', import.meta.url),
		code: 'hero-shadow/',
		title: 'Hero shadow',
		scene: 'Car on the sand',
		summary:
			"A small car drives round a sandy yard in the low evening sun, past a ruined wall, boulders and olive trees. The sun's cascades hold their long shadows at a few centimeters per texel, while the car gets a shadow map of its own, fitted tightly to it, several times finer. The preset chooses the tile size, and a page may name one. Every 3 seconds the car's hero shadow turns off and on again, so the difference shows. The tires press tracks into the sand.",
		assets:
			"The sand yard wears the Island's scans and its olive trees. The car is made in code, with the thin parts that a coarse shadow loses.",
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		// The software GPU draws Medium without MSAA here, whose hero tile is 2,048 texels, so the
		// demo's picture differs from the Low picture of the 1,024-tile test (D-592).
		swiftShaderSwitches: ['preset=medium', 'antialias=preset'],
		timeoutSeconds: 60,
	},
	{
		name: 'bounce-light',
		group: 'Lighting',
		sketch: new URL('./bounce-light/sketch.ts', import.meta.url),
		code: 'bounce-light/',
		title: 'Screen-space bounce light',
		scene: 'Red and green room',
		summary:
			"One bounce of indirect light in a plastered room with a bright red wall at the left and a bright green one at the right. Each wall's light lands on the stone floor, the back wall, the furniture and two white spheres, which the environment's uniform light cannot show. Every few seconds the bounce turns off and on again, and B takes it over so you can switch it yourself.",
		assets:
			"The room wears the Island's plaster and paving, and its table, chairs and pots take the bounced colors.",
		controls: [
			{
				keys: ['B'],
				does: 'The bounce light on or off, which takes over from the automatic cycle',
			},
		],
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		timeoutSeconds: 60,
	},
	{
		name: 'baked-light',
		group: 'Lighting',
		sketch: new URL('./baked-light/sketch.ts', import.meta.url),
		code: 'baked-light/',
		title: 'Baked light',
		scene: 'A room in the sun',
		summary:
			"A plaster room with an oak floor, lit by light maps that the sketch bakes at its start: the sun through the window, the sky, and the sunlight that the floor throws back. A brass vase and a steel ball take no light map, so they show the room through a reflection probe. The room's own surfaces take the probe's gloss but not its diffuse light. The Baked light button swaps the light map of the model's materials in place, for a day bake, an evening bake or none. The engine's count of materials in use stays the same with each bake.",
		assets:
			"Shows how a game reads a loaded model's materials and gives them light maps. The sketch makes the model in code and loads it from an address in memory.",
		choices: [{ name: 'light', label: 'Baked light', options: ['Day', 'Evening', 'Off'] }],
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'light-grid',
		group: 'Lighting',
		sketch: new URL('./light-grid/sketch.ts', import.meta.url),
		code: 'light-grid/',
		title: 'Light grid',
		scene: 'Courtyard with an arcade',
		summary:
			'A courtyard whose sunlit clay floor lights the hall behind its arches. The sketch bakes a grid of light probes from the scene once, at its start, and the shade then follows the sun from the morning to the afternoon with no new bake. The Light grid button turns the grid off, and the hall falls back to the even light of an open sky.',
		assets:
			"The walls, the floor and the furniture wear the Island's scans, so the light falls on real surfaces.",
		controls: [{ keys: ['G'], does: 'Light grid on or off' }],
		choices: [{ name: 'grid', label: 'Light grid', options: ['On', 'Off'] }],
		leaveOut: ['local_lights', 'area_lights', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		// The software GPU draws the courtyard and the probe grid at Low, within the picture tests' wait.
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'real-light',
		group: 'Lighting',
		sketch: new URL('./real-light/sketch.ts', import.meta.url),
		code: 'real-light/',
		title: 'Light in real units',
		scene: 'One lamp from dusk to noon',
		summary:
			'A stone porch at dusk, at night and at noon, with the sun and the sky in lux, a lamp of 800 lumens on the wall, and the exposure value that suits each hour. The lamp never changes: it lights the table at night, and at noon the sun outshines it. The Exposure button leaves the camera at its noon setting, which shows why a night needs another one.',
		assets:
			"The house, the furniture and the trees wear the Island's scans and models, so the light falls on real surfaces.",
		choices: [
			{ name: 'moment', label: 'Moment', options: ['Dusk', 'Night', 'Noon'] },
			{ name: 'exposure', label: 'Exposure', options: ['Suits the light', 'Noon setting'] },
		],
		leaveOut: ['area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'auto-exposure',
		group: 'Lighting',
		sketch: new URL('./auto-exposure/sketch.ts', import.meta.url),
		code: 'auto-exposure/',
		title: 'Automatic exposure',
		scene: 'Courtyard and hall',
		summary:
			'A walk from a sunny courtyard into a dark stone hall and back. The hall starts almost black, then the eye opens and its lamps and golden sphere come out of the dark. Turned toward the door, the courtyard blazes white until the eye closes again, faster, as eyes do.',
		controls: [{ keys: ['E'], does: "The eye's adaptation on or off" }],
		hold: 6,
	},
	{
		name: 'light-shafts',
		group: 'Lighting',
		sketch: new URL('./light-shafts/sketch.ts', import.meta.url),
		code: 'light-shafts/',
		title: 'Light shafts and lit fog',
		scene: 'Beech wood in the mist',
		summary:
			"A path through an old beech wood in evening mist. The volumetric fog takes the light of the low sun between the trunks, so rays fall through the gaps and the trunks' shadows cut dark lanes, and two boxes of local mist thicken the air along the path and drift through the rays. Roots, ferns and mossy stones stand in the shade between them, and the wood sways in the wind add-on's field.",
		assets:
			"The wood grows from the Creek's scanned ground, trees and ferns, so the rays fall between real trunks.",
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 2,
		// The software GPU compiles the wood's swaying materials and draws the fog slowly: Medium
		// without MSAA keeps the volumetric fog and the mist boxes, with FXAA (D-592).
		swiftShaderSwitches: ['preset=medium', 'antialias=preset'],
		timeoutSeconds: 300,
	},
	{
		name: 'area-lights',
		group: 'Lighting',
		sketch: new URL('./area-lights/sketch.ts', import.meta.url),
		code: 'area-lights/',
		title: 'Area lights',
		scene: 'Neon street after rain',
		summary:
			"Shop windows are rectangle lights and a neon sign is made of tube lights. The wet street shows each light's whole shape, stretched toward the camera, where a point light would leave a dot, and mirrors the glowing sign and windows through screen-space reflections.",
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'spot-cookies',
		group: 'Lighting',
		sketch: new URL('./spot-cookies/sketch.ts', import.meta.url),
		code: 'spot-cookies/',
		title: 'Spot-light cookies',
		scene: 'Stained glass in a dark hall',
		summary:
			'Two spot lights throw pictures over their cones: a rose window of stained glass whose lead lines stay fine at 512 texels a side, and a lit window frame across the floor. Each picture wraps over the plinths and spheres in its beam, and the haze catches the light in the air.',
		hold: 1,
		timeoutSeconds: 90,
	},
	{
		name: 'showroom',
		group: 'Light, materials and effects',
		sketch: new URL('./showroom/sketch.ts', import.meta.url),
		code: 'showroom/',
		title: 'Showroom to street',
		scene: 'Car configurator',
		summary:
			'A new car under softbox area lights on a mirror floor in a dark studio, with a tablet beside it. A tap on the tablet changes the paint, the wheels, the trim or the lights, and the car takes the change at once. The car turns on the spot, then drives out through the opening into a short wet street, where the lamps and the neon signs streak down the asphalt and the lit fog catches their light.',
		controls: [{ keys: ['Click'], does: 'change the car on the tablet' }],
		antialias: 'msaa',
		hold: 1,
		cinematic: true,
		timeoutSeconds: 300,
	},
	{
		name: 'aurora',
		group: 'Light, materials and effects',
		sketch: new URL('./aurora/sketch.ts', import.meta.url),
		title: 'Aurora',
		scene: 'A frozen lake at night',
		summary:
			"Curtains of green and violet light over a still night, drawn by the aurora example add-on through the sky-layer hook: one WGSL function over the core sky, under the moon and the stars, with the sky's thin clouds hiding it where they thicken. The pines stand dark against the light, and the frozen lake mirrors them.",
		hold: 1.5,
		timeoutSeconds: 60,
	},
	{
		name: 'canvas-screen',
		group: 'Light, materials and effects',
		sketch: new URL('./canvas-screen/sketch.ts', import.meta.url),
		code: 'canvas-screen/',
		title: 'Screens drawn on a canvas',
		scene: 'Reactor control room',
		summary:
			'Wall screens and a console panel that a sketch paints on OffscreenCanvas objects, each with its own refresh rate and uploading only the rectangle that changed. The LCD look shows sub-pixels, a scan band and dead texels up close, a click turns a panel down or up with a boot glitch, and the reactor, shield and coolant readings rise and fall under a breathing lamp.',
		hold: 1,
		timeoutSeconds: 60,
	},
	{
		name: 'coat-and-sheen',
		group: 'Light, materials and effects',
		sketch: new URL('./coat-and-sheen/sketch.ts', import.meta.url),
		code: 'coat-and-sheen/',
		title: 'Clear coat and sheen',
		scene: 'Rainy showroom',
		summary:
			"A car built in code, its candy red paint with glinting metal flakes and door seams under a mirror-smooth clear coat, and carbon fibre trim whose tows shine along their length, on a varnished plinth. Rain falls on wet cobbles whose puddles are a clear coat with rain rings, and velvet glows at its edges with sheen. A tablet beside the plinth shows the car's fit on a screen that a tap cycles.",
		hold: 1,
		timeoutSeconds: 120,
	},
	{
		name: 'iridescence-and-anisotropy',
		group: 'Light, materials and effects',
		sketch: new URL('./iridescence-and-anisotropy/sketch.ts', import.meta.url),
		code: 'iridescence-and-anisotropy/',
		title: 'Iridescence and anisotropy',
		scene: "Jeweller's bench at night",
		summary:
			'A jewel beetle turns on a plinth of brushed metal: its shell is a thin film whose colors run in rings over the wing cases, and the plinth stretches each highlight across its grain. Soap bubbles drift above it, each with a film of its own, over an oil slick that swirls a slower spectrum.',
		hold: 2,
		timeoutSeconds: 120,
	},
	{
		name: 'property-animation',
		group: 'Light, materials and effects',
		sketch: new URL('./property-animation/sketch.ts', import.meta.url),
		title: 'Animated values',
		scene: 'Neon plinths',
		summary:
			'One value of a lamp, of a material and of a camera, each moved by keyframes that scene.animateProperty plays: the lamp breathes, the plinths cycle through the spectrum, and the lens widens and narrows. A glTF file moves the same kinds of value with KHR_animation_pointer.',
		hold: 2.2,
		timeoutSeconds: 60,
	},
	{
		name: 'shader-inputs',
		group: 'Light, materials and effects',
		sketch: new URL('./shader-inputs/sketch.ts', import.meta.url),
		code: 'shader-inputs/',
		title: 'Custom shader inputs',
		scene: 'Crystal spiral',
		summary:
			"900 crystals in one batch take their color and their place in a wave from their row, which a custom material reads as input.instance. Three stones share one material, whose bands follow each stone's own axis through object.worldMatrix, and the picked stone lights up by object.id.",
		hold: 1,
		timeoutSeconds: 120,
	},
	{
		name: 'water',
		group: 'Light, materials and effects',
		sketch: new URL('./water/sketch.ts', import.meta.url),
		code: 'water/',
		title: 'Water',
		scene: 'River into a lake',
		summary:
			'A clear river winds down a wooded valley into a lake, drawn by @null3d/water from one description of both bodies. Waves and ripples follow the current, caustics play over the gravel, boulders trail foam, reeds and trees mirror in the surface, and the shore fades where the bed rises to meet it. The camera drifts down the river, dives under the lake, where the add-on tints, bends and lights the view from below, and circles the valley back to its start.',
		assets:
			"The banks wear the Creek's scanned ground and carry its trees and plants, so the water mirrors a real place.",
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		// The software GPU draws the valley's water, sky and shadows past Chrome's GPU time limit
		// in full: its WebGL2 context was lost at High (run 53030001239). Low draws the analytic sky
		// and FXAA, as the ocean demo draws on SwiftShader (D-587).
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 180,
	},
	{
		name: 'ocean',
		group: 'Light, materials and effects',
		sketch: new URL('./ocean/sketch.ts', import.meta.url),
		code: 'ocean/',
		title: 'Ocean',
		scene: 'A boat on the evening sea',
		summary:
			"A wooden sailing boat rides an open sea drawn by @null3d/water from three bands of wave spectra. Compute passes transform each band's tile of sea from its spectrum every frame, and one material reads all three at their own scales. The boat floats on the same heights, which the sketch reads with heightAt. Foam breaks on the crests, the sky and the sails mirror in the water, and the low sun shines green through the tops of the waves.",
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		timeoutSeconds: 180,
	},
	{
		name: 'weighted-transparency',
		group: 'Light, materials and effects',
		sketch: new URL('./weighted-transparency/sketch.ts', import.meta.url),
		code: 'weighted-transparency/',
		title: 'Weighted transparency',
		scene: 'Glass pavilion',
		summary:
			"Eight panes of stained glass that cross each other, and 600 puffs of smoke from a brazier, blend in any order with the weighted blending, as three.js's OITPassNode blends them. Sorting by object cannot order them, so with normal blending they pop as the camera turns.",
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'relief',
		group: 'Light, materials and effects',
		sketch: new URL('./relief/sketch.ts', import.meta.url),
		code: 'relief/',
		title: 'Relief maps',
		scene: 'Hillside at sundown',
		summary:
			'Hills and cut boulders whose vertices move by displacement maps made in code, so their outlines and shadows follow the relief, and their light follows its slopes. A brick wall steps down the slope: parallax gives its flat faces the depth of their bricks, and bump maps give its cap stones their grain. A geodesic frame drawn as a wireframe casts a shadow of lines. Grass, ferns and trees grow round them.',
		assets: "The reliefs are made in code; the plants that grow round them are the Creek's.",
		controls: [{ keys: ['P'], does: 'Parallax on or off' }],
		choices: [{ name: 'parallax', label: 'Parallax', options: ['On', 'Off'] }],
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		swiftShaderSwitches: ['preset=low', 'choice=parallax:On'],
		timeoutSeconds: 60,
	},
	{
		name: 'multiple-views',
		group: 'Light, materials and effects',
		sketch: new URL('./multiple-views/sketch.ts', import.meta.url),
		title: 'Multiple views',
		scene: 'Courtyard on two cameras',
		summary:
			"One scene drawn from two cameras in the same frame: a high, wide camera and a low one among a ring of standing stones, split across the canvas. Each view culls the scene and draws it for its own rectangle, at that rectangle's shape. The layout switches to a picture in picture, with the wide camera over the canvas and the low one in an inset.",
		controls: [{ keys: ['V'], does: 'Split view or inset' }],
		choices: [{ name: 'layout', label: 'Layout', options: ['Split', 'Inset'] }],
		hold: 1,
		timeoutSeconds: 60,
	},
	{
		name: 'decals',
		group: 'Light, materials and effects',
		sketch: new URL('./decals/sketch.ts', import.meta.url),
		code: 'decals/',
		title: 'Projected decals',
		scene: 'Evening street',
		summary:
			'Road paint, a zebra crossing, puddles, cracks, moss, mud and a scorch mark on a street at dusk, with bare bricks, posters, graffiti, damp stains that gloss the walls and grime on the house fronts, each a box that projects its maps onto the surfaces inside it, lit by the low sun and the street lamps with their soft shadows. A walker on a layer of its own crosses the puddles clean.',
		assets:
			"The marks are made in code; the road and the walls under them wear the Island's scans.",
		leaveOut: ['area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 2,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'sea-of-cloud',
		group: 'Light, materials and effects',
		sketch: new URL('./sea-of-cloud/sketch.ts', import.meta.url),
		code: 'sea-of-cloud/',
		title: 'Volumetric clouds',
		scene: 'Sunset timelapse',
		summary:
			"A large cumulus fills the view as an evening runs as a timelapse over a sea of cloud, through sunset and into the moonlit night. The camera stands above the sea, looking a little above the horizon, and the physical sky reddens it. A dark, lumpy deck runs along the base of the view and cumulus towers climb from it. At night the view rises above the cloud tops and looks down on the faces that the moon lights. The wind carries the clouds across the view while the towers grow, stand and fade; at still, the clouds keep the shapes they have. The time of day runs by itself or holds at the hour the panel sets, and the timelapse plays or pauses. The panel sets the hour, the timelapse's speed from x1 to x300, the camera's height, the clouds' speed, cover, growth and size, and the haze.",
		hold: 2,
		// The held frame marches clouds that fill the view on every preset, and the capture draws
		// that frame twice. On SwiftShader the image test marches fewer steps, through the page's
		// cloudSteps switch, so its capture keeps under the software GPU's time limit.
		swiftShaderSwitches: ['preset=low', 'cloudSteps=16'],
		timeoutSeconds: 300,
	},
	{
		name: 'camera-lens',
		group: 'Light, materials and effects',
		sketch: new URL('./camera-lens/sketch.ts', import.meta.url),
		title: 'Depth of field and focal length',
		scene: 'Chess endgame',
		summary:
			'A low shot across a chess board. The focus racks from a near pawn to the far king, and a dolly zoom takes the lens from 35 to 85 mm, so the string lights behind swell into wide discs of light. The shifted framing moves the board to one side with a lens shift, and keeps its perspective.',
		controls: [{ keys: ['L'], does: 'Lens shift on or off' }],
		choices: [{ name: 'framing', label: 'Framing', options: ['Centered', 'Shifted'] }],
		hold: 3,
		timeoutSeconds: 60,
	},
	{
		name: 'motion-blur',
		group: 'Light, materials and effects',
		sketch: new URL('./motion-blur/sketch.ts', import.meta.url),
		title: 'Motion blur',
		scene: 'Chair swing at a fair',
		summary:
			"A chair swing turns fast at a fair at dusk. The bulbs on its rim draw arcs of light and the riders streak past, while the lamp post and the ticket booth in front stay sharp. The Shutter choice sets how long the camera's shutter stays open, from a crisp 1/120 s to long arcs at 1/15 s. The blur starts off for a visitor who asks for less motion.",
		choices: [
			{
				name: 'shutter',
				label: 'Shutter',
				options: ['1/30 s', '1/15 s', '1/60 s', '1/120 s', 'Off'],
				reducedMotion: 'Off',
			},
		],
		hold: 3,
		timeoutSeconds: 60,
	},
	{
		name: 'wet-street',
		group: 'Light, materials and effects',
		sketch: new URL('./wet-street/sketch.ts', import.meta.url),
		code: 'wet-street/',
		title: 'Screen-space reflections',
		scene: 'Wet street at night',
		summary:
			'A street after the rain, whose puddles mirror the lit windows, the neon shop signs, the street lamps and a passing taxi, while the dry asphalt between them stays matte. Dark window panes, wet curbs and chrome bollards shine too.',
		hold: 3,
		timeoutSeconds: 60,
	},
	{
		name: 'depth-only',
		group: 'Light, materials and effects',
		sketch: new URL('./depth-only/sketch.ts', import.meta.url),
		title: 'Depth-only holdout',
		scene: 'Glass over an embedded page',
		summary:
			'Glass panes float in front of an embedded page that sits below a see-through canvas, with a hall of glowing pylons behind it. A plane at the page writes depth and no color, so the hall never draws over the page while the glass still shows it through. An opaque plane there would hide the page.',
		backdrop: true,
		hold: 1,
		timeoutSeconds: 60,
	},
	{
		name: 'tone-mapped',
		group: 'Light, materials and effects',
		sketch: new URL('./tone-mapped/sketch.ts', import.meta.url),
		title: 'Tone mapping opt-out',
		scene: 'Display color chart',
		summary:
			"Two rows of the same seven bright colors on a display in a dark gallery. The top row keeps each color exactly as the display shows it, with toneMapped: false. The bottom row takes AgX's punchy curve, which darkens and desaturates it. The demo draws on the 8-bit path.",
		hdr: false,
		hold: 0.5,
		timeoutSeconds: 60,
	},
	{
		name: 'gltf-model',

		group: 'Light, materials and effects',
		sketch: new URL('./gltf-model/sketch.ts', import.meta.url),
		title: 'glTF models',
		scene: 'Studio turntable',
		summary:
			'The Khronos BoomBox, loaded with assets.loadGltf, on a turntable with a polished top in a dark studio, lit by a key light and the built-in room environment, with depth of field. Its base color, normal, occlusion, roughness, metalness and emissive maps all come from the file.',
		assets: "Shows how a glTF model's meshes, materials and texture maps load from a file.",
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'post-effects',
		group: 'Light, materials and effects',
		sketch: new URL('./post-effects/sketch.ts', import.meta.url),
		code: 'post-effects/',
		title: 'Post effects',
		scene: 'Neon alley',
		summary:
			'Crates in a neon alley at night, whose wet asphalt mirrors the light through screen-space reflections, with bloom, ambient occlusion, an outline, depth of field, a vignette, a light sharpening and a lens grade of color fringes, an anamorphic streak and grain. Every 3 seconds the color grade changes: none, warm, then cool, set from the grading controls of white balance, lift, gamma, gain, saturation and split toning.',
		hold: 4,
	},
	{
		name: 'sprites-lines',
		group: 'Light, materials and effects',
		sketch: new URL('./sprites-lines/sketch.ts', import.meta.url),
		title: 'Sprites and lines',
		scene: 'Spark fountain',
		summary:
			'A fountain of 2,000 glowing sparks in one sprite batch at nightfall, a neon helix of wide lines in world units, and dashes that run around the rim of a pool that reflects them all.',
		antialias: 'msaa',
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'rain',
		group: 'Light, materials and effects',
		sketch: new URL('./rain/sketch.ts', import.meta.url),
		title: 'Rain from a vertex count',
		scene: 'A night street in the rain',
		summary:
			'Fifty thousand rain streaks from one draw with a vertex count and no mesh data: the shader makes every streak from its instance index and the time, wraps the field in a box around the camera, and the frame uploads nothing. Below them the fronts are wet and the weather add-on rings puddles on the road where the drops land.',
		hold: 1.5,
		timeoutSeconds: 90,
	},
	{
		name: 'particles',
		group: 'Light, materials and effects',
		sketch: new URL('./particles/sketch.ts', import.meta.url),
		code: 'particles/',
		title: 'Particles',
		scene: 'Campfire glade',
		summary:
			'A campfire in an autumn glade at dusk: flames from a flipbook made in code, rising embers, thin smoke lit from below, and blinking fireflies. The GPU moves every particle, and the sketch writes only the births. Leaves fall from the birches, lie on the ground, gather against the stones of the fire, and lift again in a gust.',
		assets: "The fire burns in a real wood, from the Creek's birches, ferns and scanned ground.",
		leaveOut: ['area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 4,
		// Runs 52091367284 and 52129157875 timed out at 60 s after 242 presented frames
		// on SwiftShader, so the particles demo takes 5 minutes there.
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 300,
	},
	{
		name: 'heat-shimmer',
		group: 'Light, materials and effects',
		sketch: new URL('./heat-shimmer/sketch.ts', import.meta.url),
		title: 'Heat shimmer',
		scene: 'Sunlit square in hot air',
		summary:
			'Hot air bends the view over a sunlit square: checker paving, a tiled wall and warm roofs wave in visible ripples behind two boxes of heat, while the near paving and the red posts before the air keep their straight edges. S turns the shimmer off and on, and the strength choice makes the air gentle or hot.',
		controls: [{ keys: ['S'], does: 'Heat shimmer on or off' }],
		choices: [{ name: 'heat', label: 'Strength', options: ['Hot', 'Gentle'] }],
		hold: 1.5,
		timeoutSeconds: 60,
	},
	{
		name: 'security-camera',
		group: 'Light, materials and effects',
		sketch: new URL('./security-camera/sketch.ts', import.meta.url),
		code: 'security-camera/',
		title: 'Render to texture',
		scene: 'Security camera',
		summary:
			'At nightfall, a camera on a pole sweeps a wet yard behind a wall under a floodlight. A scene pass draws the camera view into a texture, and a monitor on the near side of the wall shows the robot that patrols there, as a night camera with scan lines and, up close, LCD stripes and dead cells.',
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'character',
		group: 'Motion and interaction',
		sketch: new URL('./character/sketch.ts', import.meta.url),
		code: 'character/',
		title: 'Animated characters',
		scene: 'Knight in the snow',
		summary:
			'The KayKit Knight walks a circle in the snowy yard of a small keep, at a speed that rises and falls. A blend mixes its idle, walk and run clips by speed, and an upper-body layer swings its sword every 4 seconds. Each step presses a print into the snow, which slowly fills again. Snow lies on the walls and the boulders, first in the hollows of their stones.',
		assets: 'Shows how a skinned character and its animation clips load from a glTF file.',
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 4.5,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'look-at',
		group: 'Motion and interaction',
		sketch: new URL('./look-at/sketch.ts', import.meta.url),
		title: 'Joint overrides',
		scene: 'Knights watch a wisp',
		summary:
			"Seven KayKit Knights stand in a ring in a castle courtyard at dusk and watch a wisp of light. Each plays its own idle clip, and a look-at turns its spine, chest and head toward the wisp on top of the clip, each joint within its limit. A second view in the canvas's corner shows one knight's face close up, where the turned head shows.",
		assets:
			'Shows joint overrides on a skinned character and its clips, which load from a glTF file.',
		hold: 3,
		timeoutSeconds: 60,
	},
	{
		name: 'input',
		group: 'Motion and interaction',
		sketch: new URL('./input/sketch.ts', import.meta.url),
		title: 'Input and actions',
		scene: 'Walking robot',
		summary:
			'An action map moves a small robot with the keyboard or a gamepad. Its legs and arms swing on joints as it walks, and the camera follows it.',
		controls: [
			{ keys: ['W', 'A', 'S', 'D'], does: 'Walk, or with the arrow keys' },
			{ keys: ['Space'], does: 'Jump' },
			{ keys: ['E'], does: 'Change the paint' },
			{ keys: ['Right stick'], does: 'Turn the camera, on a gamepad' },
		],
		hold: 0,
		timeoutSeconds: 60,
	},
	{
		name: 'walk-and-fly',
		group: 'Motion and interaction',
		sketch: new URL('./walk-and-fly/sketch.ts', import.meta.url),
		code: 'walk-and-fly/',
		title: 'First-person and fly controls',
		scene: 'Temple ruins',
		summary:
			'A walk through a ruined temple at golden hour, between fluted columns, mossy stone and braziers whose fires light the floor. First-person controls walk and look, the pointer lock turns the view with the mouse as in a game, and fly controls soar over the columns.',
		assets:
			"The temple wears the Island's scanned stone, and its olive trees and cypresses stand round it.",
		controls: [
			{ keys: ['W', 'A', 'S', 'D'], does: 'Walk' },
			{ keys: ['Drag'], does: 'Look' },
			{ keys: ['Click'], does: 'Lock the pointer, so the mouse looks' },
			{ keys: ['Space'], does: 'Switch to fly controls' },
			{ keys: ['R', 'F'], does: 'Rise or fall, when flying' },
			{ keys: ['Arrows'], does: 'Turn, when flying' },
			{ keys: ['Q', 'E'], does: 'Roll, when flying' },
		],
		leaveOut: ['area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 3,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
		pointerLock: true,
	},
	{
		name: 'morph-flowers',
		group: 'Motion and interaction',
		sketch: new URL('./morph-flowers/sketch.ts', import.meta.url),
		code: 'morph-flowers/',
		title: 'Morph targets',
		scene: 'Tulip bed',
		summary:
			'A bed of tulips made in code opens in a wave in the morning sun, in a garden with a mossy wall. Each head has one morph target that moves its petals, turns their normals and changes their color, and each tulip has a weight of its own.',
		assets:
			"The tulips are made in code; the garden round them wears the Creek's and the Island's scans and plants.",
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 3,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'css3d-labels',
		group: 'Motion and interaction',
		sketch: new URL('./css3d-labels/sketch.ts', import.meta.url),
		title: '3D labels',
		scene: 'Ring of monoliths',
		summary:
			'Nine monoliths stand in a ring that turns in a dark hall, each with an HTML card that turns and scales with it, and a title above the ring that always faces the camera. The cards are planes of the scene, so one leans away as its monolith passes and the title stays square to the view.',
		hold: 3.5,
		timeoutSeconds: 60,
	},
	{
		name: 'picking',
		group: 'Motion and interaction',
		sketch: new URL('./picking/sketch.ts', import.meta.url),
		code: 'picking/',
		title: 'Picking and labels',
		scene: 'Gallery plinth',
		summary:
			'Six polished pieces turn on pedestals on a plinth in a dark gallery under spotlights, each with an HTML label that follows it. The pointer lights up the piece under it, and a click outlines it and marks the point that the ray hit. A display on the wall beside them marks each click on its canvas where it lands, and uploads only the rectangles that changed.',
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'gizmos',
		group: 'Motion and interaction',
		sketch: new URL('./gizmos/sketch.ts', import.meta.url),
		title: 'Drag, rotate and scale gizmos',
		scene: 'Gallery plinth',
		summary:
			'Three pieces stand on a plinth in a dim gallery, and a click selects one. The handles turn a drag of the mouse or a finger into a move, a turn or a scale about the handle that it holds, and the buttons pick which. The handles draw over the scene and take the pointer first, so a drag of one never turns the view.',
		hold: 2,
		timeoutSeconds: 60,
		choices: [{ name: 'mode', label: 'Mode', options: ['Translate', 'Rotate', 'Scale'] }],
	},
	{
		name: 'sound',
		group: 'Motion and interaction',
		sketch: new URL('./sound/sketch.ts', import.meta.url),
		code: 'sound/',
		title: 'Positional sound',
		scene: 'Thunderstorm on the moor',
		summary:
			"Lightning strikes a dark moor every few seconds, and a click strikes where it lands. Each strike's thunder comes from where it struck, once sound could have crossed to the camera at 343 meters a second. So a far rumble comes seconds after its flash, quieter and duller, while a label counts the seconds. The rain fills both ears, and a brook past a ring of standing stones sounds from its nearest stretch as the camera circles.",
		assets:
			"Shows how the loops of the rain and the brook, and the thunder's two one-shots, load once the sound starts. The moor and its stones wear the Creek's scans.",
		controls: [{ keys: ['Click'], does: 'Strike the moor with lightning' }],
		sound: true,
		leaveOut: ['area_lights', 'environment', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'math',
		group: 'Motion and interaction',
		sketch: new URL('./math/sketch.ts', import.meta.url),
		title: 'Vector and quaternion math',
		scene: 'Drone swarm',
		summary:
			'A flock of 300 drones, each with its own light, chases a lamp over a landing pad at dusk, each at its own lag and speed. vec3 and quat helpers place, turn and bank each drone from the time, with no allocation.',
		hold: 8,
		timeoutSeconds: 60,
	},
	{
		name: 'replay',
		group: 'Motion and interaction',
		sketch: new URL('./replay/sketch.ts', import.meta.url),
		code: 'replay/',
		title: 'Deterministic simulation',
		scene: 'Orb hunt at dusk',
		summary:
			"A seeded simulation runs an orb hunt in a walled court at dusk: an orb counts when the view points at it from close by. The page takes the keys, the mouse and the pointer lock itself, and the engine takes no input. The simulation steps by ticks with null3D's maths entry and exact sines, and the sketch draws the camera that it computes. Replay steps the recorded input from the seed again and ends on the same picture.",
		controls: [
			{ keys: ['W', 'A', 'S', 'D'], does: 'Walk, or with the arrow keys' },
			{ keys: ['Click'], does: 'Lock the pointer, so the mouse looks' },
			{ keys: ['Drag'], does: 'Look, or with one finger' },
			{ keys: ['Two fingers'], does: 'Walk forward' },
			{ keys: ['Replay'], does: 'Run the recorded input again from the seed' },
		],
		hold: 2,
		timeoutSeconds: 60,
		pagePart: true,
	},
	{
		name: 'terrain',
		group: 'Scale',
		sketch: new URL('./terrain/sketch.ts', import.meta.url),
		code: 'terrain/',
		title: 'Terrain',
		scene: 'Mountain lake',
		summary:
			"A still lake in a 1.2 km valley from the terrain add-on. The ground near the camera draws at about a meter of detail and the far hills draw coarser blocks. Grass, gravel, rock and snow each carry a normal, a roughness and an occlusion beside their color, all made in code, and blend by a splat map filled from the height and the slope. The cliff maps its rock from the sides, wide patches vary the slopes, and the shore is dark where the water has soaked it. Grass, birches and boulders stand along the shore, and the clouds' shadows cross the hills.",
		assets: "The birches, the shrubs and the mossy boulders on the shore are the Creek's.",
		controls: [
			{ keys: ['Drag'], does: 'Turn the camera around its target' },
			{ keys: ['Right drag'], does: 'Move the camera over the land' },
			{ keys: ['Wheel'], does: 'Move the camera closer or farther' },
			{ keys: ['W', 'A', 'S', 'D'], does: 'Move the camera; with Shift, Control or Meta, turn it' },
			{ keys: ['R', 'F'], does: 'Raise or lower the camera' },
		],
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 1,
		// The software GPU draws the valley's terrain, sky and shadows past Chrome's GPU time limit
		// in full: its WebGL2 context was lost at High (run 53030001239). Low draws the analytic
		// sky and FXAA, as the ocean demo draws on SwiftShader (D-587).
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 180,
	},
	{
		name: 'splats',
		group: 'Scale',
		sketch: new URL('./splats/sketch.ts', import.meta.url),
		title: 'Gaussian splats',
		scene: 'Bolton Priory',
		summary:
			"Dok11's drone scan of Bolton Priory (CC BY 4.0), 1.7 million Gaussian splats that the splats add-on streams from 84 chunk files, nearest first. The preset's budget draws up to 800,000 of them: a far chunk draws its most covering splats, grown so they still cover its ground, and each splat shows its own color with no lighting. A survey drone made of meshes circles the ruins, and the splats and the meshes hide each other by depth.",
		assets: 'Shows how a scan streams in from its chunk files and draws within the budget.',
		hold: 1,
		timeoutSeconds: 120,
	},
	{
		name: 'shared-textures',
		group: 'Scale',
		sketch: new URL('./shared-textures/sketch.ts', import.meta.url),
		code: 'shared-textures/',
		title: 'Shared textures',
		scene: "Potter's three pots",
		summary:
			'One painted pot at three levels of detail, each level a GLB file that names one PNG picture file. Levels from the asset tool name KTX2 files, which share the same way. The three models hold one texture, so three levels cost the texture memory of one, and the labels give the figures. The Textures button gives each level its own address for the same picture, and the texture memory triples.',
		assets:
			'Shows how models that name one image file share one texture. The sketch makes the files in code and loads them from addresses in memory.',
		choices: [{ name: 'textures', label: 'Textures', options: ['Shared', 'One per pot'] }],
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'galaxy',
		group: 'Scale',
		sketch: new URL('./galaxy/sketch.ts', import.meta.url),
		title: 'Points',
		scene: 'Spiral galaxy',
		summary:
			'A spiral galaxy of 120,000 stars in one points batch, and 30,000 on phones. Each star is a soft point with a color of its own, the light adds up into a glowing core, and each ring of stars turns at its own speed, so the arms swirl.',
		hold: 4,
	},
	{
		name: 'instances',
		group: 'Scale',
		sketch: new URL('./instances/sketch.ts', import.meta.url),
		code: 'instances/',
		title: 'Instancing',
		scene: '100,000 columns',
		summary:
			'100,000 columns in one batch at golden hour, and 10,000 on phones, with 30,000 to 100,000 hover cars streaming along the sky lanes above them. The sketch writes the height of every column, and the traffic-lanes add-on moves the cars in the vertex shader, so a frame costs no work per car.',
		antialias: 'msaa',
		hold: 2,
		timeoutSeconds: 180,
	},
	{
		name: 'forest',
		group: 'Scale',
		sketch: new URL('./forest/sketch.ts', import.meta.url),
		code: 'forest/',
		title: 'Levels of detail',
		scene: 'Pine wood in the late afternoon',
		summary:
			'A wood of umbrella pines, holm oaks and cypresses over rolling hills in the late afternoon. Every tree is a model with up to seven levels of detail. It picks its own level in every frame by its size on the screen, and two levels share the pixels through a dither at a switch, so no tree pops. Past 190 m a tree is one card. The camera flies along a track between the trunks and up over the crowns. The hero pine beside the track keeps its detail by its own threshold bias, for comparison with the trees around it.',
		assets:
			"Shows levels of detail that a modeling tool made, on the Island's trees and the Creek's ground.",
		controls: [
			{ keys: ['B'], does: "The hero pine's own level-of-detail bias" },
			{ keys: ['L'], does: 'Levels of detail on or off' },
		],
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 2,
		// The 56,000 trees and the understory need more than 300 s to draw and capture on CI's
		// software GPU, so the wait takes the 600 s ceiling that the other large scenes use.
		// At High with MSAA the software GPU took 492 s in CI run 53083181915, too long for a shard
		// beside the other heavy tests. There it draws Medium without MSAA, as the ocean demo takes
		// Low: FXAA in place of four samples, no bounce light, WebGPU's GPU occlusion culling off,
		// contact shadows off on WebGPU and four steps on WebGL2, half the fog slices and half the
		// anisotropy, with the same 56,000 trees, their levels, the understory, the wind and the
		// sky (D-588).
		swiftShaderSwitches: ['preset=medium', 'antialias=preset'],
		timeoutSeconds: 600,
	},
	{
		name: 'impostors',
		group: 'Scale',
		sketch: new URL('./impostors/sketch.ts', import.meta.url),
		code: 'impostors/',
		title: 'Impostors',
		scene: 'Pine wood three ways',
		summary:
			"The same wood and afternoon as the levels of detail demo, seen from higher up. Every tree past 130 m is one card that shows the model's own baked pictures and takes the scene's sun, so it follows a moving sun as its model does. T sweeps the sun from morning to evening and back, so the sky turns and the far cards relight as the models do, and L draws the far band as models in place of the cards. The boulders are drawn three ways by distance: as instances near, as one merged mesh for each cell of ground in the middle, and far out as cards from pictures that the page bakes at its start.",
		assets:
			'Shows far cards from pictures that a build baked, beside the models that they stand for.',
		controls: [
			{
				keys: ['T'],
				does: 'Sweep the sun from morning to evening: far cards relight as models do',
			},
			{ keys: ['L'], does: 'The far band as meshes or impostor cards' },
		],
		leaveOut: ['local_lights', 'area_lights', 'probes', 'screen_reflections', 'shadow_catcher'],
		hold: 3,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 120,
	},
	{
		name: 'far-from-origin',
		group: 'Scale',
		sketch: new URL('./far-from-origin/sketch.ts', import.meta.url),
		title: 'Far from the origin',
		scene: 'Keys and brass wheel',
		summary:
			"A tray of 2 cm keys and a spinning brass wheel on a desk, 1,000 km from the origin, seen from 40 cm. Grid cells keep every position precise to a fraction of a millimeter, and a label gives the camera's distance from the origin.",
		hold: 2,
		timeoutSeconds: 60,
	},
	{
		name: 'large-world',
		group: 'Scale',
		sketch: new URL('./large-world/sketch.ts', import.meta.url),
		title: 'Large worlds',
		scene: 'Road at golden hour',
		summary:
			"A drive along a road on the Earth's surface at golden hour, 6,378 km from the origin, lit by the sky, with hills that fade into the fog. Large-world mode keeps the 15 cm lane marks sharp and the camera smooth.",
		hold: 3,
		largeWorld: true,
		timeoutSeconds: 60,
	},
	{
		name: 'hold-mode',
		group: 'Testing and tools',
		sketch: new URL('./hold-mode/sketch.ts', import.meta.url),
		title: 'Repeatable frames',
		scene: 'Bouncing balls',
		summary:
			'400 glossy balls drop from random places into a pen and bounce. Each live run differs, and the held frame is the same on every run.',
		hold: 3,
		timeoutSeconds: 60,
	},
];
