//! Custom materials: WGSL functions that the engine's standard material template calls, such as a
//! surface function. The build adds the functions after the template's last line and builds every
//! variant of the template, each with the shader def of every function the WGSL declares. The
//! functions then share the template's lighting, and every GPU path, with the standard material.
//! A `struct Uniforms` in the WGSL declares the material's uniforms: the build then adds the
//! function that loads them after the WGSL, and builds with the shader def CUSTOM_UNIFORMS.
//! Module-scope `var name: texture_2d<f32>;` lines declare its textures (see [`crate::textures`]):
//! the build binds them after the WGSL, gives each texture function the texture's layer, and
//! builds with the shader def CUSTOM_TEXTURES, which loads the layers. WGSL that calls
//! `sceneDepth` or `sceneDistance` builds with SCENE_DEPTH, which binds the copy of the scene's
//! depth in the shading builds alone: the caster, motion and pick builds use stand-ins, as they
//! read no surface. A `fn coverage` declares the opacity that the material's shadow caster tests,
//! so a card cuts its own shape out of its shadow: its caster builds then keep the mask bit and run
//! that function in a fragment stage. WGSL with a `@vertex` and a `@fragment` entry point is a full
//! shader instead: the build makes the variants that the engine's mesh templates need of it on its
//! own, for WebGPU and for WebGL2 with and without the draw index. Either way, the output says
//! which vertex attributes the vertex stage reads, which a mesh needs to draw with the material.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use null3d_gpu::drawlist::vertex;

use crate::library::Added;
use crate::manifest::{Manifest, Pipeline, Shader, Target, Variant};
use crate::position::locate;
use crate::scan::{Token, find_function, tokenize};
use crate::textures::{self, Texture, TextureOwner};
use crate::uniforms::{self, Owner, Uniform};
use crate::{
    BuildError, Compiler, Inputs, MANIFEST_PATH, ModuleSource, Position, Problem, VariantOutput,
    every_bit, features, listed_words,
};

/// The shader def that makes the template load a custom material's uniforms.
const UNIFORMS_DEF: &str = "CUSTOM_UNIFORMS";
/// The shader def that makes the template load the layers of a custom material's textures.
const TEXTURES_DEF: &str = "CUSTOM_TEXTURES";
/// The shader def that puts the joint texture's group after the template's own groups on WebGPU:
/// after the maps' group, or after the scene depth's.
const JOINTS_AFTER_MAPS_DEF: &str = "JOINTS_AFTER_MAPS";
/// The shader def that puts the joint texture's group after both the maps' group and the scene
/// depth's, which a material with textures that reads the depth binds.
const JOINTS_AFTER_SCENE_DEF: &str = "JOINTS_AFTER_SCENE";
/// The shader def that binds the copy of the camera's opaque depth for a custom material's
/// surface function, which reads it through `sceneDepth` and `sceneDistance`.
const SCENE_DEPTH_DEF: &str = "SCENE_DEPTH";
/// The shader def that gives a caster, motion or pick build stand-ins for the scene's depth
/// functions, which the material's WGSL may call where no surface is shaded.
const SCENE_DEPTH_STUB_DEF: &str = "SCENE_DEPTH_STUB";
/// The permutation bit of the lit templates' builds that shade area lights, which every build of a
/// custom material holds as a shader def instead.
const AREA_LIGHTS: &str = "AREA_LIGHTS";

/// A function that a custom material's WGSL may declare for the template to call.
struct Hook {
    name: &'static str,
    /// The shader def that makes the template call it.
    def: &'static str,
    /// The types of its parameters, in order.
    params: &'static [&'static str],
    /// The type it returns.
    returns: &'static str,
    /// Its signature, as messages show it.
    signature: &'static str,
}

/// The functions a custom material's WGSL may declare.
const HOOKS: [Hook; 5] = [
    Hook {
        name: "surface",
        def: "CUSTOM_SURFACE",
        params: &["SurfaceInput"],
        returns: "Surface",
        signature: "fn surface(input: SurfaceInput) -> Surface",
    },
    Hook {
        name: "vertexOffset",
        def: VERTEX_OFFSET_DEF,
        params: &["VertexInput"],
        returns: "vec3f",
        signature: "fn vertexOffset(input: VertexInput) -> vec3f",
    },
    Hook {
        name: "lobe",
        def: "CUSTOM_LOBE",
        params: &["LobeInput"],
        returns: "vec3f",
        signature: "fn lobe(input: LobeInput) -> vec3f",
    },
    Hook {
        name: "coverage",
        def: COVERAGE_DEF,
        params: &["SurfaceInput"],
        returns: "f32",
        signature: "fn coverage(input: SurfaceInput) -> f32",
    },
    Hook {
        name: "unlit",
        def: UNLIT_DEF,
        params: &["SurfaceInput"],
        returns: "vec4f",
        signature: "fn unlit(input: SurfaceInput) -> vec4f",
    },
];

/// The shader def that makes the template show a custom material's own color, which its `unlit`
/// function gives, with no lights, shadows or reflections.
const UNLIT_DEF: &str = "CUSTOM_UNLIT";

/// The functions that only a lit surface uses, which a material that shows its own color declares
/// in vain.
const LIT_ONLY: [&str; 2] = ["surface", "lobe"];

/// The shader def that makes the template call a custom material's vertex offset.
const VERTEX_OFFSET_DEF: &str = "CUSTOM_VERTEX_OFFSET";
/// The shader def that makes a custom material's shadow caster test the material's coverage.
const COVERAGE_DEF: &str = "CUSTOM_COVERAGE";
/// The shader def that makes a masked build return the surface's alpha for the camera's depth
/// prepass, which keeps only the fragments that the alpha test or alpha to coverage keeps.
const PREPASS_COVERAGE_DEF: &str = "PREPASS_COVERAGE";
/// A field of the surface that only WGSL which names it pays for: naming it adds a shader def to
/// the material's builds, never a permutation bit, so the material keeps its count of builds and
/// every other build keeps its text.
struct SurfaceField {
    /// The field's name.
    field: &'static str,
    /// The shader def that makes the template declare the field and act on it.
    def: &'static str,
}

/// The surface's fields that only WGSL which names them gets: a normal for the diffuse and ambient
/// light, a normal for the sky's light alone, the switch that joins the surface's occlusion with
/// screen-space occlusion by the smaller of the two, how much that occlusion shades direct light, the
/// place where lamps light the surface, the
/// fade of a light where the mesh turns away from it, the color of the light that passes through it,
/// the share of the sun's light that the surface's own relief lets through, and the side of a thin
/// surface that the light from behind it shows on.
const SURFACE_FIELDS: [SurfaceField; 9] = [
    SurfaceField {
        field: "diffuseNormal",
        def: "CUSTOM_DIFFUSE_NORMAL",
    },
    SurfaceField {
        field: "ambientNormal",
        def: "CUSTOM_AMBIENT_NORMAL",
    },
    SurfaceField {
        field: "occlusionByMinimum",
        def: "CUSTOM_OCCLUSION_MINIMUM",
    },
    SurfaceField {
        field: "occlusionDirect",
        def: "CUSTOM_OCCLUSION_DIRECT",
    },
    SurfaceField {
        field: "lampOffset",
        def: "CUSTOM_LAMP_OFFSET",
    },
    SurfaceField {
        field: "faceShade",
        def: "CUSTOM_FACE_SHADE",
    },
    SurfaceField {
        field: "transmissionColor",
        def: "CUSTOM_TRANSMISSION_COLOR",
    },
    SurfaceField {
        field: "sunlight",
        def: "CUSTOM_SUNLIGHT",
    },
    SurfaceField {
        field: "diffuseTransmissionNormal",
        def: "CUSTOM_DIFFUSE_TRANSMISSION_NORMAL",
    },
];

/// `defs` without the def that binds the scene's depth, which only the shading builds read: a
/// caster, a motion or a pick build draws no surface function, so it takes no depth group.
fn without_scene_depth(defs: &[String]) -> Vec<String> {
    // A build with only the scene depth takes no group after the frame's once the depth is gone, so
    // its joint texture goes back to the group after the frame's. A build with textures keeps the
    // group that the maps take, and loses the depth's group from before the joint texture. A build
    // that shaded a surface gets stand-ins for the functions that its WGSL may call, so the WGSL
    // still builds where no surface runs.
    let textures = defs.iter().any(|def| def == TEXTURES_DEF);
    let shaded = defs.iter().any(|def| def == SCENE_DEPTH_DEF);
    let mut out: Vec<String> = defs
        .iter()
        .filter(|def| {
            !matches!(
                def.as_str(),
                SCENE_DEPTH_DEF | JOINTS_AFTER_SCENE_DEF | JOINTS_AFTER_MAPS_DEF
            )
        })
        .cloned()
        .collect();
    // With the depth's group gone, the maps' group is the last before the joint texture, and the
    // frame's alone where the material has no textures.
    if textures {
        out.push(JOINTS_AFTER_MAPS_DEF.to_owned());
    }
    out.sort();
    if shaded {
        out.push(SCENE_DEPTH_STUB_DEF.to_owned());
    }
    out
}

/// The bits of a custom material's shading builds that its shadow caster builds keep: the draw
/// index, skins on WebGL2, and the thinning of leaf cards, so its shadow thins as its surface does.
const CASTER_KEEPS: [&str; 3] = ["DRAW_INDEX", "SKIN", "CARDS"];

/// The bits of a custom material's shading builds that its shadow caster builds keep beside the
/// ones every caster keeps: row values, which a vertex offset may read, and the mask that the
/// caster's fragment stage tests, with the vertex color its surface input reads.
const CASTER_MASK_KEEPS: [&str; 3] = ["ROW_VALUES", "ALPHA_MASK", "VERTEX_COLOR"];

/// The same bits for a material whose WGSL sets the surface's alpha, which also keeps the alpha
/// hash where the material tests its mask that way.
const CASTER_ALPHA_KEEPS: [&str; 4] = ["ROW_VALUES", "ALPHA_MASK", "ALPHA_HASH", "VERTEX_COLOR"];

/// The variant of a custom material's shadow caster builds beside one of its shading variants:
/// the same defs and targets, every build with the CASTER bit, and with or without CASTER_OFFSET
/// for casters that draw their back faces. The material's vertex offset then moves its shadow as it
/// moves its surface. A material that names the coverage of its shadow, or sets the surface's
/// alpha, casts a masked shadow whose fragment stage tests that opacity.
fn caster_variant(shading: &Variant, alpha: bool, coverage: bool) -> Variant {
    let keeps: &[&str] = if alpha {
        &CASTER_ALPHA_KEEPS
    } else if coverage {
        &CASTER_MASK_KEEPS
    } else {
        &["ROW_VALUES"]
    };
    let mut permutations: Vec<String> = shading
        .permutations
        .iter()
        .filter(|bit| CASTER_KEEPS.contains(&bit.as_str()) || keeps.contains(&bit.as_str()))
        .cloned()
        .collect();
    permutations.extend(["CASTER_OFFSET", "CASTER"].map(str::to_owned));
    Variant {
        defs: without_scene_depth(&shading.defs),
        permutations,
        required: vec!["CASTER".to_owned()],
        targets: shading.targets.clone(),
    }
}

/// The variant of a custom material's shadow tint caster builds beside its shadow caster builds:
/// the same defs and targets, with the TINT bit that writes the material's transmitted color.
fn tint_caster_variant(caster: &Variant) -> Variant {
    let mut permutations = caster.permutations.clone();
    permutations.push("TINT".to_owned());
    let mut required = caster.required.clone();
    required.push("TINT".to_owned());
    Variant {
        defs: caster.defs.clone(),
        permutations,
        required,
        targets: caster.targets.clone(),
    }
}

/// The variant of a custom material's depth prepass builds beside one of its shading variants: the
/// same bits, every build with the PREPASS bit, and a fragment stage that keeps a fragment only
/// where the mask keeps every sample of it, writes its depth for all of them and draws no light.
/// Only a masked build makes one, and only where the material cuts its own shape, with a coverage
/// function or the surface's alpha. The build draws on WebGPU alone, where the camera's prepass
/// keeps a color that its pipelines name.
fn prepass_variant(shading: &Variant) -> Option<Variant> {
    let masked = shading.permutations.iter().any(|bit| bit == "ALPHA_MASK");
    if !masked || !shading.targets.contains(&Target::Wgsl) {
        return None;
    }
    let mut permutations = shading.permutations.clone();
    permutations.push("PREPASS".to_owned());
    let mut defs = without_scene_depth(&shading.defs);
    defs.push(PREPASS_COVERAGE_DEF.to_owned());
    defs.sort();
    Some(Variant {
        defs,
        permutations,
        required: vec!["ALPHA_MASK".to_owned(), "PREPASS".to_owned()],
        targets: vec![Target::Wgsl],
    })
}

/// The bits of a custom material's shading builds that its motion builds keep: the draw index, and
/// the thinning of leaf cards.
const MOTION_KEEPS: [&str; 2] = ["DRAW_INDEX", "CARDS"];

/// The bits of a custom material's shading builds that its motion builds keep beside the draw
/// index: row values, and the mask that the motion's fragment stage tests, with the vertex color
/// its surface input reads.
const MOTION_MASK_KEEPS: [&str; 3] = ["ROW_VALUES", "ALPHA_MASK", "VERTEX_COLOR"];

/// The same bits for a material whose WGSL sets the surface's alpha, which also keeps the alpha
/// hash where the material tests its mask that way.
const MOTION_ALPHA_KEEPS: [&str; 4] = ["ROW_VALUES", "ALPHA_MASK", "ALPHA_HASH", "VERTEX_COLOR"];

/// The variant of a custom material's motion builds beside one of its shading variants: the same
/// defs and targets, every build with the MOTION bit. The motion pass then draws the motion of the
/// material's vertex offset, as the material's sway moves its surface, and a material that names
/// the opacity of its motion cuts its holes (decision record D-140).
fn motion_variant(shading: &Variant, alpha: bool, coverage: bool) -> Variant {
    let keeps: &[&str] = if alpha {
        &MOTION_ALPHA_KEEPS
    } else if coverage {
        &MOTION_MASK_KEEPS
    } else {
        &["ROW_VALUES"]
    };
    let mut permutations: Vec<String> = shading
        .permutations
        .iter()
        .filter(|bit| MOTION_KEEPS.contains(&bit.as_str()) || keeps.contains(&bit.as_str()))
        .cloned()
        .collect();
    permutations.push("MOTION".to_owned());
    Variant {
        defs: without_scene_depth(&shading.defs),
        permutations,
        required: vec!["MOTION".to_owned()],
        targets: shading.targets.clone(),
    }
}

/// The bits of a custom material's shading builds that its pick builds keep: the draw index, and
/// what moves vertices or a vertex offset may read, skins, row values and the thinning of leaf
/// cards.
const PICK_KEEPS: [&str; 4] = ["DRAW_INDEX", "SKIN", "ROW_VALUES", "CARDS"];

/// The variant of a custom material's pick builds beside one of its shading variants: the same
/// defs with the instance's ids, which the fragment shader writes, and every build with the PICK
/// bit. The material's vertex offset then moves the object in GPU picking as it moves its surface.
fn pick_variant(shading: &Variant) -> Variant {
    let mut defs = without_scene_depth(&shading.defs);
    if !defs.iter().any(|def| def == OBJECT_IDS_DEF) {
        defs.push(OBJECT_IDS_DEF.to_owned());
        defs.sort();
    }
    let mut permutations: Vec<String> = shading
        .permutations
        .iter()
        .filter(|bit| PICK_KEEPS.contains(&bit.as_str()))
        .cloned()
        .collect();
    permutations.push("PICK".to_owned());
    Variant {
        defs,
        permutations,
        required: vec!["PICK".to_owned()],
        targets: shading.targets.clone(),
    }
}

/// The shader defs of every custom material's build: the custom material's built-in values.
const CUSTOM_DEFS: [&str; 1] = ["CUSTOM"];

/// The value that holds a field which turns an input on.
#[derive(Clone, Copy)]
enum Holder {
    /// A value that the WGSL declares with one of these engine types: a function's parameter, or a
    /// variable or structure member written with its type. A field of the same name in a value of
    /// the WGSL's own types turns nothing on, so a helper's frame may name its `tangent`.
    Typed(&'static [&'static str]),
    /// The engine's module-scope value of this name.
    Named(&'static str),
}

/// The engine's inputs of both the surface and the vertex offset functions.
const SURFACE_AND_VERTEX_INPUTS: &[&str] = &["SurfaceInput", "VertexInput"];

/// The engine's input of the vertex offset function.
const VERTEX_INPUT: &[&str] = &["VertexInput"];

/// An input of custom materials that costs something, which only WGSL that reads it gets.
struct Input {
    /// The shader def that makes the template fill it.
    def: &'static str,
    /// The fields whose reading turns it on, each after the value that holds it.
    fields: &'static [(Holder, &'static str)],
}

/// The shader def of the inputs that find an instance's index in its batch and its object's id.
const OBJECT_IDS_DEF: &str = "OBJECT_IDS";

/// The inputs that cost something: the second texture coordinates, a vertex attribute; the mesh's
/// vertex color, another vertex attribute, which a vertex offset reads as data; the instance's
/// index and the object's id, which the vertex shader finds in the table of object ranges; the
/// object's matrices, which pass to the fragment shader as three more values; the four-number
/// vertex record, a vertex attribute that a generated shape's vertex offset reads; and the mesh's
/// tangent, a vertex attribute that a foliage role packs a blade's keel in.
const INPUTS: [Input; 7] = [
    Input {
        def: "UV0",
        fields: &[(Holder::Typed(SURFACE_AND_VERTEX_INPUTS), "uv")],
    },
    Input {
        def: "CUSTOM_UV1",
        fields: &[(Holder::Typed(SURFACE_AND_VERTEX_INPUTS), "uv1")],
    },
    Input {
        def: "CUSTOM_VERTEX_COLOR",
        fields: &[(Holder::Typed(VERTEX_INPUT), "colors")],
    },
    Input {
        def: OBJECT_IDS_DEF,
        fields: &[
            (Holder::Typed(SURFACE_AND_VERTEX_INPUTS), "instance"),
            (Holder::Named("object"), "id"),
        ],
    },
    Input {
        def: "OBJECT_MATRICES",
        fields: &[
            (Holder::Named("object"), "worldMatrix"),
            (Holder::Named("object"), "normalMatrix"),
        ],
    },
    Input {
        def: "CUSTOM_TARGET",
        fields: &[(Holder::Typed(VERTEX_INPUT), "vertexRecord")],
    },
    Input {
        def: "CUSTOM_TANGENT",
        fields: &[(Holder::Typed(VERTEX_INPUT), "tangent")],
    },
];

/// The functions that the template defines when the build binds the copy of the scene's depth.
const SCENE_DEPTH_FUNCTIONS: [&str; 2] = ["sceneDepth", "sceneDistance"];

/// True when the WGSL calls the function `name`.
fn calls_function(tokens: &[Token], name: &str) -> bool {
    tokens
        .windows(2)
        .any(|pair| pair[0].text == name && pair[1].text == "(")
}

/// True when the WGSL calls one of the scene's depth functions, so its builds bind the copy.
fn calls_scene_depth(tokens: &[Token]) -> bool {
    SCENE_DEPTH_FUNCTIONS
        .iter()
        .any(|name| calls_function(tokens, name))
}

/// The fields of the built-in `frame` that differ from one frame to the next.
const TIME_FIELDS: [&str; 4] = ["time", "deltaTime", "index", "lastFrame"];

/// True when the WGSL may read the frame's time: a field of `frame` that changes with each frame,
/// all of `frame` under another name, or the clock that it comes from.
fn reads_time(tokens: &[Token]) -> bool {
    let named = ["FrameValues", "clock"];
    tokens.iter().any(|token| named.contains(&token.text))
        || TIME_FIELDS
            .iter()
            .any(|field| reads_field(tokens, field, |name| name == "frame"))
        || tokens.windows(3).any(|three| {
            three[1].text == "frame"
                && (three[2].text == "as" || three[0].text == "=" && three[2].text == ";")
        })
}

/// True when the WGSL reads `field` of a value: a `.` and the field's name, after a name that
/// `holds` accepts.
fn reads_field(tokens: &[Token], field: &str, holds: impl Fn(&str) -> bool) -> bool {
    tokens
        .windows(3)
        .any(|three| three[1].text == "." && three[2].text == field && holds(three[0].text))
}

/// The names that the WGSL declares with one of `types`: each name before a `:` and the type.
fn names_of_types<'a>(tokens: &[Token<'a>], types: &[&str]) -> Vec<&'a str> {
    tokens
        .windows(3)
        .filter(|three| three[1].text == ":" && types.contains(&three[2].text))
        .map(|three| three[0].text)
        .collect()
}

/// True when the WGSL reads `field` of a value that `holder` names.
fn reads_held_field(tokens: &[Token], holder: Holder, field: &str) -> bool {
    match holder {
        Holder::Typed(types) => {
            let names = names_of_types(tokens, types);
            reads_field(tokens, field, |name| names.contains(&name))
        }
        Holder::Named(value) => reads_field(tokens, field, |name| name == value),
    }
}

/// The defs of the inputs that cost something which the WGSL reads.
fn read_inputs(tokens: &[Token]) -> Vec<&'static str> {
    INPUTS
        .iter()
        .filter(|input| {
            input
                .fields
                .iter()
                .any(|&(holder, field)| reads_held_field(tokens, holder, field))
        })
        .map(|input| input.def)
        .collect()
}

/// The defs of the surface's fields that the WGSL names.
fn named_surface_fields(tokens: &[Token]) -> Vec<&'static str> {
    SURFACE_FIELDS
        .iter()
        .filter(|found| reads_field(tokens, found.field, |_| true))
        .map(|found| found.def)
        .collect()
}

/// What a problem in the template's own lines says after its message.
const TEMPLATE_NOTE: &str = "The problem is in the engine's standard material, which your WGSL joins. Check that your WGSL does not declare a name that the engine's code uses, or import a module whole under a name that it uses. Import the items you use by name instead, as in `#import null3d::noise::{fbm3}`.";

/// True when the function's parameters have the hook's types and it returns the hook's type.
fn has_signature(tokens: &[Token], hook: &Hook) -> bool {
    let Some(function) = find_function(tokens, hook.name) else {
        return false;
    };
    let params: Vec<&str> = tokens[function.params.clone()]
        .split(|token| token.text == ",")
        .filter(|param| !param.is_empty())
        .map(|param| match param {
            [_, colon, ty] if colon.text == ":" => ty.text,
            _ => "",
        })
        .collect();
    let returns: Vec<&str> = tokens[function.params.end + 1..function.body.start - 1]
        .iter()
        .map(|token| token.text)
        .collect();
    params == hook.params && returns == ["->", hook.returns]
}

/// The template that custom materials build with: the entry shader that the manifest marks with
/// `custom_materials = true`.
#[derive(Debug)]
pub struct MaterialTemplate {
    source: String,
    pipelines: BTreeMap<String, Pipeline>,
    variants: BTreeMap<String, Variant>,
}

impl MaterialTemplate {
    /// Finds the template in a manifest and its files.
    pub fn load(inputs: &Inputs) -> Result<Self, BuildError> {
        Self::marked(inputs, "custom materials", "custom_materials", |shader| {
            shader.custom_materials
        })
    }

    /// Finds the one shader of a manifest that `marked` picks, the template of `what`, which the
    /// manifest marks with `flag`.
    pub(crate) fn marked(
        inputs: &Inputs,
        what: &str,
        flag: &str,
        marked: impl Fn(&Shader) -> bool,
    ) -> Result<Self, BuildError> {
        let manifest = Manifest::parse(&inputs.manifest).map_err(|messages| {
            messages
                .into_iter()
                .map(|message| Problem::in_file(MANIFEST_PATH, message))
                .collect::<BuildError>()
        })?;
        let mut found = manifest
            .shaders
            .into_values()
            .filter(|shader| marked(shader));
        let (Some(shader), None) = (found.next(), found.next()) else {
            return Err(Problem::in_file(
                MANIFEST_PATH,
                format!("{what} need one template: mark exactly one shader with `{flag} = true`."),
            )
            .into());
        };
        let source = inputs.files.get(&shader.file).ok_or_else(|| {
            Problem::in_file(
                MANIFEST_PATH,
                format!(
                    "the template for {what}, \"{}\", does not exist.",
                    shader.file
                ),
            )
        })?;
        let mut source = source.clone();
        if !source.ends_with('\n') {
            source.push('\n');
        }
        Ok(Self {
            source,
            pipelines: shader.pipelines,
            variants: shader.variants,
        })
    }

    /// The lines of the template before the first line of the WGSL that joins it.
    fn lines(&self) -> u32 {
        self.source.bytes().filter(|&byte| byte == b'\n').count() as u32
    }

    /// The template's source, which ends with a line break.
    pub(crate) fn source(&self) -> &str {
        &self.source
    }

    /// The template's render pipelines.
    pub(crate) fn pipelines(&self) -> &BTreeMap<String, Pipeline> {
        &self.pipelines
    }

    /// The template's variants.
    pub(crate) fn variants(&self) -> &BTreeMap<String, Variant> {
        &self.variants
    }

    /// Points the problems of a build of the template with `own`, the WGSL that joined it after
    /// the template's last line from file `path`, at the lines of `own`. A problem in the
    /// template's own lines loses its place and gets `note`.
    pub(crate) fn place_problems(
        &self,
        errors: &mut BuildError,
        path: &str,
        own: &str,
        note: &str,
    ) {
        let before = self.lines();
        let own = own.bytes().filter(|&byte| byte == b'\n').count() as u32 + 1;
        for problem in &mut errors.problems {
            if problem.file.as_deref() != Some(path) {
                continue;
            }
            // A problem without a line, such as a GLSL writer's refusal of a WGSL form, can come
            // from the joined code as well as from the template, so it gets no note.
            match problem.line {
                None => {}
                Some(line) if line > before && line - before <= own => {
                    problem.line = Some(line - before);
                }
                Some(_) => {
                    problem.line = None;
                    problem.column = None;
                    problem.message = format!("{}\n{note}", problem.message);
                }
            }
        }
    }
}

/// The WGSL of a custom material, for [`Compiler::compile_material`].
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MaterialSource {
    /// The file the WGSL comes from, as messages name it.
    pub path: String,
    /// The WGSL: functions that the template calls, and anything they use.
    pub source: String,
    /// The share of the builds to make, or `None` for every build.
    #[serde(default)]
    pub share: Option<Share>,
    /// The permutation words of the project's shader list: only the builds whose word, or whose
    /// word without the bits that a device fixes, is listed are made. `None` makes every build.
    #[serde(default)]
    pub words: Option<BTreeSet<u32>>,
    /// The one build to make, in place of every build, as a page asks for it on the dev server.
    #[serde(default)]
    pub build: Option<OneBuild>,
    /// The modules of the project that the WGSL may import.
    #[serde(default)]
    pub modules: Vec<ModuleSource>,
}

impl MaterialSource {
    /// The builds that the request takes, or `None` for all of them.
    fn pick(&self) -> Option<Pick> {
        let one = self.build.map(Pick::One);
        one.or_else(|| self.share.map(Pick::Share))
    }
}

/// One build of a custom material: the build of exactly this permutation word, for one target, or
/// for every target without one. A material that has no such build gives none.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct OneBuild {
    pub word: u32,
    #[serde(default)]
    pub target: Option<Target>,
}

/// The builds that a request for a custom material takes out of all of them.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Pick {
    Share(Share),
    One(OneBuild),
}

impl Pick {
    /// True when the request takes the build at `place` in the build order, of `variant`.
    pub(crate) fn holds(self, place: usize, variant: &Variant, permutation: u32) -> bool {
        match self {
            Self::Share(share) => share.holds(place, variant, permutation),
            Self::One(one) => {
                permutation == one.word
                    && one
                        .target
                        .is_none_or(|target| variant.targets.contains(&target))
            }
        }
    }
}

/// One share of a custom material's builds, so that several threads build one material at once
/// and the caller joins their outputs. A share holds the builds whose place in the build order,
/// counted from 0, leaves `index` when divided by `count`, but the WebGPU builds without
/// permutation bits, which give the material's vertex inputs, all go to the first share. The
/// caller takes the material's fields from that share.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Share {
    pub index: u32,
    pub count: u32,
}

impl Share {
    /// True when the share holds the build at `place` in the build order, of `variant`.
    pub(crate) fn holds(self, place: usize, variant: &Variant, permutation: u32) -> bool {
        if permutation == 0 && variant.targets.contains(&Target::Wgsl) {
            self.index == 0
        } else {
            place % self.count as usize == self.index as usize
        }
    }

    /// The problem of a share that holds no place, or None.
    fn problem(self) -> Option<Problem> {
        (self.count == 0 || self.index >= self.count).then(|| {
            Problem::general(format!(
                "the shader compiler got share {} of {}: a share's index is below its count.",
                self.index, self.count
            ))
        })
    }
}

/// A custom material, built into every variant of the template, or a full shader.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialOutput {
    /// The functions that the WGSL declares for the template to call, such as `surface`.
    pub functions: Vec<String>,
    /// The fields of the WGSL's `struct Uniforms`, where the engine writes each: none without
    /// the struct.
    pub uniforms: Vec<Uniform>,
    /// The textures that the WGSL declares, in the order of their slots: none without any.
    pub textures: Vec<Texture>,
    /// The template's variants with the WGSL, or the full shader's, by name.
    pub variants: BTreeMap<String, VariantOutput>,
    /// The vertex shader locations that the vertex stage reads from a mesh's vertices, in order.
    pub locations: Vec<u32>,
    /// The optional vertex attributes (`vertex::*` bits) that those locations read, which a mesh
    /// needs to draw with the material.
    pub attributes: u32,
    /// True when the shader reads the material's base color and opacity in its `VERTEX_COLOR` and
    /// `ALPHA_MASK` builds: the template does, and a full shader reads colors itself.
    pub base_color: bool,
    /// True when the WGSL reads an instance's index or an object's id, which the vertex shader
    /// finds in the table of object ranges that the engine then keeps.
    pub object_ids: bool,
    /// True when the WGSL reads the copy of the scene's depth through `sceneDepth` or
    /// `sceneDistance`, so its shading builds bind the copy.
    pub scene_depth: bool,
    /// True when the WGSL may read the frame's time, so each frame may draw the material
    /// otherwise.
    pub reads_time: bool,
    /// True when the WGSL sets or reads the surface's alpha, so the material has the builds of
    /// alpha to coverage, the alpha hash, a masked shadow caster and a masked motion.
    pub alpha: bool,
    /// True when the fragment stage can leave a sample that the triangle covers or write a depth of
    /// its own, so a pass that draws depth with the vertex stage alone does not match the surface.
    pub shapes_depth: bool,
    /// The permutation bits of every build that the material has on both GPU paths, also those
    /// that a shader list leaves out, which tell the engine what the material can draw.
    pub permutations: u32,
}

/// The entry points of a full shader: its `@vertex` function's name and the `@fragment` ones'.
fn entry_points<'a>(tokens: &[Token<'a>]) -> (Vec<&'a str>, Vec<&'a str>) {
    let (mut vertex, mut fragment) = (Vec::new(), Vec::new());
    for (index, token) in tokens.iter().enumerate() {
        if token.text != "@" {
            continue;
        }
        let Some(stage) = tokens.get(index + 1) else {
            continue;
        };
        let list = match stage.text {
            "vertex" => &mut vertex,
            "fragment" => &mut fragment,
            _ => continue,
        };
        let name = tokens[index..]
            .windows(2)
            .find(|pair| pair[0].text == "fn")
            .map(|pair| pair[1].text);
        list.extend(name);
    }
    (vertex, fragment)
}

/// The mesh locations that the vertex entry point `entry` of a module's WGSL reads, below the
/// per-instance locations, with the optional attributes that they read.
fn mesh_inputs(wgsl: &str, entry: &str) -> (Vec<u32>, u32) {
    let Ok(module) = naga::front::wgsl::parse_str(wgsl) else {
        return (Vec::new(), 0);
    };
    let mut locations = Vec::new();
    let mut add = |binding: &Option<naga::Binding>| {
        if let Some(naga::Binding::Location { location, .. }) = binding
            && *location < vertex::INSTANCE_LOCATION
        {
            locations.push(*location);
        }
    };
    let found = module
        .entry_points
        .iter()
        .find(|point| point.stage == naga::ShaderStage::Vertex && point.name == entry);
    for argument in found.iter().flat_map(|point| &point.function.arguments) {
        add(&argument.binding);
        if let naga::TypeInner::Struct { members, .. } = &module.types[argument.ty].inner {
            members.iter().for_each(|member| add(&member.binding));
        }
    }
    locations.sort_unstable();
    locations.dedup();
    let attributes = vertex::ATTRIBUTES
        .iter()
        .filter(|attribute| locations.contains(&attribute.location))
        .fold(0, |bits, attribute| bits | attribute.bit);
    (locations, attributes)
}

/// The mesh inputs of the base WebGPU build among `built`, whose vertex entry point is `entry`.
fn built_inputs(built: &BTreeMap<String, VariantOutput>, entry: &str) -> (Vec<u32>, u32) {
    plainest_wgsl(built).map_or((Vec::new(), 0), |wgsl| mesh_inputs(wgsl, entry))
}

/// The WGSL of the material's build without permutation bits, or `None` for a share of the builds
/// that does not hold it.
fn plainest_wgsl(built: &BTreeMap<String, VariantOutput>) -> Option<&str> {
    built
        .values()
        .filter(|variant| variant.permutation == 0)
        .find_map(|variant| variant.wgsl.as_ref())
        .map(|wgsl| &*wgsl.source)
}

/// The words of WGSL with which a fragment stage drops samples or moves their depth.
const DEPTH_WORDS: [&str; 3] = ["discard", "frag_depth", "sample_mask"];

/// True when a material's fragment stage may drop samples or write its own depth: the `tokens` of
/// its WGSL say so, or its plainest build does, which holds the functions that it imports. The
/// template's own tests of the alpha and of a fading level are in other builds. A word that an
/// imported module holds under a condition that the plainest build does not meet is not found.
fn shapes_depth(tokens: &[Token], built: &BTreeMap<String, VariantOutput>) -> bool {
    let named = |tokens: &[Token]| tokens.iter().any(|token| DEPTH_WORDS.contains(&token.text));
    named(tokens) || plainest_wgsl(built).is_some_and(|wgsl| named(&tokenize(wgsl)))
}

/// True when a custom material's WGSL sets or reads the surface's `transmission`, so the material
/// can let light through.
fn sets_transmission(tokens: &[Token]) -> bool {
    tokens
        .windows(2)
        .any(|pair| pair[0].text == "." && pair[1].text == "transmission")
}

/// True when a custom material's WGSL sets or reads the surface's diffuse transmission or its
/// color, so the material can let light through a thin surface.
fn names_diffuse_transmission(tokens: &[Token]) -> bool {
    tokens.windows(2).any(|pair| {
        pair[0].text == "."
            && matches!(
                pair[1].text,
                "diffuseTransmission" | "diffuseTransmissionColor"
            )
    })
}

/// True when a custom material's WGSL sets or reads the surface's `alpha`, so the material can cut
/// its shape by it: by alpha to coverage, by the alpha hash, or in a masked shadow or motion.
fn names_alpha(tokens: &[Token]) -> bool {
    tokens
        .windows(2)
        .any(|pair| pair[0].text == "." && pair[1].text == "alpha")
}

/// The fields of the surface record that a layered material's builds light: the clear coat's, the
/// sheen's, the iridescence's and the anisotropy's values.
const LAYER_FIELDS: [&str; 10] = [
    "clearcoat",
    "clearcoatRoughness",
    "clearcoatNormal",
    "sheenColor",
    "sheenRoughness",
    "iridescence",
    "iridescenceIor",
    "iridescenceThickness",
    "anisotropy",
    "anisotropyRotation",
];

/// True when a custom material's WGSL sets or reads one of the surface's layer values, so the
/// material can have a clear coat, a sheen, iridescence or anisotropy.
fn names_coat_sheen(tokens: &[Token]) -> bool {
    tokens
        .windows(2)
        .any(|pair| pair[0].text == "." && LAYER_FIELDS.contains(&pair[1].text))
}

/// The first line of a full shader, which the build adds: WebGL2's multi-draw builds read the
/// draw index in `null3d::mesh`, and the directive goes at the top of the file.
const FULL_SHADER_HEADER: &str = "enable draw_index;\n";

impl Compiler {
    /// Builds a custom material's WGSL into every variant of the template, or into the builds of
    /// its share. Problems in the WGSL name its own lines; problems in the template's lines say so.
    pub fn compile_material(
        &mut self,
        template: &MaterialTemplate,
        material: &MaterialSource,
    ) -> Result<MaterialOutput, BuildError> {
        if let Some(problem) = material.share.and_then(Share::problem) {
            return Err(BuildError::from_iter([problem]));
        }
        self.use_modules(&material.modules)?;
        let path = material.path.as_str();
        let tokens = tokenize(&material.source);
        let (vertex_entries, fragment_entries) = entry_points(&tokens);
        if !vertex_entries.is_empty() || !fragment_entries.is_empty() {
            return self.compile_full_shader(material, &vertex_entries, &fragment_entries);
        }
        let declared: Vec<&Hook> = HOOKS
            .iter()
            .filter(|hook| find_function(&tokens, hook.name).is_some())
            .collect();
        let mut problems: Vec<Problem> = declared
            .iter()
            .filter(|hook| !has_signature(&tokens, hook))
            .filter_map(|hook| {
                let function = find_function(&tokens, hook.name)?;
                let source = &material.source;
                let position = locate(source, source, tokens[function.name].start);
                let message = format!(
                    "`{}` does not have the signature that the engine calls. Declare it as `{}`.",
                    hook.name, hook.signature
                );
                Some(Problem::at(path, Some(position), message))
            })
            .collect();
        let unlit = declared.iter().any(|hook| hook.def == UNLIT_DEF);
        if unlit {
            for name in LIT_ONLY {
                let Some(function) = find_function(&tokens, name) else {
                    continue;
                };
                let source = &material.source;
                let position = locate(source, source, tokens[function.name].start);
                let message = format!(
                    "`{name}` lights a surface, and `unlit` shows its own color with no light. Declare `fn surface(input: SurfaceInput) -> Surface` for a lit material, or `fn unlit(input: SurfaceInput) -> vec4f` for one that shows its own color, not both."
                );
                problems.push(Problem::at(path, Some(position), message));
            }
        }
        problems.extend(directive_problems(material));
        let found = textures::read(&tokens, &material.source, path, TextureOwner::Material);
        let (texture_fields, own_source, inserted, bindings) = match found {
            Ok(found) => (
                found.fields,
                found.source,
                found.inserted,
                found.declarations,
            ),
            Err(found) => {
                problems.extend(found);
                (
                    Vec::new(),
                    material.source.clone(),
                    String::new(),
                    String::new(),
                )
            }
        };
        let room = texture_fields.len() as u32;
        let uniforms = uniforms::read(&tokens, &material.source, path, room, Owner::Material)
            .unwrap_or_else(|found| {
                problems.extend(found);
                None
            });
        if declared.is_empty() {
            problems.push(Problem::at(
                path,
                Some(Position { line: 1, column: 1 }),
                "the WGSL declares no function of a custom material. Declare `fn surface(input: SurfaceInput) -> Surface`, which starts from `defaultSurface(input)`, `fn vertexOffset(input: VertexInput) -> vec3f`, `fn lobe(input: LobeInput) -> vec3f`, `fn coverage(input: SurfaceInput) -> f32`, or some of them. For a surface that shows its own color with no light, declare `fn unlit(input: SurfaceInput) -> vec4f` in place of `surface`. For a shader of your own, give the WGSL a `@vertex` and a `@fragment` entry point instead.",
            ));
        }
        let loader = uniforms.as_ref().map_or("", |found| found.loader.as_str());
        let added = Added {
            shared: format!("{inserted}{loader}{bindings}"),
            apart: "",
            host_items: &[uniforms::MATERIAL_VALUE],
            what: "a custom material",
        };
        problems.extend(added.clashes(path, &material.source, &own_source, self.library.modules()));
        if !problems.is_empty() {
            return Err(problems.into_iter().collect());
        }

        let transmits = sets_transmission(&tokens);
        let translucent = names_diffuse_transmission(&tokens);
        let layered = names_coat_sheen(&tokens);
        // An unlit material gives its opacity in every color it returns.
        let alpha = unlit || names_alpha(&tokens);
        let offsets = declared.iter().any(|hook| hook.def == VERTEX_OFFSET_DEF);
        let coverage = declared.iter().any(|hook| hook.def == COVERAGE_DEF);
        let mut inputs = read_inputs(&tokens);
        // A second set of texture coordinates takes the first set's place for the motion pass's
        // mask, and a masked build reads the first set there however its alpha is found. Keep it
        // wherever either of those needs it.
        if alpha || inputs.contains(&"CUSTOM_UV1") {
            inputs.push("UV0");
        }
        let surface_fields = named_surface_fields(&tokens);
        let scene_depth = calls_scene_depth(&tokens);
        let mut variants: BTreeMap<String, Variant> = template
            .variants
            .iter()
            // A variant that needs a bit draws in a pass whose permutation word sets that bit, and
            // no word of a custom material sets one: those builds are the engine's own. Building
            // them for a material would compile variants that no draw can use.
            .filter(|(_, variant)| variant.required.is_empty())
            .map(|(name, variant)| {
                let mut defs = variant.defs.clone();
                defs.extend(CUSTOM_DEFS.map(str::to_owned));
                defs.extend(declared.iter().map(|hook| hook.def.to_owned()));
                defs.extend(inputs.iter().map(|&def| def.to_owned()));
                defs.extend(surface_fields.iter().map(|&def| def.to_owned()));
                defs.extend(uniforms.as_ref().map(|_| UNIFORMS_DEF.to_owned()));
                if !texture_fields.is_empty() {
                    defs.push(TEXTURES_DEF.to_owned());
                }
                if scene_depth {
                    // The surface function reads the copy of the scene's depth, which the shading
                    // builds bind in the group after the frame's.
                    defs.push(SCENE_DEPTH_DEF.to_owned());
                }
                if !texture_fields.is_empty() || scene_depth {
                    // On WebGPU each group that a build binds before the joint texture takes a
                    // place of its own, so the SKIN builds read the joint texture from the group
                    // after the last of them.
                    let joints = if !texture_fields.is_empty() && scene_depth {
                        JOINTS_AFTER_SCENE_DEF
                    } else {
                        JOINTS_AFTER_MAPS_DEF
                    };
                    defs.push(joints.to_owned());
                }
                // Every build shades area lights, so a material's builds stay as few as before.
                if variant.permutations.iter().any(|bit| bit == AREA_LIGHTS) {
                    defs.push(AREA_LIGHTS.to_owned());
                }
                defs.sort();
                // Custom materials keep the SKIN builds on both paths, as the vertex shaders skin by default, and
                // skinned objects of one mesh and material then share an instanced draw (decision
                // record D-20). They have no MORPH builds, which would double their WebGL2 builds
                // again: on WebGL2 they draw morphed meshes at rest (decision record D-51). They
                // read their instances from the culling shader's copies on every path, so they
                // have no INSTANCE_INDEX builds (decision record D-23). Only WGSL that sets or
                // reads the surface's alpha has the builds of alpha to coverage, the alpha hash and
                // their sample mask, which cut the material's own shape. Every material has the
                // builds of a fading level of detail, which load on first use with the feature.
                // Only WGSL that sets the surface's transmission has the builds that let light
                // through, only WGSL that names its diffuse transmission has the builds that let
                // light through a thin surface, and only WGSL that names a layer's value has the
                // builds of the clear coat and the sheen, so other materials keep their builds as
                // few as before. Every material
                // has the builds of rows with row values, since a batch's rows may bring colors
                // that the default surface multiplies. They have no builds of the weighted
                // layer: the engine's API refuses the weighted blending for them (decision record
                // D-150). They always have the area lights' code, so they have no builds without
                // it.
                let left_out = ["MORPH", "INSTANCE_INDEX", "WEIGHTED", AREA_LIGHTS];
                let needs_alpha = ["SAMPLE_MASK", "ALPHA_COVERAGE", "ALPHA_HASH"];
                let permutations = variant
                    .permutations
                    .iter()
                    .filter(|bit| !left_out.contains(&bit.as_str()))
                    .filter(|bit| alpha || !needs_alpha.contains(&bit.as_str()))
                    // Leaf cards thin only in a cut-out build, and only a shader that names alpha
                    // has one: this material draws every card whole.
                    .filter(|bit| alpha || *bit != "CARDS")
                    .filter(|bit| transmits || *bit != "TRANSMISSION")
                    .filter(|bit| translucent || *bit != "TRANSLUCENCY")
                    .filter(|bit| layered || *bit != "COAT_SHEEN")
                    .cloned()
                    .collect();
                let variant = Variant {
                    defs,
                    permutations,
                    required: Vec::new(),
                    targets: variant.targets.clone(),
                };
                (name.clone(), variant)
            })
            .collect();
        if offsets || alpha || coverage {
            let more: Vec<(String, Variant)> = variants
                .iter()
                .flat_map(|(name, variant)| {
                    let caster = caster_variant(variant, alpha, coverage);
                    let mut made = vec![
                        (format!("{name}_shadow"), caster.clone()),
                        (format!("{name}_shadow_tint"), tint_caster_variant(&caster)),
                    ];
                    // Only a vertex offset moves a surface in the motion and pick passes, so only
                    // its material has their builds.
                    if offsets {
                        made.push((
                            format!("{name}_motion"),
                            motion_variant(variant, alpha, coverage),
                        ));
                        made.push((format!("{name}_pick"), pick_variant(variant)));
                    }
                    // The camera's depth prepass tests the material's own mask, where the material
                    // names it, so only such a material has its build.
                    if (alpha || coverage)
                        && let Some(prepass) = prepass_variant(variant)
                    {
                        made.push((format!("{name}_prepass"), prepass));
                    }
                    made
                })
                .collect();
            variants.extend(more);
        }
        let source = format!("{}{own_source}{loader}{bindings}", template.source);
        let mut errors = BuildError::default();
        let words = listed_words(material.words.as_ref());
        let built = self.variants(
            path,
            &source,
            &template.pipelines,
            &variants,
            material.pick(),
            words.as_ref(),
            None,
            &str::to_owned,
            &mut errors,
        );
        template.place_problems(&mut errors, path, &material.source, TEMPLATE_NOTE);
        let vertex_entry = template.pipelines.values().next().map(|p| p.vertex.clone());
        let (locations, attributes) = built_inputs(&built, &vertex_entry.unwrap_or_default());
        // A mesh without second texture coordinates offers its first set in their place, so the
        // second set is no attribute that a mesh needs.
        let attributes = attributes & !vertex::UV1;
        errors.or(MaterialOutput {
            shapes_depth: shapes_depth(&tokens, &built),
            functions: declared.iter().map(|hook| hook.name.to_owned()).collect(),
            uniforms: uniforms.map_or_else(Vec::new, |found| found.fields),
            textures: texture_fields,
            variants: built,
            locations,
            attributes,
            base_color: true,
            object_ids: inputs.contains(&OBJECT_IDS_DEF),
            scene_depth,
            reads_time: reads_time(&tokens),
            alpha,
            permutations: every_bit(&variants),
        })
    }

    /// Builds a full shader, a `@vertex` and a `@fragment` entry point, into the variants of the
    /// engine's mesh templates: for WebGPU, and for WebGL2 with and without the draw index of
    /// `WEBGL_multi_draw`, each with and without the tone mapping that `finish` applies on the
    /// 8-bit path, and with and without RECEIVE_SHADOWS, which the engine asks for where an object
    /// receives shadows. WebGL2 has the same builds again for skinned meshes, whose joints and weights
    /// come with the instance. A shader whose vertex entry point takes the joints or the weights
    /// itself has none of those. Problems name the lines of the WGSL.
    fn compile_full_shader(
        &mut self,
        material: &MaterialSource,
        vertex_entries: &[&str],
        fragment_entries: &[&str],
    ) -> Result<MaterialOutput, BuildError> {
        let path = material.path.as_str();
        let mut problems = directive_problems(material);
        let tokens = tokenize(&material.source);
        if let Err(found) =
            textures::read(&tokens, &material.source, path, TextureOwner::FullShader)
        {
            problems.extend(found);
        }
        let (&[vertex_entry], &[fragment_entry]) = (vertex_entries, fragment_entries) else {
            problems.push(Problem::at(
                path,
                Some(Position { line: 1, column: 1 }),
                "a full shader for `materials.shader` has one `@vertex` and one `@fragment` entry point. Split the others into shaders of their own.",
            ));
            return Err(problems.into_iter().collect());
        };
        if !problems.is_empty() {
            return Err(problems.into_iter().collect());
        }
        let pipelines = BTreeMap::from([(
            FULL_SHADER_PIPELINE.to_owned(),
            Pipeline {
                vertex: vertex_entry.to_owned(),
                fragment: fragment_entry.to_owned(),
            },
        )]);
        let names =
            |names: &[&str]| -> Vec<String> { names.iter().map(|&name| name.to_owned()).collect() };
        let mut variants = BTreeMap::from([
            (
                "webgpu".to_owned(),
                Variant {
                    defs: Vec::new(),
                    permutations: names(&["TONE_MAP", "RECEIVE_SHADOWS"]),
                    required: Vec::new(),
                    targets: vec![Target::Wgsl],
                },
            ),
            (
                "webgl2".to_owned(),
                Variant {
                    defs: names(&["WEBGL2"]),
                    permutations: names(&["DRAW_INDEX", "TONE_MAP", "RECEIVE_SHADOWS"]),
                    required: Vec::new(),
                    targets: vec![Target::Glsl],
                },
            ),
        ]);
        let skinned = BTreeMap::from([(
            "webgl2_skinned".to_owned(),
            Variant {
                defs: names(&["WEBGL2", "SKINNED_INSTANCE"]),
                permutations: names(&["DRAW_INDEX", "TONE_MAP", "RECEIVE_SHADOWS", "SKIN"]),
                required: names(&["SKIN"]),
                targets: vec![Target::Glsl],
            },
        )]);
        let source = format!("{FULL_SHADER_HEADER}{}", material.source);
        let mut errors = BuildError::default();
        let words = listed_words(material.words.as_ref());
        let mut build = |variants: &BTreeMap<String, Variant>, errors: &mut BuildError| {
            self.variants(
                path,
                &source,
                &pipelines,
                variants,
                material.pick(),
                words.as_ref(),
                None,
                &str::to_owned,
                errors,
            )
        };
        let mut built = build(&variants, &mut errors);
        if errors.problems.is_empty() {
            let mut refused = BuildError::default();
            let more = build(&skinned, &mut refused);
            if refused.problems.is_empty() {
                built.extend(more);
                variants.extend(skinned);
            } else if !takes_joints(&tokens) {
                errors = refused;
            }
        }
        for problem in &mut errors.problems {
            if problem.file.as_deref() == Some(path) {
                problem.line = problem.line.map(|line| line.saturating_sub(1).max(1));
            }
        }
        let (locations, attributes) = built_inputs(&built, vertex_entry);
        errors.or(MaterialOutput {
            shapes_depth: shapes_depth(&tokens, &built),
            functions: Vec::new(),
            uniforms: Vec::new(),
            textures: Vec::new(),
            variants: built,
            locations,
            attributes,
            base_color: false,
            object_ids: false,
            scene_depth: false,
            reads_time: reads_time(&tokens),
            alpha: false,
            permutations: every_bit(&variants),
        })
    }
}

/// True when a full shader's WGSL names the location of a mesh's joints or weights, so its vertex
/// entry point may take them itself.
fn takes_joints(tokens: &[Token]) -> bool {
    let locations = ["6", "7"];
    tokens.windows(4).any(|at| {
        at[0].text == "@"
            && at[1].text == "location"
            && at[2].text == "("
            && locations.contains(&at[3].text.trim_end_matches(['u', 'i']))
    })
}

/// The render pipeline that a full shader draws with.
const FULL_SHADER_PIPELINE: &str = "main";

/// A problem for each directive in a custom material's WGSL, such as `enable`.
fn directive_problems(material: &MaterialSource) -> Vec<Problem> {
    features::directive_lines(&material.source)
        .into_iter()
        .map(|line| {
            Problem::at(
                &material.path,
                Some(Position { line, column: 1 }),
                "a custom material's WGSL cannot hold directives such as `enable`, because the engine adds its own lines before or around it. Remove the line: custom materials use no optional WGSL features.",
            )
        })
        .collect()
}
