// The impostor cards' surface: a quad that faces the eye about the object's vertical axis, with the
// world's up kept upright in its plane, drawn from the three atlas views nearest the direction from
// the card toward the eye, and lit by the scene's lights from the normal that the bake stored. The
// views cover the upper half of the sphere, from the horizon to straight up, as `impostorFrame`
// places them. The bake holds two atlases of the same grid of views: the colour, in sRGB, and a
// surface atlas whose red and green hold the octahedral code of the view's normal, its blue the
// depth from the view's front to its back, and its alpha the coverage.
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
// sun puts it. The surface atlas stores each normal in the tree's local frame, so a turned copy
// lights as its mesh does from every camera.
//
// The colour, the normal and the depth blend the three views by their weights. The outline does
// not: a cut of the blended coverage would keep one view's outline and jump to the next one's as
// the weights pass a half. Each pixel takes its coverage from one of the three views instead,
// picked by its weight against a threshold that changes from pixel to pixel. So the share of the
// pixels that each view's outline cuts follows its weight, and the card's cover changes smoothly
// as the eye moves between views.
//
// The card's shadow caster tests the coverage at the direction toward the light, from one of the
// three cells picked the same way, so the shadow has the crown's shape rather than the quad's. A
// card that receives shadows reads them where the stored depth puts the surface that it shows, so
// its own cast does not fall on it.

var impostorColor: texture_2d<f32>;
var impostorSurface: texture_2d<f32>;

struct Uniforms {
    // x and y: the cells of the atlas across and down. z: 1 draws the nearest view alone, 0 blends
    // the three nearest. w: the distance that the surface atlas's stored depth spans on a card one
    // unit tall, or 0 to read the card's own plane for the shadow lookup.
    cells: vec4f,
    // x: how many times taller a view's picture is than the card's height. A bake leaves room for
    // the object from every view, and a painted picture fills the card.
    picture: vec4f,
    // x and z: the picture's middle across and along the object, as a share of the card's width.
    // y: the middle up the object, as a share of the card's height. The card turns it by the
    // object's turn and scales it with the card, so the picture's middle stands where the bake
    // centred it, on the middle of the object's bounds.
    offset: vec4f,
}

/// The sign of a number, with 0 counted as positive, so the fold sends each back direction home.
fn signOf(n: f32) -> f32 {
    return select(-1.0, 1.0, n >= 0.0);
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

/// Where a cell's picture holds the card's point in the atlas, and the point's steps across the
/// screen there, which the reads take as their gradients.
struct Read {
    at: vec2f,
    gx: vec2f,
    gy: vec2f,
}

/// Where a cell's picture holds the card's point. A direction on the square's far edge names a
/// cell past the grid at no weight, which reads the nearest cell's picture. The view from straight
/// above has no upright, so the point turns by `top` about the picture's middle before that view
/// reads it; every other view stands upright, as the card does. The gradients of the card's
/// texture coordinates arrive from the caller, so the reads are legal in the branch that draws one
/// view.
fn readOf(cell: vec2f, uv: vec2f, gx: vec2f, gy: vec2f, top: mat2x2f) -> Read {
    let cells = material.cells.xy;
    let inside = clamp(cell, vec2f(0.0), max(cells - vec2f(1.0), vec2f(0.0)));
    var turn = mat2x2f(1.0, 0.0, 0.0, 1.0);
    if (all(cells > vec2f(1.0)) && all(inside * 2.0 == cells - vec2f(1.0))) {
        turn = top;
    }
    let point = clamp(vec2f(0.5) + turn * (uv - vec2f(0.5)), vec2f(0.0), vec2f(1.0));
    return Read(cellAt(inside, cells, point), (turn * gx) / cells, (turn * gy) / cells);
}

/// The reads of the three cells nearest the direction toward the eye. One view reads its cell
/// alone.
fn readsOf(inside: Cells, uv: vec2f, gx: vec2f, gy: vec2f) -> array<Read, 3> {
    let top = topTurn();
    let a = readOf(inside.a, uv, gx, gy, top);
    if (material.cells.z > 0.5) {
        return array<Read, 3>(a, a, a);
    }
    return array<Read, 3>(a, readOf(inside.b, uv, gx, gy, top), readOf(inside.c, uv, gx, gy, top));
}

/// The colour of a cell at a read, as the atlas holds it.
fn colorOf(read: Read) -> vec4f {
    return textureSampleGrad(impostorColor, impostorColorSampler, read.at, read.gx, read.gy);
}

/// The stored surface of a cell at a read: the octahedral code of its normal in red and green, its
/// depth in blue and its coverage in alpha.
fn surfaceOf(read: Read) -> vec4f {
    return textureSampleGrad(impostorSurface, impostorSurfaceSampler, read.at, read.gx, read.gy);
}

/// The unit direction that an octahedral code names, the inverse of the fold.
fn octahedralDirection(code: vec2f) -> vec3f {
    let z = 1.0 - abs(code.x) - abs(code.y);
    var n: vec3f;
    if (z >= 0.0) {
        n = vec3f(code.x, code.y, z);
    } else {
        n = vec3f((1.0 - abs(code.y)) * signOf(code.x), (1.0 - abs(code.x)) * signOf(code.y), z);
    }
    return normalize(n);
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

fn vertexOffset(input: VertexInput) -> vec3f {
    let m = object.worldMatrix;
    let columnX = m[0].xyz;
    let columnY = m[1].xyz;
    let scaleX = max(length(columnX), 1e-6);
    let scaleY = max(length(columnY), 1e-6);
    // The direction from the card toward the eye, which the frame's camera gives.
    let frame = cardFrame(eyeDirection(m[3].xyz));
    // The corner's place across the card and up it, in the world. The instance's transform turns
    // it into the local move that lands the corner there, which is its inverse applied to the
    // wanted offset.
    // The picture's middle stands where the bake centred it: on the middle of the object's bounds,
    // turned by the object's own turn and scaled with the card. A crown that leans off its trunk
    // then shows its picture over the crown, and a root below the origin is placed below it.
    let turn = object.values.x;
    let cosTurn = cos(turn);
    let sinTurn = sin(turn);
    let middle = vec3f(
        (cosTurn * material.offset.x + sinTurn * material.offset.z) * scaleX,
        material.offset.y * scaleY,
        (-sinTurn * material.offset.x + cosTurn * material.offset.z) * scaleX,
    );
    let wanted = frame.right * (input.position.x * scaleX)
        + frame.up * ((input.position.y - 0.5) * scaleY * material.picture.x)
        + middle;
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

/// A threshold from 0 to 1 for the cell of a grid at `place`: interleaved gradient noise (Jorge
/// Jimenez), whose values spread evenly over every few neighbouring cells.
fn pickThreshold(place: vec2f) -> f32 {
    let p = floor(place);
    return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

/// Which of the three nearest cells gives the point its outline, by the threshold of the grid's cell
/// at `place`: the first while the threshold lies under the first weight, the second under the
/// first two, else the third. So each view cuts its weight's share of the grid, and one view cuts
/// it all.
fn pickOf(inside: Cells, place: vec2f) -> u32 {
    let t = pickThreshold(place);
    return select(select(2u, 1u, t < inside.wa + inside.wb), 0u, t < inside.wa);
}

/// The place of the card's point at `uv` on its picture's texels, the same texel in every view. A
/// pattern on the picture moves with the card, where one on the screen holds still under it.
fn pictureTexel(uv: vec2f) -> vec2f {
    return uv * vec2f(textureDimensions(impostorColor)) / material.cells.xy;
}

/// The read of the cell that `pickOf` picks.
fn pickedRead(reads: array<Read, 3>, pick: u32) -> Read {
    if (pick == 0u) {
        return reads[0];
    }
    if (pick == 1u) {
        return reads[1];
    }
    return reads[2];
}

/// The colour of the card at a point, from the reads of the cells nearest the direction toward the
/// eye: the blend of the three by their weights, with the alpha of the cell that `pick` names. One
/// view reads its cell alone, so the blend costs three reads a point and one costs one.
fn cardColor(inside: Cells, reads: array<Read, 3>, pick: u32) -> vec4f {
    if (material.cells.z > 0.5) {
        return colorOf(reads[0]);
    }
    let a = colorOf(reads[0]);
    let b = colorOf(reads[1]);
    let c = colorOf(reads[2]);
    var alpha = select(select(c.a, b.a, pick == 1u), a.a, pick == 0u);
    return vec4f(a.rgb * inside.wa + b.rgb * inside.wb + c.rgb * inside.wc, alpha);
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

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let turn = object.values.x;
    let cosTurn = cos(turn);
    let sinTurn = sin(turn);
    let eye = input.viewDirection;
    let inside = cellsAt(eye);
    let reads = readsOf(inside, input.uv, dpdx(input.uv), dpdy(input.uv));
    let place = input.fragCoord.xy;
    let color = cardColor(inside, reads, pickOf(inside, place));
    s.baseColor = color.rgb;
    s.alpha = color.a;
    // Each stored normal is decoded in the tree's local frame, whose x and y lie across and up the
    // tree and whose z points along it. The blend of the three is the tree's normal, and the tree's
    // turn takes it to the world. The card's quad faces the eye, but the normal does not: a light
    // that stands still lights the same side of a tree from every camera.
    let stored = cardSurfaces(reads);
    // The atlas holds each code as a byte from 0 to 1, so it reads back into -1 to 1 first.
    let normal = octahedralDirection(stored[0].xy * 2.0 - vec2f(1.0)) * inside.wa
        + octahedralDirection(stored[1].xy * 2.0 - vec2f(1.0)) * inside.wb
        + octahedralDirection(stored[2].xy * 2.0 - vec2f(1.0)) * inside.wc;
    s.normal = normalize(vec3f(
        cosTurn * normal.x + sinTurn * normal.z,
        normal.y,
        -sinTurn * normal.x + cosTurn * normal.z,
    ));
    // The card shows a surface that stands along the view from its own plane. The shadow lookup
    // reads that surface, not the plane, so the card's own cast does not fall on it. The stored
    // depth spans a distance that grows with the card's height.
    let depth = stored[0].z * inside.wa + stored[1].z * inside.wb + stored[2].z * inside.wc;
    if (material.cells.w > 0.0) {
        let span = material.cells.w * length(object.worldMatrix[1].xyz);
        s.shadowOffset = eye * (span * (0.5 - depth));
    }
    return s;
}

/// The opacity of the card at a point, which the card's shadow caster tests: the coverage of the
/// cell that the point picks from the three nearest the direction toward the light, a single read.
/// A shadow pass draws the card toward the light, so its caster cuts the crown's shape out of the
/// shadow. The pick follows the picture's texels, not the camera's pixels, so the shadow holds
/// still while the camera moves.
fn coverage(input: SurfaceInput) -> f32 {
    let inside = cellsAt(input.viewDirection);
    let reads = readsOf(inside, input.uv, dpdx(input.uv), dpdy(input.uv));
    return colorOf(pickedRead(reads, pickOf(inside, pictureTexel(input.uv)))).a;
}
