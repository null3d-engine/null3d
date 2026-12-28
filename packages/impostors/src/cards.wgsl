// The impostor cards' surface: a quad that faces the eye about the object's vertical axis, with the
// world's up kept upright in its plane, drawn from the three atlas views nearest the direction from
// the card toward the eye, and lit by the scene's lights from the normal that the bake stored. The
// views cover the upper half of the sphere, from the horizon to straight up, as `impostorFrame`
// places them. The bake holds two atlases of the same grid of views: the colour, in sRGB, and a
// surface atlas whose red and green hold the normal's parts across and up the picture, its blue the
// depth from the view's front to its back, and its alpha the distance from the view's outline. The
// colour atlas's alpha holds the normal's part toward the viewer.
//
// The vertex offset lays each quad across the view, as the bake drew its pictures, so a card seen
// from above holds its mesh's size and does not lean away. A bake's picture leaves room for the
// object from every view, which the quad's height takes too. The instance's world matrix takes the
// mesh to the world, so the offset that lands the quad on the plane across the eye is that
// matrix's inverse applied to the wanted offset in the world, less the vertex's own offset. A
// shadow pass fills the matrix with the light's view, so the card turns toward the light there.
//
// A card's turn, about the world's up, is the tree's own turn. The shader turns the direction
// toward the eye by that turn before it picks the cells, and it turns the stored normal by the
// same angle before it lights it. Both read the tree's frame alone: the card's quad faces the eye,
// but the light does not, so a camera that moves around a tree leaves the tree's light where the
// sun puts it. The surface atlas stores each normal in its picture's frame, which the
// shader turns into the tree's, so a turned copy lights as its mesh does from every camera.
//
// The outline of the card blends too. A cut of the blended coverage would keep one view's outline
// and jump to the next one's as the weights pass a half, and a pick of one view at each pixel
// would scatter dots of the other two around the tree. The surface atlas's alpha holds how far
// each texel lies from its view's outline instead, with one half on it. A thin trunk counts as
// deep inside along its middle as a wide crown, so it lasts from one view to the next. The card
// blends the three distances by the views' weights and cuts once, so its outline is clean and
// moves from one view's to the next one's as the eye moves.
//
// A tall tree is shorter in a view from above than in a level one, and the three outlines would
// disagree at its top and foot. So the card first stretches each view about the picture's middle
// to the height that the tree has from the eye. The colour, the normal and the depth blend by the views'
// weights and by the same distances, so a view that is empty at a point gives it none of its own.
//
// The card's shadow caster tests the same blended outline at the direction toward the light, so
// the shadow has the crown's shape rather than the quad's. That caster is one flat sheet through the
// picture's middle, square to the light.
// <relief>
// In a camera's view, each corner of a card moves along its own ray to the depth that the atlas
// stores there, so the picture stays where it is on the screen and neighboring crowns cut each
// other along their shapes.
// </relief>
// A card that receives shadows reads them where the stored depth puts the surface that it shows,
// and never from behind that sheet, so its own cast does not fall on it.

var impostorColor: texture_2d<f32>;
var impostorSurface: texture_2d<f32>;

struct Uniforms {
    // x and y: the cells of the atlas across and down. z: 1 draws the nearest view alone, 0 blends
    // the three nearest. w: the distance that the surface atlas's stored depth spans on a card one
    // unit tall, or 0 to read the card's own plane for the shadow lookup.
    cells: vec4f,
    // x: how many times taller a view's picture is than the card's height. A bake leaves room for
    // the object from every view, and a painted picture fills the card. y and z: the object's half
    // height, and its half width as a view from above shows it, as shares of the picture's half
    // height. Both are 0 for a painted picture, whose views keep their own heights. w: 1 for a card
    // that blends over the scene, or 0.
    picture: vec4f,
    // x and z: the picture's middle across and along the object, as a share of the card's width.
    // y: the middle up the object, as a share of the card's height. The card turns it by the
    // object's turn and scales it with the card, so the picture's middle stands where the bake
    // centred it, on the middle of the object's bounds.
    offset: vec4f,
    // xyz: the vector that tells a leaf from wood by its color, as `leafPart` reads it.
    leafMask: vec4f,
}

/// The place of a direction in the tree's frame on the views' square, each coordinate from -1 to 1,
/// as `impostorFrame` places it: straight up on the middle and the horizon on the edge. A direction
/// from below the horizon takes its level direction's place.
fn viewPlace(direction: vec3f) -> vec2f {
    let sum = abs(direction.x) + max(direction.y, 0.0) + abs(direction.z);
    let p = direction.xz / max(sum, 1e-6);
    return vec2f(p.x + p.y, p.x - p.y);
}

/// The atlas coordinate of a point of the card, whose own texture coordinate is `uv`, in the cell
/// at `cell`.
fn cellAt(cell: vec2f, cells: vec2f, uv: vec2f) -> vec2f {
    return vec2f((cell.x + uv.x) / cells.x, 1.0 - (cell.y + 1.0 - uv.y) / cells.y);
}

/// The height that the object fills in a view whose direction climbs by `climb`, the sine of its
/// angle above the level, as a share of its picture's height: an ellipsoid of the object's height
/// and width, seen from there.
fn heightFrom(climb: f32) -> f32 {
    let level = sqrt(max(1.0 - climb * climb, 0.0));
    return length(vec2f(material.picture.y * level, material.picture.z * climb));
}

/// The unit direction toward the viewer that a cell's picture was drawn from, in the tree's frame, as
/// `frameDirection` gives it. A grid of one line each way holds a level view.
fn cellDirection(cell: vec2f, cells: vec2f) -> vec3f {
    let line = cell / max(cells - vec2f(1.0), vec2f(1.0)) * 2.0 - vec2f(1.0);
    let square = select(line, vec2f(1.0, -1.0), cells < vec2f(2.0));
    let x = (square.x + square.y) * 0.5;
    let z = (square.x - square.y) * 0.5;
    let y = 1.0 - abs(x) - abs(z);
    return normalize(vec3f(x, max(y, 0.0), z));
}

/// The fewest pixels a side that a cell may have at the atlas level that a read takes. A far card
/// reads a smaller level, so a leaf that catches the sun does not show as a lone bright pixel. A
/// smaller cell thins the crown's outline.
const SMALLEST_CELL: f32 = 32.0;

/// Where a cell's picture holds the card's point in the atlas, the point's steps across the screen
/// there, short enough to stay off the levels that thin the outline, which the reads take as their
/// gradients, 1 where the picture holds the point at all, or 0 past its edge, and the direction that
/// the picture was drawn from.
struct Read {
    at: vec2f,
    gx: vec2f,
    gy: vec2f,
    held: f32,
    direction: vec3f,
}

/// Where a cell's picture holds the card's point. A direction on the square's far edge names a
/// cell past the grid at no weight, which reads the nearest cell's picture. The view from straight
/// above has no upright, so the point turns by `top` about the picture's middle before that view
/// reads it; every other view stands upright, as the card does. `height` is the share of the picture
/// that the object fills from the eye: the view stretches up and down until its own share is the
/// same. The gradients of the card's texture coordinates arrive from the caller, so the reads are
/// legal in the branch that draws one view.
fn readOf(cell: vec2f, uv: vec2f, gx: vec2f, gy: vec2f, top: mat2x2f, height: f32) -> Read {
    let cells = material.cells.xy;
    let inside = clamp(cell, vec2f(0.0), max(cells - vec2f(1.0), vec2f(0.0)));
    let direction = cellDirection(inside, cells);
    var turn = mat2x2f(1.0, 0.0, 0.0, 1.0);
    if (all(cells > vec2f(1.0)) && all(inside * 2.0 == cells - vec2f(1.0))) {
        turn = top;
    }
    let stretch = select(1.0, heightFrom(direction.y) / height, height > 0.0);
    let fit = turn * mat2x2f(1.0, 0.0, 0.0, stretch);
    let place = fit * (uv - vec2f(0.5));
    let point = clamp(vec2f(0.5) + place, vec2f(0.0), vec2f(1.0));
    let held = select(0.0, 1.0, all(abs(place) <= vec2f(0.5)));
    let across = fit * gx;
    let up = fit * gy;
    let longest = max(max(length(across), length(up)), 1e-6);
    let step = min(1.0, 1.0 / (SMALLEST_CELL * longest)) / cells;
    return Read(cellAt(inside, cells, point), across * step, up * step, held, direction);
}

/// The reads of the three cells nearest the direction toward the eye, which climbs by `climb`. One
/// view reads its cell alone.
fn readsOf(inside: Cells, climb: f32, uv: vec2f, gx: vec2f, gy: vec2f) -> array<Read, 3> {
    let top = topTurn();
    let height = heightFrom(climb);
    let a = readOf(inside.a, uv, gx, gy, top, height);
    if (material.cells.z > 0.5) {
        return array<Read, 3>(a, a, a);
    }
    return array<Read, 3>(
        a,
        readOf(inside.b, uv, gx, gy, top, height),
        readOf(inside.c, uv, gx, gy, top, height),
    );
}

/// The colour of a cell at a read in `rgb`, and in `a` the code of its normal's part toward the
/// viewer.
fn colorOf(read: Read) -> vec4f {
    return textureSampleGrad(impostorColor, impostorColorSampler, read.at, read.gx, read.gy);
}

/// The stored surface of a cell at a read: the codes of its normal's parts across and up the picture
/// in red and green, its depth in blue and the distance from its outline in alpha, which is empty
/// past the picture's edge.
fn surfaceOf(read: Read) -> vec4f {
    let stored =
        textureSampleGrad(impostorSurface, impostorSurfaceSampler, read.at, read.gx, read.gy);
    return vec4f(stored.xyz, stored.w * read.held);
}

/// The mean normal in the tree's frame that a read holds, from the codes of its three parts: across
/// the picture, up it and toward the viewer, as `viewFrame` lays them. The atlas holds each part as a
/// byte from 0 to 1, so it reads back into -1 to 1 first. A read that covers leaves of many
/// directions gives a short vector. `eye` is the direction toward the eye in the same frame, a few
/// degrees off the picture's own. An eye that sees a leaf from behind sees its other side, so its
/// normal turns about, as the engine's materials turn the back of a two-sided leaf. Its lit side would
/// otherwise shine at the crown's rim against the sun. A solid surface shows no such side: its normal
/// is mirrored to face the eye, so the light stays smooth up to the outline.
fn normalOf(read: Read, color: vec4f, stored: vec4f, eye: vec3f) -> vec3f {
    let n = vec3f(stored.xy, color.a) * 2.0 - vec3f(1.0);
    let toward = read.direction;
    var right = vec3f(0.0, 0.0, 1.0);
    if (toward.y < 0.9999) {
        right = normalize(vec3f(toward.z, 0.0, -toward.x));
    }
    let normal = right * n.x + cross(toward, right) * n.y + toward * n.z;
    let away = min(dot(normal, eye), 0.0);
    let leafBack = away < 0.0 && leafPart(color.rgb) > 0.5;
    return select(normal - eye * (2.0 * away), -normal, leafBack);
}

/// The card's frame in the world: its right and up across the view. The right stays level and the
/// up holds the world's up in the card's plane, as the bake's views do.
struct CardFrame {
    right: vec3f,
    up: vec3f,
}

/// The card's frame from the unit direction toward the eye, `eye`. A direction straight up or down
/// has no horizontal part, and turns to the world's forward.
fn cardFrame(eye: vec3f) -> CardFrame {
    let flat = vec3f(eye.x, 0.0, eye.z);
    let forward = select(vec3f(0.0, 0.0, 1.0), normalize(flat), length(flat) > 1e-4);
    var frame: CardFrame;
    frame.right = normalize(cross(vec3f(0.0, 1.0, 0.0), forward));
    frame.up = cross(eye, frame.right);
    return frame;
}

/// The unit direction from the card toward the frame's camera. A shadow pass draws the card from
/// the light, and its cascades see the light from one direction, as an orthographic camera does.
fn eyeDirection(at: vec3f) -> vec3f {
    let eye = engine_frame.camera_position;
    return normalize(eye.xyz - at * eye.w);
}

/// The place of the picture's middle from the card's origin, in the world: the middle of the
/// object's bounds, turned by the object's own turn and scaled with the card. A crown that leans off
/// its trunk then shows its picture over the crown, and a root below the origin is placed below it.
fn pictureMiddle(scaleX: f32, scaleY: f32) -> vec3f {
    let turn = object.values.x;
    let cosTurn = cos(turn);
    let sinTurn = sin(turn);
    return vec3f(
        (cosTurn * material.offset.x + sinTurn * material.offset.z) * scaleX,
        material.offset.y * scaleY,
        (-sinTurn * material.offset.x + cosTurn * material.offset.z) * scaleX,
    );
}

// <relief>
// Left out of cards-flat.wgsl, for GPUs whose WebGPU driver loses the device compiling a vertex
// stage that reads a texture (.dev/driver-bugs.md); batch.test.ts checks that flat is this file
// without the marked blocks.
/// The pixels a side of a cell at the atlas level that a corner reads its depth from: about two for
/// each step between corners, so a corner takes the crown's shape and not a single leaf's depth.
const RELIEF_CELL: f32 = 16.0;

/// The least weight that a corner's depth divides by. The weight falls to 0 away from the outline,
/// where the atlas holds no depth, so the relief fades out to the picture's plane there.
const RELIEF_FLOOR: f32 = 0.02;

/// How far the crown's stored surface stands in front of the picture's plane at the card's point
/// `uv`, in world units. `eye` is the direction from the card toward the eye.
fn reliefAt(uv: vec2f, eye: vec3f, scaleY: f32) -> f32 {
    let inside = cellsAt(eye);
    var reads = readsOf(inside, eye.y, uv, vec2f(0.0), vec2f(0.0));
    var shares = vec3f(inside.wa, inside.wb, inside.wc);
    let cell = f32(textureDimensions(impostorSurface).y) / material.cells.y;
    let level = log2(max(cell / RELIEF_CELL, 1.0));
    var sum = 0.0;
    var weight = 0.0;
    for (var k = 0; k < 3; k++) {
        let stored = textureSampleLevel(impostorSurface, impostorSurfaceSampler, reads[k].at, level);
        let share = shares[k] * reads[k].held * stored.w;
        sum += share * (1.0 - 2.0 * stored.z);
        weight += share;
    }
    return 0.5 * material.cells.w * scaleY * sum / max(weight, RELIEF_FLOOR);
}
// </relief>

// <relief>
/// Whether the pass draws from a perspective camera rather than from a light. A light's frame keeps
/// the scene camera's matrix beside its own, and a camera's frame holds one matrix twice.
fn fromCamera() -> bool {
    let own = engine_frame.view_proj;
    let camera = engine_frame.camera_view_proj;
    return engine_frame.camera_position.w > 0.5
        && all(own[0] == camera[0])
        && all(own[1] == camera[1])
        && all(own[2] == camera[2]);
}
// </relief>

fn vertexOffset(input: VertexInput) -> vec3f {
    let m = object.worldMatrix;
    let columnX = m[0].xyz;
    let columnY = m[1].xyz;
    let scaleX = max(length(columnX), 1e-6);
    let scaleY = max(length(columnY), 1e-6);
    // The direction from the card toward the eye, which the frame's camera gives.
    let eye = eyeDirection(m[3].xyz);
    let frame = cardFrame(eye);
    // The corner's place across the card and up it, in the world. The instance's transform turns
    // it into the local move that lands the corner there, which is its inverse applied to the
    // wanted offset.
    var wanted = frame.right * (input.position.x * scaleX)
        + frame.up * ((input.position.y - 0.5) * scaleY * material.picture.x)
        + pictureMiddle(scaleX, scaleY);
// <relief>
    // The corner moves along its ray from the eye, which in a mirror's view stands away from the
    // origin of the object's matrix. The move keeps the corner in front of the eye.
    if (material.cells.w > 0.0 && fromCamera()) {
        let ray = m[3].xyz + wanted - engine_frame.camera_position.xyz;
        let far = max(length(ray), 1e-6);
        wanted -= ray * (min(reliefAt(input.uv, eye, scaleY), 0.5 * far) / far);
    }
// </relief>
    let columnZ = m[2].xyz;
    // The local point that lands there, less the vertex's own local point: the offset.
    return vec3f(
        dot(columnX, wanted) / (scaleX * scaleX),
        dot(columnY, wanted) / (scaleY * scaleY),
        dot(columnZ, wanted) / max(dot(columnZ, columnZ), 1e-12),
    ) - input.position;
}

/// The three cells of the atlas nearest the direction toward the eye, and the weights of the
/// square's triangle that holds the direction. One view draws the nearest cell alone.
struct Cells {
    a: vec2f,
    b: vec2f,
    c: vec2f,
    wa: f32,
    wb: f32,
    wc: f32,
}

fn cellsOf(at: vec2f) -> Cells {
    let base = floor(at);
    let f = at - base;
    var out: Cells;
    // The two triangles of the square between four views, with the weights of its corners.
    if (f.x + f.y <= 1.0) {
        out.a = base + vec2f(0.0, 0.0);
        out.b = base + vec2f(1.0, 0.0);
        out.c = base + vec2f(0.0, 1.0);
        out.wa = 1.0 - f.x - f.y;
        out.wb = f.x;
        out.wc = f.y;
    } else {
        out.a = base + vec2f(1.0, 0.0);
        out.b = base + vec2f(0.0, 1.0);
        out.c = base + vec2f(1.0, 1.0);
        out.wa = 1.0 - f.y;
        out.wb = 1.0 - f.x;
        out.wc = f.x + f.y - 1.0;
    }
    return out;
}

/// The turn that lays the card's point on the picture of the view from straight above, in the
/// card's texture coordinates. That view has no upright: the bake lays its picture with the tree's
/// +x up and +z to the right. The card's right is level and its up leans away from the eye, as the
/// vertex offset lays the quad, so the point turns by the eye's heading in the tree's frame. The
/// picture's width over its height scales the turn between the two axes.
fn topTurn() -> mat2x2f {
    let m = object.worldMatrix;
    let right = cardFrame(eyeDirection(m[3].xyz)).right;
    let heading = directionOf(cross(right, vec3f(0.0, 1.0, 0.0)));
    let aspect = length(m[0].xyz) / max(length(m[1].xyz) * material.picture.x, 1e-6);
    return mat2x2f(-heading.x, heading.z * aspect, -heading.z / aspect, -heading.x);
}

/// The cells nearest the direction toward the eye, in the tree's frame, and the weights of each.
fn cellsAt(eye: vec3f) -> Cells {
    let cells = material.cells.xy;
    // Where the direction falls among the views, counted from the top left. The views stand on the
    // grid's lines, which span the whole square.
    let at = (viewPlace(directionOf(eye)) * 0.5 + vec2f(0.5)) * max(cells - vec2f(1.0), vec2f(0.0));
    if (material.cells.z > 0.5) {
        let nearest = clamp(round(at), vec2f(0.0), max(cells - vec2f(1.0), vec2f(0.0)));
        var one: Cells;
        one.a = nearest;
        one.b = nearest;
        one.c = nearest;
        one.wa = 1.0;
        one.wb = 0.0;
        one.wc = 0.0;
        return one;
    }
    return cellsOf(at);
}

/// The direction toward the eye in the tree's own frame: the world direction turned by the tree's
/// turn. The cell pick and the light read the tree's frame, never the card's, so a camera that
/// moves around a tree does not turn the tree's light with it.
fn directionOf(eye: vec3f) -> vec3f {
    let turn = object.values.x;
    return vec3f(
        cos(turn) * eye.x - sin(turn) * eye.z,
        eye.y,
        sin(turn) * eye.x + cos(turn) * eye.z,
    );
}

/// The colours of the cells nearest the direction toward the eye, as `colorOf` gives them. One view
/// reads its cell alone, and the three carry it, so the blend costs three reads a point and one view
/// costs one.
fn cardColors(reads: array<Read, 3>) -> array<vec4f, 3> {
    if (material.cells.z > 0.5) {
        let color = colorOf(reads[0]);
        return array<vec4f, 3>(color, color, color);
    }
    return array<vec4f, 3>(colorOf(reads[0]), colorOf(reads[1]), colorOf(reads[2]));
}

/// Each view's distance from its outline at a point, times the view's weight. Their sum is the
/// card's own distance: more than one half inside its outline and less outside.
fn weighted(inside: Cells, stored: array<vec4f, 3>) -> vec3f {
    return vec3f(
        stored[0].w * inside.wa,
        stored[1].w * inside.wb,
        stored[2].w * inside.wc,
    );
}

/// The stored surfaces of the cells nearest the direction toward the eye. One view reads its cell
/// alone, and the three carry it.
fn cardSurfaces(reads: array<Read, 3>) -> array<vec4f, 3> {
    if (material.cells.z > 0.5) {
        let stored = surfaceOf(reads[0]);
        return array<vec4f, 3>(stored, stored, stored);
    }
    return array<vec4f, 3>(surfaceOf(reads[0]), surfaceOf(reads[1]), surfaceOf(reads[2]));
}

/// How far in front of the card's own shadow caster a lookup reads at the least, as a share of the
/// object's half depth. It covers the shadow map's rounding and the lookup's own bias.
const CAST_CLEARANCE: f32 = 0.06;

/// How far a shadow lookup at `at`, a point of the shown surface relative to the camera as the
/// object's matrix is, moves toward the sun to read from in front of the card's own shadow caster.
/// That caster is a flat sheet through the picture's middle, square to the sun, so a point on the
/// sun's side of it stays where it is. The move follows the sun's ray: it keeps the point's place in
/// the shadow map and changes only the depth that the map's casters compare with. It never passes
/// `radius`, the object's half depth, so whatever stands between the object and the sun still shades
/// the card.
fn clearOfOwnCast(at: vec3f, radius: f32) -> vec3f {
    let toSun = -engine_frame.sun_direction.xyz;
    let m = object.worldMatrix;
    let middle = m[3].xyz + pictureMiddle(length(m[0].xyz), length(m[1].xyz));
    return toSun * clamp(radius * CAST_CLEARANCE - dot(at - middle, toSun), 0.0, radius);
}

/// The unit normal that takes the sun's light as the mean of all the leaves that a point covers does.
/// `mean` is their mean normal, which is shorter the more the leaves differ, and `normal` is its unit
/// direction. Leaves that face apart take less of the sun together than one flat surface, so the
/// normal leans away from the sun until its light is that of the mean.
fn sunlitNormal(mean: vec3f, normal: vec3f) -> vec3f {
    let toSun = -engine_frame.sun_direction.xyz;
    let light = clamp(dot(mean, toSun), 0.0, 1.0);
    let across = normal - toSun * dot(normal, toSun);
    let reach = length(across);
    let turned = toSun * light + across * (sqrt(1.0 - light * light) / max(reach, 1e-4));
    return select(normal, normalize(turned), light > 0.0 && reach > 1e-4);
}

/// How much of a point is leaf, from 0 to 1, by its linear color. The bake fits the mask to the colors
/// of the leaves and of the wood, over each color's shares, so a shaded leaf still counts as a leaf.
fn leafPart(color: vec3f) -> f32 {
    return saturate(dot(color, material.leafMask.xyz) / max(color.r + color.g + color.b, 1e-6));
}

/// How much of the sun reaches the leaves at a point that faces away from it. `ahead` is how far the
/// point stands from the picture's middle toward the sun, as a share of the object's half depth. The
/// crown's sunny side lets the light through whole, and its middle shades all that lies behind it.
/// `mean` is the leaves' mean normal: leaves that face apart let less through together, as they take
/// less on their front.
fn sunThroughCrown(ahead: f32, mean: vec3f) -> f32 {
    return saturate(ahead) * length(mean);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let turn = object.values.x;
    let cosTurn = cos(turn);
    let sinTurn = sin(turn);
    let eye = input.viewDirection;
    let inside = cellsAt(eye);
    let reads = readsOf(inside, eye.y, input.uv, dpdx(input.uv), dpdy(input.uv));
    let colors = cardColors(reads);
    let stored = cardSurfaces(reads);
    let distances = weighted(inside, stored);
    let distance = distances.x + distances.y + distances.z;
    // A mask cuts the distance itself and fades the cut by its change over the pixel. A card that
    // blends over the scene has no cut, so its alpha rises over one pixel about the outline.
    let edge = saturate((distance - 0.5) / max(fwidth(distance), 1e-4) + 0.5);
    s.alpha = select(distance, edge, material.picture.w > 0.5);
    let share = distances / max(distance, 1e-4);
    // The default surface holds the material's color, which is the cards' tint.
    let color = colors[0].rgb * share.x + colors[1].rgb * share.y + colors[2].rgb * share.z;
    s.baseColor *= color;
    s.diffuseTransmission *= leafPart(color);
    // Each stored normal is decoded into the tree's own frame. The blend of the three is the mean
    // normal of the leaves that the point covers, and the tree's turn takes it to the world. The
    // card's quad faces the eye, but the normal does not: a light that stands still lights the same
    // side of a tree from every camera.
    let treeEye = directionOf(eye);
    let normal = normalOf(reads[0], colors[0], stored[0], treeEye) * share.x
        + normalOf(reads[1], colors[1], stored[1], treeEye) * share.y
        + normalOf(reads[2], colors[2], stored[2], treeEye) * share.z;
    // A point that no view covers, or whose normals cancel, has no normal of its own and takes the
    // eye's direction. A card that blends draws such points, so the light there must stay finite.
    let squared = dot(normal, normal);
    let turned = vec3f(
        cosTurn * normal.x + sinTurn * normal.z,
        normal.y,
        -sinTurn * normal.x + cosTurn * normal.z,
    );
    s.normal = select(eye, turned * inverseSqrt(max(squared, 1e-8)), squared > 1e-8);
    s.ambientNormal = s.normal;
    s.diffuseNormal = sunlitNormal(turned, s.normal);
    // The card shows a surface that stands along the view from the picture's plane. The shadow lookup
    // reads that surface, not the card's triangles, and from in front of the card's own cast. The
    // stored depth spans a distance that grows with the card's height.
    let depth = stored[0].z * share.x + stored[1].z * share.y + stored[2].z * share.z;
    if (material.cells.w > 0.0) {
        let radius = 0.5 * material.cells.w * length(object.worldMatrix[1].xyz);
        let m = object.worldMatrix;
        let middle = m[3].xyz + pictureMiddle(length(m[0].xyz), length(m[1].xyz));
        let facing = eyeDirection(m[3].xyz);
        let place = input.relativePosition;
        // The least cosine keeps a ray that runs along the plane from meeting it far away.
        let toPlane = dot(middle - place, facing) / max(dot(eye, facing), 0.1);
        let shown = place + eye * (toPlane + radius * (1.0 - 2.0 * depth));
        s.shadowOffset = shown - place + clearOfOwnCast(shown, radius);
        // The sun meets a point that faces away from it only through the crown.
        let toSun = -engine_frame.sun_direction.xyz;
        if (dot(s.normal, toSun) < 0.0) {
            s.sunlight = sunThroughCrown(dot(shown - middle, toSun) / radius, normal);
        }
    }
    return s;
}

/// The opacity of the card at a point, which the card's shadow caster tests: the blended distance
/// from the outline, seen from the light. A shadow pass draws the card toward the light, so its
/// caster cuts the crown's shape out of the shadow.
fn coverage(input: SurfaceInput) -> f32 {
    let inside = cellsAt(input.viewDirection);
    let climb = input.viewDirection.y;
    let reads = readsOf(inside, climb, input.uv, dpdx(input.uv), dpdy(input.uv));
    let distances = weighted(inside, cardSurfaces(reads));
    return distances.x + distances.y + distances.z;
}
