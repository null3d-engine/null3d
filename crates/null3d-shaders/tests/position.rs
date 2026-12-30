//! The position of a custom material's vertices, against the depth template's.
//!
//! On WebGPU the depth prepass and the occluders' pass of occlusion culling draw a custom material
//! without a vertex offset with the depth template (`DrawKey::draws_own_depth` in null3d-render).
//! The opaque pass then shades only where its depth equals the prepass's, to the last bit. That
//! holds because both vertex shaders find the position with the same steps and mark it invariant.
//! These tests read the steps out of the WGSL that the shader build writes, and fail when an edit
//! gives one of the two a step that the other lacks.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use null3d_gpu::drawlist::permutation;
use null3d_shaders::{
    Compiler, Inputs, Manifest, MaterialSource, MaterialTemplate, ShaderSource, Target, Variant,
};

/// A surface function that keeps the standard look.
const PLAIN: &str = "fn surface(input: SurfaceInput) -> Surface {
    return defaultSurface(input);
}
";

/// A material whose vertex shader also loads uniforms, texture layers and the object's ids.
const LOADED: &str = "struct Uniforms {
    tint: vec3f,
}

var paint: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = material.tint * textureSample(paint, paintSampler, input.uv).rgb;
    s.alpha = fract(f32(object.id) * 0.125);
    s.emissive = vec3f(frame.time, 0.0, 0.0);
    return s;
}
";

/// A material that moves its vertices.
const MOVED: &str = "fn vertexOffset(input: VertexInput) -> vec3f {
    return vec3f(0.0, input.position.x, 0.0);
}
";

/// The shader sources with `from` replaced by `to` in one file, everywhere it stands.
fn edited(file: &str, from: &str, to: &str) -> Inputs {
    let mut inputs = inputs();
    let source = inputs.files.get_mut(file).expect("the shader file");
    assert!(source.contains(from), "{file} has no {from}");
    *source = source.replace(from, to);
    inputs
}

fn inputs() -> Inputs {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    Inputs::read(&root).expect("the repository's shaders")
}

/// The compiler that every build of a test shares, so it reads the library once.
fn compiler() -> Compiler {
    Compiler::new(&inputs().files).expect("the shader library")
}

/// The WGSL of the custom material `source`'s WebGPU build of the permutation `word`, from the
/// engine's shaders in `inputs`.
fn material(compiler: &mut Compiler, inputs: &Inputs, source: &str, word: u32) -> String {
    let template = MaterialTemplate::load(inputs).expect("the template of custom materials");
    compiler.build_only([word]);
    let request = MaterialSource {
        path: "src/sketch.ts".to_owned(),
        source: source.to_owned(),
        share: None,
        words: None,
        build: None,
        modules: Vec::new(),
    };
    let built = compiler
        .compile_material(&template, &request)
        .unwrap_or_else(|problems| panic!("{problems}"));
    let build = built
        .variants
        .values()
        .find(|build| build.permutation == word && build.wgsl.is_some())
        .expect("the material's WebGPU build");
    build.wgsl.as_ref().expect("WGSL").source.to_string()
}

/// The WGSL of the depth template's WebGPU build for the prepass, with the permutation bits of
/// `bits` beside the prepass bit, from the engine's shaders in `inputs`.
fn depth_template(compiler: &mut Compiler, inputs: &Inputs, bits: u32) -> String {
    let manifest = Manifest::parse(&inputs.manifest).expect("the repository's manifest");
    let shader = &manifest.shaders["shadow_depth"];
    let word = permutation::PREPASS | bits;
    compiler.build_only([word]);
    let variant = &shader.variants["webgpu"];
    let request = ShaderSource {
        path: shader.file.clone(),
        source: inputs.files[&shader.file].clone(),
        pipelines: shader.pipelines.clone(),
        variants: BTreeMap::from([(
            "webgpu".to_owned(),
            Variant {
                defs: variant.defs.clone(),
                permutations: variant.permutations.clone(),
                required: variant.required.clone(),
                targets: vec![Target::Wgsl],
            },
        )]),
        modules: Vec::new(),
    };
    let built = compiler
        .compile(&request)
        .unwrap_or_else(|problems| panic!("{problems}"));
    let build = built
        .values()
        .find(|build| build.permutation == word)
        .expect("the depth template's prepass build");
    build.wgsl.as_ref().expect("WGSL").source.to_string()
}

/// True for a character of a name, or of a path of members such as `out.clip`.
fn in_path(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '.'
}

/// A name without the number that the WGSL writer adds to a name that it writes twice, and without
/// the module that the shader build adds to the mesh library's `frame`, where a custom material's
/// own `frame` has that name.
fn plain(name: &str) -> &str {
    let name = name.strip_suffix("_null3d_mesh").unwrap_or(name);
    match name.rsplit_once('_') {
        Some((head, tail))
            if !head.is_empty()
                && !tail.is_empty()
                && tail.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            head
        }
        _ => name,
    }
}

/// `text` with each name or path of members replaced by what `replace` gives for it.
fn each_path(text: &str, mut replace: impl FnMut(&str) -> String) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(in_path) {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let end = rest.find(|c| !in_path(c)).unwrap_or(rest.len());
        out.push_str(&replace(&rest[..end]));
        rest = &rest[end..];
    }
    out + rest
}

/// `text` with the plain form of each name, so two modules' texts compare.
fn plain_text(text: &str) -> String {
    each_path(text, |path| {
        let parts: Vec<&str> = path.split('.').map(plain).collect();
        parts.join(".")
    })
}

/// The lines of the function `name` in `source`, its first line and its closing brace included.
fn function<'a>(source: &'a str, name: &str) -> &'a str {
    let start = source
        .find(&format!("fn {name}("))
        .unwrap_or_else(|| panic!("no function {name}: {source}"));
    let end = source[start..].find("\n}").expect("the function's end");
    &source[start..start + end + 2]
}

/// The value that the entry point `entry` gives the position, as one expression of the vertex's
/// and the instance's inputs: each name that the shader's steps give a value stands for it.
fn position_of(source: &str, entry: &str) -> String {
    let body = function(source, entry);
    let mut values: BTreeMap<String, String> = BTreeMap::new();
    let expand = |values: &BTreeMap<String, String>, text: &str| {
        each_path(text, |path| {
            // A variable built one part at a time has no expression as a whole, unless it is the
            // structure of the outputs, whose position the end of the function reads.
            assert!(
                values.contains_key(path)
                    || !values.keys().any(|name| {
                        name.strip_prefix(path)
                            .is_some_and(|part| part.starts_with('.'))
                            && !values.contains_key(&format!("{path}.clip"))
                    }),
                "{entry} reads {path}, which it set in parts"
            );
            // The longest part of the path that has a value stands for it.
            let mut at = path.len();
            loop {
                if let Some(value) = values.get(&path[..at]) {
                    return format!("{value}{}", &path[at..]);
                }
                match path[..at].rfind('.') {
                    Some(dot) => at = dot,
                    None => return plain_text(path),
                }
            }
        })
    };
    for line in body.lines().skip(1).map(str::trim) {
        let line = line.trim_end_matches(';');
        if let Some(value) = line.strip_prefix("return ") {
            // A shader with more outputs than the position returns them in a structure.
            return match values.iter().find(|(name, _)| name.ends_with(".clip")) {
                Some((_, clip)) => clip.clone(),
                None => expand(&values, value),
            };
        }
        let step = line
            .strip_prefix("let ")
            .or_else(|| line.strip_prefix("var "))
            .unwrap_or(line);
        // A call for its effect alone, a blank line and a variable without a value set nothing.
        // The position's steps have no branch or loop of their own, so each value stands once.
        assert!(!line.ends_with('{'), "{entry} branches at {line}");
        if let Some((name, value)) = step.split_once(" = ") {
            let name = name.split(':').next().expect("a name").trim().to_owned();
            let value = expand(&values, value);
            assert!(!name.contains('['), "{entry} sets an element: {line}");
            // A step that changes a part of a value, such as `clip.z`, changes the value.
            let whole = name
                .rmatch_indices('.')
                .map(|(dot, _)| name.split_at(dot))
                .find(|(whole, _)| values.contains_key(*whole));
            match whole {
                Some((whole, part)) => {
                    let changed = format!("with({}, {part}, {value})", values[whole]);
                    let whole = whole.to_owned();
                    values.insert(whole, changed);
                }
                None => {
                    values.insert(name, value);
                }
            }
        }
    }
    panic!("{entry} returns nothing: {body}");
}

/// The text of each function, constant and variable that `expression` reaches in `source`, by
/// plain name: what the steps of `expression` compute.
fn reached(source: &str, expression: &str) -> BTreeMap<String, String> {
    // The module's own declarations, by the names that the module gives them.
    let mut functions = BTreeSet::new();
    let mut values = BTreeMap::new();
    for line in source.lines() {
        if let Some(rest) = line.strip_prefix("fn ") {
            functions.insert(rest.split('(').next().expect("a name"));
        }
        let global = line.split_once("override ").map_or(line, |(_, rest)| rest);
        let global = global.strip_prefix("const ").unwrap_or(global);
        let global = match global.strip_prefix("var<") {
            Some(rest) => rest.split_once("> ").expect("an address space").1,
            None => global,
        };
        if global != line
            && let Some((name, _)) = global.split_once(':')
        {
            values.insert(name, line);
        }
    }
    let mut found: BTreeMap<String, String> = BTreeMap::new();
    let mut names_of: BTreeMap<String, String> = BTreeMap::new();
    let mut open = vec![expression.to_owned()];
    while let Some(text) = open.pop() {
        each_path(&text, |path| {
            let name = path.split('.').next().expect("a name");
            // An expression holds plain names, and a function's text the module's own.
            let own = functions
                .iter()
                .copied()
                .chain(values.keys().copied())
                .find(|own| *own == name)
                .or_else(|| {
                    let mut same = functions.iter().filter(|own| plain(own) == name);
                    let one = same.next().copied();
                    assert!(same.next().is_none(), "two functions named {name}");
                    one
                });
            if let Some(own) = own {
                let before = names_of.insert(plain(own).to_owned(), own.to_owned());
                assert!(
                    before.as_deref().is_none_or(|before| before == own),
                    "two declarations named {name}"
                );
                if !found.contains_key(plain(own)) {
                    let text = match values.get(own) {
                        Some(line) => (*line).to_owned(),
                        None => function(source, own).to_owned(),
                    };
                    found.insert(plain(own).to_owned(), plain_text(&text));
                    open.push(text);
                }
            }
            String::new()
        });
    }
    found
}

/// The steps of the depth template's position, with the caster's step, which the prepass builds
/// leave empty, taken out: `caster_clip` gives them `clip_of` as it is.
fn depth_position(source: &str, entry: &str) -> String {
    let caster = function(source, "caster_clip");
    assert!(caster.contains("clip_of("), "{caster}");
    assert!(
        !["toward", "offset", "normalize"]
            .iter()
            .any(|step| caster.contains(step)),
        "the prepass builds move no vertex toward a light: {caster}"
    );
    position_of(source, entry)
}

/// The custom material's position and the depth template's in one form: the instance and the place
/// relative to the camera that each gives to `clip_of`.
fn arguments<'a>(position: &'a str, call: &str) -> &'a str {
    position
        .strip_prefix(call)
        .and_then(|rest| rest.strip_suffix(')'))
        .unwrap_or_else(|| panic!("the position is not {call}...): {position}"))
}

#[test]
fn a_custom_material_without_an_offset_places_its_vertices_with_the_depth_templates_steps() {
    // The plain build, one that reads row values and vertex colors, and one that skins. The loaded
    // material's vertex shader also reads its uniforms, its texture's layer and the object's ids.
    let mut compiler = compiler();
    let inputs = inputs();
    for (source, word) in [
        (PLAIN, 0),
        (LOADED, permutation::ROW_VALUES | permutation::VERTEX_COLOR),
        (LOADED, permutation::SKIN),
    ] {
        let bits = word & permutation::SKIN;
        let depth = depth_template(&mut compiler, &inputs, bits);
        let marked = "@builtin(position) @invariant";
        assert_eq!(
            depth.matches("@builtin(position)").count(),
            depth.matches(marked).count(),
            "{depth}"
        );
        let built = material(&mut compiler, &inputs, source, word);
        assert!(built.contains(&format!("{marked} clip")), "{built}");
        let clip = position_of(&built, "vs");
        let own = arguments(&clip, "clip_of(");
        assert!(own.contains("find_instance(i)"), "{own}");
        assert!(own.contains("mesh_position(v.position)"), "{own}");
        assert_eq!(own.contains("skin_of("), bits != 0, "{own}");
        // The depth template's entry points take the normal too, which only a caster reads.
        for entry in ["vs", "vs_mask"] {
            let template = depth_position(&depth, entry);
            let template = arguments(&template, "caster_clip(");
            assert!(
                template.starts_with(&format!("{own}, ")),
                "{entry} of the depth template computes {template}\nnot {own}"
            );
        }
        // Every function that a step calls, and all that those reach, is the same text.
        let own = reached(&built, &clip);
        let template = reached(&depth, &clip);
        assert!(own.contains_key("clip_with_jitter"), "{:?}", own.keys());
        assert!(own.contains_key("frame"), "{:?}", own.keys());
        assert_eq!(own, template);
    }
}

/// True when the plain custom material of `material_inputs` and the depth template of
/// `depth_inputs` give the position with the same steps.
fn same_steps(
    compiler: &mut Compiler,
    material_inputs: &Inputs,
    depth_inputs: &Inputs,
    source: &str,
) -> bool {
    let clip = position_of(&material(compiler, material_inputs, source, 0), "vs");
    let template = depth_position(&depth_template(compiler, depth_inputs, 0), "vs");
    let inside = |position: &str, call: &str| {
        position
            .strip_prefix(call)
            .and_then(|rest| rest.strip_suffix(')'))
            .map(str::to_owned)
    };
    match (inside(&clip, "clip_of("), inside(&template, "caster_clip(")) {
        (Some(own), Some(template)) => template.starts_with(&format!("{own}, ")),
        _ => false,
    }
}

#[test]
fn the_comparison_sees_each_kind_of_step_that_differs() {
    let mut compiler = compiler();
    let engine = inputs();
    assert!(same_steps(&mut compiler, &engine, &engine, PLAIN));
    // A material's vertex offset.
    assert!(!same_steps(&mut compiler, &engine, &engine, MOVED));
    // A step that changes one component of the clip position after the shared call, in the depth
    // template, and one that changes a component before it, in the materials' template.
    let clamped = edited(
        "shadow_depth.wgsl",
        "#ifndef PREPASS\n    clip.z",
        "#ifndef NEVER\n    clip.z",
    );
    assert!(!same_steps(&mut compiler, &engine, &clamped, PLAIN));
    let step = "out.relative = relative_position(found, position);\n";
    let raised = edited(
        "lit.wgsl",
        step,
        &format!("{step}    out.relative.y += 0.01;\n"),
    );
    assert!(!same_steps(&mut compiler, &raised, &engine, PLAIN));
}

/// A caster in front of a cascade's box is flattened onto the box's face toward the sun. A corner that
/// stands behind a lamp must not be: its w is below 0 there, and the depth that the flattening
/// gives it would bend its whole triangle, so a large wall beside the lamp would lose its shadow.
/// Only a view with parallel rays has a w of exactly 1 at each vertex.
#[test]
fn only_a_parallel_view_flattens_the_casters_in_front_of_it() {
    let inputs = inputs();
    let mut found = BTreeMap::new();
    for (file, source) in &inputs.files {
        for line in source.lines().map(str::trim) {
            if line.starts_with("clip.z =") {
                assert_eq!(
                    line, "clip.z = select(clip.z, min(clip.z, clip.w), clip.w == 1.0);",
                    "{file} moves a caster's depth in a lamp's view too"
                );
                *found.entry(file.as_str()).or_insert(0) += 1;
            }
        }
    }
    assert_eq!(
        found,
        BTreeMap::from([("lit.wgsl", 1), ("shadow_depth.wgsl", 2)])
    );
}
