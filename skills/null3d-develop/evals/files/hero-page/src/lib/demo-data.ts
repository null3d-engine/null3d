// The demos and comparisons the demo pop-up describes, from examples/demos.ts and
// examples/compare/comparisons.ts in the null3D repository. Each card's picture names its entry:
// assets/demos/<name>.jpg for a demo, assets/demos/compare-<name>.jpg for a comparison.
// scripts/sync-engine.ts writes this file: edit the engine's lists, not this file.
export interface DemoEntry {
	title: string;
	scene: string;
	summary: string;
	code: string;
}

export interface ComparisonEntry {
	title: string;
	summary: string;
	code: string;
}

export const DEMOS: Record<string, DemoEntry> = {
	"creek": {
		"title": "Creek",
		"scene": "A garden on a cliff above a sea of cloud",
		"summary": "A clear creek crosses the top of a round cliff from rim to rim, fed by a spring pool, over a cobbled bed that shows through the water, and leaves over both rims in white falls. Mossy stones line its banks. Stone steps climb from the creek through a roofed gate between stone lanterns to a bronze Buddha on a terrace, above raked gravel and moss islands. Dark walls of pillars and ledges run down into the cloud, which billows and drifts in the light of the time of day.",
		"code": "examples/showcase/creek/"
	},
	"island": {
		"title": "Island",
		"scene": "A Mediterranean town on a hilly island in the open sea",
		"summary": "A hilly island alone in the sea on a summer morning, with forests of cypress, umbrella pine, olive and holm oak, oleanders along its lanes, a long beach, a golf course on its headland and a harbour town. Turn around the whole island, or zoom down to any place on it.",
		"code": "examples/showcase/island/"
	},
	"skyway": {
		"title": "Skyway",
		"scene": "A rainy megacity from a hover car",
		"summary": "Fly a hover car through a rainy night city: thousands of hover cars streaming along sky lanes stacked at many heights, towers whose windows light room by room, glowing shop fronts and signs, wet streets that mirror the light, and a hero car whose panels read the flight. It leads the camera under the rain, or the user drives it, from behind or from its seat.",
		"code": "examples/showcase/skyway/"
	},
	"showroom": {
		"title": "Showroom to street",
		"scene": "Car configurator",
		"summary": "A new car under softbox area lights on a mirror floor in a dark studio, with a tablet beside it. A tap on the tablet changes the paint, the wheels, the trim or the lights, and the car takes the change at once. The car turns on the spot, then drives out through the opening into a short wet street, where the lamps and the neon signs streak down the asphalt and the lit fog catches their light.",
		"code": "examples/showroom/"
	},
	"generators": {
		"title": "Geometry generators",
		"scene": "Shape gallery",
		"summary": "The nine shapes that geometry makes, from a box to a ring, with the parameters of three.js geometry classes, in metal, plastic and a tile texture made in code.",
		"code": "examples/generators/"
	},
	"mesh-arrays": {
		"title": "Meshes from arrays",
		"scene": "Crystal island",
		"summary": "An island and a crystal made with geometry.fromArrays. The engine computes their normals: smooth where triangles share vertices, and hard edges where they do not. Each vertex of the island has a color of its own, and a reflection pass mirrors the island in the water.",
		"code": "examples/mesh-arrays/"
	},
	"extra-shapes": {
		"title": "Extra shapes",
		"scene": "Mirror floor at dusk",
		"summary": "A torus knot, polyhedra, a lathe, an extruded star, a tube and a flat heart from @null3d/geometry, with the parameters of three.js geometry classes, in glass that separates the light into colors, metals and glazed clay over a polished stone floor.",
		"code": "examples/extra-shapes/"
	},
	"vertex-updates": {
		"title": "Vertex updates",
		"scene": "Pool at golden hour",
		"summary": "A glowing float leaves rings on a pool. Each frame the sketch rewrites the water's positions and normals and passes them to mesh.updateVertices, which allocates nothing.",
		"code": "examples/vertex-updates/"
	},
	"objects": {
		"title": "Objects and parents",
		"scene": "Turntable stage",
		"summary": "Crates of six materials ride a turntable on a studio stage and step off in turn. setParent with keepWorld moves each crate between the table and the stage without moving it in the world. The Look button draws the whole stage in one material, and every crate keeps its shape and its place.",
		"code": "examples/objects/"
	},
	"layers": {
		"title": "Render layers",
		"scene": "Cottage street",
		"summary": "A street of brick cottages in the late afternoon sun, with roofs and map pins on layers of their own. Every 2 seconds the camera draws another set of layers.",
		"code": "examples/layers/"
	},
	"environment": {
		"title": "Environment light",
		"scene": "Sphere gallery",
		"summary": "Plastic and metal spheres, from rough to smooth, over a polished floor that reflects them, lit only by an environment. Every 4 seconds it changes: a sunset from an HDR file, a studio from an EXR file, then the light of the generated sky.",
		"code": "examples/environment/"
	},
	"aurora": {
		"title": "Aurora",
		"scene": "A frozen lake at night",
		"summary": "Curtains of green and violet light over a still night, drawn by the aurora example add-on through the sky-layer hook: one WGSL function over the core sky, under the moon and the stars, with the sky's thin clouds hiding it where they thicken. The pines stand dark against the light, and the frozen lake mirrors them.",
		"code": "examples/aurora/"
	},
	"canvas-screen": {
		"title": "Screens drawn on a canvas",
		"scene": "Reactor control room",
		"summary": "Wall screens and a console panel that a sketch paints on OffscreenCanvas objects, each with its own refresh rate and uploading only the rectangle that changed. The LCD look shows sub-pixels, a scan band and dead texels up close, a click turns a panel down or up with a boot glitch, and the reactor, shield and coolant readings rise and fall under a breathing lamp.",
		"code": "examples/canvas-screen/"
	},
	"coat-and-sheen": {
		"title": "Clear coat and sheen",
		"scene": "Rainy showroom",
		"summary": "A car built in code, its candy red paint with glinting metal flakes and door seams under a mirror-smooth clear coat, and carbon fibre trim whose tows shine along their length, on a varnished plinth. Rain falls on wet cobbles whose puddles are a clear coat with rain rings, and velvet glows at its edges with sheen. A tablet beside the plinth shows the car's fit on a screen that a tap cycles.",
		"code": "examples/coat-and-sheen/"
	},
	"iridescence-and-anisotropy": {
		"title": "Iridescence and anisotropy",
		"scene": "Jeweller's bench at night",
		"summary": "A jewel beetle turns on a plinth of brushed metal: its shell is a thin film whose colors run in rings over the wing cases, and the plinth stretches each highlight across its grain. Soap bubbles drift above it, each with a film of its own, over an oil slick that swirls a slower spectrum.",
		"code": "examples/iridescence-and-anisotropy/"
	},
	"property-animation": {
		"title": "Animated values",
		"scene": "Neon plinths",
		"summary": "One value of a lamp, of a material and of a camera, each moved by keyframes that scene.animateProperty plays: the lamp breathes, the plinths cycle through the spectrum, and the lens widens and narrows. A glTF file moves the same kinds of value with KHR_animation_pointer.",
		"code": "examples/property-animation/"
	},
	"translucency": {
		"title": "Light through leaves",
		"scene": "Garden at golden hour",
		"summary": "Broad leaves and coral petals let the low sun behind them through, with the shade of the leaves in front and darker veins, and a paper lantern glows from the lamp inside it. The pointer carries the lantern.",
		"code": "examples/translucency/"
	},
	"subsurface": {
		"title": "Light under the surface",
		"scene": "Wax, jade and soap by candlelight",
		"summary": "Light spreads under the surface of wax candles, a jade knot and a soap egg, redder the further it goes, so their shadows and edges glow soft while their highlights stay sharp, on the High and Ultra presets. The pointer carries the tea light.",
		"code": "examples/subsurface/"
	},
	"reflection-probes": {
		"title": "Reflection probes",
		"scene": "Two-room gallery",
		"summary": "A warm room and a cool room over one polished stone floor, each with a reflection probe, so the floor reflects its own room where the walls stand. A chrome ball and a gold ring drift through the doorway and take each room's light in turn.",
		"code": "examples/reflection-probes/"
	},
	"shader-inputs": {
		"title": "Custom shader inputs",
		"scene": "Crystal spiral",
		"summary": "900 crystals in one batch take their color and their place in a wave from their row, which a custom material reads as input.instance. Three stones share one material, whose bands follow each stone's own axis through object.worldMatrix, and the picked stone lights up by object.id.",
		"code": "examples/shader-inputs/"
	},
	"water": {
		"title": "Water",
		"scene": "River into a lake",
		"summary": "A river winds down a grassy valley into a lake, drawn by @null3d/water from one description of both bodies. Waves and ripples follow the current, caustics play over the bed, boulders trail foam, the banks and the sky mirror in the surface, and the shore fades where the bed rises to meet it. The camera drifts down the river, dives under the lake, where the add-on tints, bends and lights the view from below, and circles the valley back to its start.",
		"code": "examples/water/"
	},
	"ocean": {
		"title": "Ocean",
		"scene": "Open sea",
		"summary": "An open sea drawn by @null3d/water from three bands of wave spectra. Compute passes transform each band's tile of sea from its spectrum every frame, and one material reads all three at their own scales: the swell lifts the surface, the chop breaks its slope, foam tears off the crests, and the sky mirrors in the water.",
		"code": "examples/ocean/"
	},
	"weighted-transparency": {
		"title": "Weighted transparency",
		"scene": "Glass pavilion",
		"summary": "Eight panes of stained glass that cross each other, and 600 puffs of smoke from a brazier, blend in any order with the weighted blending, as three.js's OITPassNode blends them. Sorting by object cannot order them, so with normal blending they pop as the camera turns.",
		"code": "examples/weighted-transparency/"
	},
	"relief": {
		"title": "Relief maps",
		"scene": "Hillside at sundown",
		"summary": "Hills and cut boulders whose vertices move by displacement maps made in code, so their outlines and shadows follow the relief, and their light follows its slopes. A brick wall steps down the slope: parallax gives its flat faces the depth of their bricks, and bump maps give its cap stones their grain. A geodesic frame drawn as a wireframe casts a shadow of lines.",
		"code": "examples/relief/"
	},
	"multiple-views": {
		"title": "Multiple views",
		"scene": "Courtyard on two cameras",
		"summary": "One scene drawn from two cameras in the same frame: a high, wide camera and a low one among a ring of standing stones, split across the canvas. Each view culls the scene and draws it for its own rectangle, at that rectangle's shape. The layout switches to a picture in picture, with the wide camera over the canvas and the low one in an inset.",
		"code": "examples/multiple-views/"
	},
	"time-of-day": {
		"title": "Time of day",
		"scene": "Lighthouse point",
		"summary": "A day passes over a lighthouse in 40 seconds. timeOfDay gives each hour's sky, sun or moon, fog and exposure, and the sky's light follows the sun. At dusk the windows light up and the lighthouse beams sweep the sea.",
		"code": "examples/time-of-day/"
	},
	"decals": {
		"title": "Projected decals",
		"scene": "Evening street",
		"summary": "Road paint, a zebra crossing, puddles, cracks, moss, mud and a scorch mark on a street at dusk, with bare bricks, posters, graffiti and stains on the house fronts, each a box that projects its maps onto the surfaces inside it, lit by the low sun and the street lamps. A walker on a layer of its own crosses the puddles clean.",
		"code": "examples/decals/"
	},
	"atmosphere": {
		"title": "Atmosphere",
		"scene": "Valley of ridges",
		"summary": "A day passes over a valley in a minute, under the physical sky. The air turns the sky gold and rose at sunset and hazes each ridge by its distance. At night the moon lights the air and the stars come out. Pines made in code at four levels of detail stand in groves on the valley floor, and sway in the wind add-on's field.",
		"code": "examples/atmosphere/"
	},
	"contact-shadows": {
		"title": "Contact shadows",
		"scene": "Stone garden",
		"summary": "A stone garden in the low evening sun, made in code: raked sand, mossy granite rocks, 640 pebbles and moss clumps in one batch, tufts of grass and pines that sway in the wind, a stone lantern, and a plaster wall with bamboo beyond it. Contact shadows give each pebble, blade and stone the dark line where it meets the sand, which the shadow map is too coarse to hold. Every 3 seconds they turn off and on again.",
		"code": "examples/contact-shadows/"
	},
	"hero-shadow": {
		"title": "Hero shadow",
		"scene": "Launch yard at sunset",
		"summary": "A car on a launch pad in the low evening sun, made in code, with stone blocks around the yard. The sun's cascades hold the blocks' long shadows at a few centimeters per texel, while the car gets a shadow map of its own, fitted tightly to it, several times finer. The preset chooses the tile size, and a page may name one. Every 3 seconds the car's hero shadow turns off and on again, so the difference shows.",
		"code": "examples/hero-shadow/"
	},
	"camera-lens": {
		"title": "Depth of field and focal length",
		"scene": "Chess endgame",
		"summary": "A low shot across a chess board. The focus racks from a near pawn to the far king, and a dolly zoom takes the lens from 35 to 85 mm, so the string lights behind swell into wide discs of light. The shifted framing moves the board to one side with a lens shift, and keeps its perspective.",
		"code": "examples/camera-lens/"
	},
	"wet-street": {
		"title": "Screen-space reflections",
		"scene": "Wet street at night",
		"summary": "A street after the rain, whose puddles mirror the lit windows, the neon shop signs, the street lamps and a passing taxi, while the dry asphalt between them stays matte. Dark window panes, wet curbs and chrome bollards shine too.",
		"code": "examples/wet-street/"
	},
	"bounce-light": {
		"title": "Screen-space bounce light",
		"scene": "Red and green room",
		"summary": "One bounce of indirect light in a room with a bright red wall at the left and a bright green one at the right. Each wall's light lands on the grey floor and back wall, which the environment's uniform light cannot show. Every few seconds the bounce turns off and on again, and B takes it over so you can switch it yourself.",
		"code": "examples/bounce-light/"
	},
	"auto-exposure": {
		"title": "Automatic exposure",
		"scene": "Courtyard and hall",
		"summary": "A walk from a sunny courtyard into a dark stone hall and back. The hall starts almost black, then the eye opens and its lamps and golden sphere come out of the dark. Turned toward the door, the courtyard blazes white until the eye closes again, faster, as eyes do.",
		"code": "examples/auto-exposure/"
	},
	"depth-only": {
		"title": "Depth-only holdout",
		"scene": "Glass over an embedded page",
		"summary": "Glass panes float in front of an embedded page that sits below a see-through canvas, with a hall of glowing pylons behind it. A plane at the page writes depth and no color, so the hall never draws over the page while the glass still shows it through. An opaque plane there would hide the page.",
		"code": "examples/depth-only/"
	},
	"tone-mapped": {
		"title": "Tone mapping opt-out",
		"scene": "Display color chart",
		"summary": "Two rows of the same seven bright colors on a display in a dark gallery. The top row keeps each color exactly as the display shows it, with toneMapped: false. The bottom row takes AgX's punchy curve, which darkens and desaturates it. The demo draws on the 8-bit path.",
		"code": "examples/tone-mapped/"
	},
	"light-shafts": {
		"title": "Light shafts and lit fog",
		"scene": "Pine wood at sunset",
		"summary": "A path through a pine wood in haze. Its pines are made in code and sway in the wind add-on's field. The volumetric fog takes the light of the low sun between the trunks, so rays fall through the gaps and the trunks' shadows cut dark lanes. At dusk the lanterns light up, and each casts a glowing cone into the fog.",
		"code": "examples/light-shafts/"
	},
	"gltf-model": {
		"title": "glTF models",
		"scene": "Studio turntable",
		"summary": "The Khronos BoomBox, loaded with assets.loadGltf, on a turntable with a polished top in a dark studio, lit by a key light and the built-in room environment, with depth of field. Its base color, normal, occlusion, roughness, metalness and emissive maps all come from the file.",
		"code": "examples/gltf-model/"
	},
	"post-effects": {
		"title": "Post effects",
		"scene": "Neon alley",
		"summary": "Crates in a neon alley at night, whose wet asphalt mirrors the light through screen-space reflections, with bloom, ambient occlusion, an outline, depth of field, a vignette, a light sharpening and a lens grade of color fringes, an anamorphic streak and grain. Every 3 seconds the color grade changes: none, warm, then cool, set from the grading controls of white balance, lift, gamma, gain, saturation and split toning.",
		"code": "examples/post-effects/"
	},
	"sprites-lines": {
		"title": "Sprites and lines",
		"scene": "Spark fountain",
		"summary": "A fountain of 2,000 glowing sparks in one sprite batch at nightfall, a neon helix of wide lines in world units, and dashes that run around the rim of a pool that reflects them all.",
		"code": "examples/sprites-lines/"
	},
	"rain": {
		"title": "Rain from a vertex count",
		"scene": "A night street in the rain",
		"summary": "Fifty thousand rain streaks from one draw with a vertex count and no mesh data: the shader makes every streak from its instance index and the time, wraps the field in a box around the camera, and the frame uploads nothing.",
		"code": "examples/rain/"
	},
	"particles": {
		"title": "Particles",
		"scene": "Campfire glade",
		"summary": "A campfire in an autumn glade at dusk: flames from a flipbook made in code, rising embers, thin smoke lit from below, leaves that tumble from a birch and settle, and blinking fireflies. The GPU moves every particle, and the sketch writes only the births.",
		"code": "examples/particles/"
	},
	"security-camera": {
		"title": "Render to texture",
		"scene": "Security camera",
		"summary": "At nightfall, a camera on a pole sweeps a wet yard behind a wall under a floodlight. A scene pass draws the camera view into a texture, and a monitor on the near side of the wall shows the robot that patrols there, as a night camera with scan lines and, up close, LCD stripes and dead cells.",
		"code": "examples/security-camera/"
	},
	"area-lights": {
		"title": "Area lights",
		"scene": "Neon street after rain",
		"summary": "Shop windows are rectangle lights and a neon sign is made of tube lights. The wet street shows each light's whole shape, stretched toward the camera, where a point light would leave a dot, and mirrors the glowing sign and windows through screen-space reflections.",
		"code": "examples/area-lights/"
	},
	"spot-cookies": {
		"title": "Spot-light cookies",
		"scene": "Stained glass in a dark hall",
		"summary": "Two spot lights throw pictures over their cones: a rose window of stained glass whose lead lines stay fine at 512 texels a side, and a lit window frame across the floor. Each picture wraps over the plinths and spheres in its beam, and the haze catches the light in the air.",
		"code": "examples/spot-cookies/"
	},
	"character": {
		"title": "Animated characters",
		"scene": "Knight in a courtyard",
		"summary": "The KayKit Knight walks a circle in a cobbled courtyard at a speed that rises and falls. A blend mixes its idle, walk and run clips by speed, and an upper-body layer swings its sword every 4 seconds.",
		"code": "examples/character/"
	},
	"look-at": {
		"title": "Joint overrides",
		"scene": "Knights watch a wisp",
		"summary": "Seven KayKit Knights stand in a ring in a castle courtyard at dusk and watch a wisp of light. Each plays its own idle clip, and a look-at turns its spine, chest and head toward the wisp on top of the clip, each joint within its limit. A second view in the canvas's corner shows one knight's face close up, where the turned head shows.",
		"code": "examples/look-at/"
	},
	"input": {
		"title": "Input and actions",
		"scene": "Walking robot",
		"summary": "An action map moves a small robot with the keyboard or a gamepad. Its legs and arms swing on joints as it walks, and the camera follows it.",
		"code": "examples/input/"
	},
	"walk-and-fly": {
		"title": "First-person and fly controls",
		"scene": "Temple ruins",
		"summary": "A walk through a ruined temple at golden hour. First-person controls walk and look, the pointer lock turns the view with the mouse as in a game, and fly controls soar over the columns.",
		"code": "examples/walk-and-fly/"
	},
	"morph-flowers": {
		"title": "Morph targets",
		"scene": "Tulip bed",
		"summary": "A bed of tulips made in code opens in a wave in the morning sun. Each head has one morph target that moves its petals, turns their normals and changes their color, and each tulip has a weight of its own.",
		"code": "examples/morph-flowers/"
	},
	"css3d-labels": {
		"title": "3D labels",
		"scene": "Ring of monoliths",
		"summary": "Nine monoliths stand in a ring that turns in a dark hall, each with an HTML card that turns and scales with it, and a title above the ring that always faces the camera. The cards are planes of the scene, so one leans away as its monolith passes and the title stays square to the view.",
		"code": "examples/css3d-labels/"
	},
	"picking": {
		"title": "Picking and labels",
		"scene": "Gallery plinth",
		"summary": "Six polished pieces turn on pedestals on a plinth in a dark gallery under spotlights, each with an HTML label that follows it. The pointer lights up the piece under it, and a click outlines it and marks the point that the ray hit. A display on the wall beside them marks each click on its canvas where it lands, and uploads only the rectangles that changed.",
		"code": "examples/picking/"
	},
	"gizmos": {
		"title": "Drag, rotate and scale gizmos",
		"scene": "Gallery plinth",
		"summary": "Three pieces stand on a plinth in a dim gallery, and a click selects one. The handles turn a drag of the mouse or a finger into a move, a turn or a scale about the handle that it holds, and the buttons pick which. The handles draw over the scene and take the pointer first, so a drag of one never turns the view.",
		"code": "examples/gizmos/"
	},
	"sound": {
		"title": "Positional sound",
		"scene": "Thunderstorm on the moor",
		"summary": "Lightning strikes a dark moor every few seconds, and a click strikes where it lands. Each strike's thunder comes from where it struck, once sound could have crossed to the camera at 343 meters a second. So a far rumble comes seconds after its flash, quieter and duller, while a label counts the seconds. The rain fills both ears, and a brook past a ring of standing stones sounds from its nearest stretch as the camera circles.",
		"code": "examples/sound/"
	},
	"math": {
		"title": "Vector and quaternion math",
		"scene": "Drone swarm",
		"summary": "A flock of 300 drones, each with its own light, chases a lamp over a landing pad at dusk, each at its own lag and speed. vec3 and quat helpers place, turn and bank each drone from the time, with no allocation.",
		"code": "examples/math/"
	},
	"replay": {
		"title": "Deterministic simulation",
		"scene": "Orb hunt at dusk",
		"summary": "A seeded simulation runs an orb hunt in a walled court at dusk: an orb counts when the view points at it from close by. The page takes the keys, the mouse and the pointer lock itself, and the engine takes no input. The simulation steps by ticks with null3D's maths entry and exact sines, and the sketch draws the camera that it computes. Replay steps the recorded input from the seed again and ends on the same picture.",
		"code": "examples/replay/"
	},
	"terrain": {
		"title": "Terrain",
		"scene": "Golden valley",
		"summary": "A 1.2 km valley from the terrain add-on. The ground near the camera draws at about a meter of detail and the far hills draw coarser blocks, each with a skirt that hides the seam and normals baked over the whole ground, so the far hills keep their relief. Grass, soil, rock and snow blend by a splat map filled from the height and the slope, each layer pushing through its neighbours where two meet, and boulders made in code stand on the ground.",
		"code": "examples/terrain/"
	},
	"splats": {
		"title": "Gaussian splats",
		"scene": "Bolton Priory",
		"summary": "Dok11's drone scan of Bolton Priory (CC BY 4.0), 1.7 million Gaussian splats that the splats add-on streams from 84 chunk files, nearest first. The preset's budget draws up to 800,000 of them: a far chunk draws its most covering splats, grown so they still cover its ground, and each splat shows its own color with no lighting. A survey drone made of meshes circles the ruins, and the splats and the meshes hide each other by depth.",
		"code": "examples/splats/"
	},
	"galaxy": {
		"title": "Points",
		"scene": "Spiral galaxy",
		"summary": "A spiral galaxy of 120,000 stars in one points batch, and 30,000 on phones. Each star is a soft point with a color of its own, the light adds up into a glowing core, and each ring of stars turns at its own speed, so the arms swirl.",
		"code": "examples/galaxy/"
	},
	"instances": {
		"title": "Instancing",
		"scene": "100,000 columns",
		"summary": "100,000 columns in one batch at golden hour, and 10,000 on phones, with 30,000 to 100,000 hover cars streaming along the sky lanes above them. The sketch writes the height of every column, and the traffic-lanes add-on moves the cars in the vertex shader, so a frame costs no work per car.",
		"code": "examples/instances/"
	},
	"vegetation-wind": {
		"title": "Plants in wind",
		"scene": "A grove in a breeze",
		"summary": "A grove of oaks, birches and firs, with bushes, ferns and grass at its feet, all made in code and swaying in the wind add-on's field. Each plant's material reads the air at its root, so trunks stay firm while crowns, fronds and blades bend and flutter. Set the wind's strength and its bearing on the sliders. The Hold button stops the air, so a still frame can be compared with a moving one.",
		"code": "examples/vegetation-wind/"
	},
	"forest": {
		"title": "Levels of detail",
		"scene": "Mixed forest",
		"summary": "56,000 trees of four kinds over rolling hills at golden hour, and 8,000 on phones. Three firs and a broadleaf tree are made in code at four levels of detail, and an understory of bushes covers the ground between the trunks and fades out at its own distance. Each tree picks its own level in every frame by its size on the screen, and the levels share the pixels through a dither at a switch. On phones the nearest trees draw in full and the rest as cut-out cards. The hero fir beside the flight keeps its detail by its own threshold bias, for comparison with the trees around it.",
		"code": "examples/forest/"
	},
	"impostors": {
		"title": "Impostors",
		"scene": "Forest three ways",
		"summary": "A pine forest at golden hour, drawn three ways by distance: level-of-detail meshes near, one merged mesh per grid cell in the middle, and octahedral impostor cards far out, from an atlas made in code.",
		"code": "examples/impostors/"
	},
	"far-from-origin": {
		"title": "Far from the origin",
		"scene": "Keys and brass wheel",
		"summary": "A tray of 2 cm keys and a spinning brass wheel on a desk, 1,000 km from the origin, seen from 40 cm. Grid cells keep every position precise to a fraction of a millimeter, and a label gives the camera's distance from the origin.",
		"code": "examples/far-from-origin/"
	},
	"large-world": {
		"title": "Large worlds",
		"scene": "Road at golden hour",
		"summary": "A drive along a road on the Earth's surface at golden hour, 6,378 km from the origin, lit by the sky, with hills that fade into the fog. Large-world mode keeps the 15 cm lane marks sharp and the camera smooth.",
		"code": "examples/large-world/"
	},
	"hold-mode": {
		"title": "Repeatable frames",
		"scene": "Bouncing balls",
		"summary": "400 glossy balls drop from random places into a pen and bounce. Each live run differs, and the held frame is the same on every run.",
		"code": "examples/hold-mode/"
	}
};

export const COMPARISONS: Record<string, ComparisonEntry> = {
	"battle": {
		"title": "Battle",
		"summary": "Two armies of animated soldiers and mechs, rifles in hand, with tanks behind each line, meet on a cratered field at dusk under tracers, shell fire and smoke.",
		"code": "examples/compare/battle/"
	},
	"factory": {
		"title": "Factory",
		"summary": "Rows of robot arms, each a tree of seven parts, pick crates off belts and stack them on pallets, under spot lights in a hazy hall.",
		"code": "examples/compare/factory/"
	},
	"night-town": {
		"title": "Night effects",
		"summary": "A rainy downtown under the moon: lit windows, neon signs over shops, street lamps and cars with their headlights on, mirrored in wet streets. Each block adds 12 lights.",
		"code": "examples/compare/night-town/"
	}
};
