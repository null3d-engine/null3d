//! The places that values take between the vertex stage and the fragment stage: the engine's own
//! shaders fail above what every phone offers, a user's shader builds with a warning, and every
//! custom material that the repository ships stays within it.

mod common;

use std::path::{Path, PathBuf};

use common::{SHADER, build_wgsl, only_problem};
use null3d_gpu::drawlist::permutation;
use null3d_shaders::{Compiler, Inputs, MaterialSource, MaterialTemplate, Problem, ShaderSource};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// A shader whose stages pass a value at each of `locations`. With `front`, its fragment stage
/// also reads whether the face is the front one.
fn passing(locations: impl Iterator<Item = u32>, front: bool) -> String {
    let fields: String = locations
        .map(|at| format!("    @location({at}) v{at}: vec4f,\n"))
        .collect();
    let face = if front {
        ", @builtin(front_facing) front: bool"
    } else {
        ""
    };
    format!(
        "struct Passed {{
    @builtin(position) clip: vec4f,
{fields}}}

@vertex
fn vs_main(@location(0) position: vec4f) -> Passed {{
    var out: Passed;
    out.clip = position;
    return out;
}}

@fragment
fn fs_main(in: Passed{face}) -> @location(0) vec4f {{
    return in.clip;
}}
"
    )
}

/// The entry point that a problem names, with the places that it counts.
fn counted(problem: &Problem) -> (String, usize) {
    let mut words = problem.message.split('`');
    let name = words.nth(1).expect("a name").to_owned();
    let rest = words.next().expect("the count");
    let places = rest
        .split(' ')
        .find_map(|word| word.parse().ok())
        .expect("a number");
    (name, places)
}

#[test]
fn the_engines_shader_fails_above_what_every_phone_offers() {
    assert!(build_wgsl(&passing(0..14, false)).is_ok());
    assert!(build_wgsl(&passing(0..13, true)).is_ok());
    // A value that only the fragment stage counts.
    let problem = only_problem(build_wgsl(&passing(0..14, true)));
    assert_eq!(counted(&problem), ("fs_main".to_owned(), 15));
    assert_eq!(problem.file.as_deref(), Some(SHADER));
    // One value at a high location needs every place below it.
    let error = build_wgsl(&passing(14..15, false)).expect_err("the build should fail");
    let found: Vec<_> = error.problems.iter().map(counted).collect();
    assert_eq!(
        found,
        [("vs_main".to_owned(), 15), ("fs_main".to_owned(), 15)]
    );
}

#[test]
fn a_users_shader_builds_with_a_warning_that_names_the_phones() {
    let inputs = Inputs::read(&root()).expect("the repository's shaders");
    let mut compiler = Compiler::new(&inputs.files).expect("the shader library");
    let shader: ShaderSource = serde_json::from_value(serde_json::json!({
        "path": SHADER,
        "source": passing(0..16, false),
        "variants": { "webgpu": { "targets": ["wgsl"] } },
    }))
    .expect("a shader source");
    let built = compiler.compile(&shader).expect("the user's shader builds");
    assert!(built["webgpu"].wgsl.is_some());
    let warnings = compiler.take_warnings();
    assert_eq!(warnings.len(), 2, "{warnings:?}");
    for (warning, name) in warnings.iter().zip(["vs_main", "fs_main"]) {
        assert_eq!(counted(warning), (name.to_owned(), 16));
        assert_eq!(warning.file.as_deref(), Some(SHADER));
        assert!(warning.message.contains("Moto G54 5G"), "{warning}");
    }
}

/// A custom material that reads every input of the engine that passes between the stages.
const EVERYTHING: &str = "fn vertexOffset(input: VertexInput) -> vec3f {
    let moved = object.worldMatrix * vec4f(input.colors.xyz + vec3f(input.uv, input.uv1.x), 0.0);
    return moved.xyz * f32(input.instance) * 0.001 + object.values.xyz;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let local = object.worldMatrix * vec4f(input.relativePosition, 1.0);
    s.baseColor = local.xyz + object.position + object.normalMatrix * input.normal;
    s.emissive = object.values.xyz + vec3f(input.uv1, f32(object.id & input.instance));
    s.alpha = input.uv.x * object.values.w;
    return s;
}
";

/// The same material with light that passes through it, a value that only some builds have.
fn everything_with_light_through() -> String {
    EVERYTHING.replace(
        "    return s;",
        "    s.diffuseTransmission = 0.5;\n    return s;",
    )
}

/// The words of every motion build of a masked custom material on WebGPU.
fn motions() -> Vec<u32> {
    use permutation::{ALPHA_HASH, ALPHA_MASK, CARDS, MOTION, ROW_VALUES, VERTEX_COLOR};
    let optional = [ALPHA_HASH, CARDS, ROW_VALUES, VERTEX_COLOR];
    (0..1_u32 << optional.len())
        .map(|choice| {
            let picked = optional.iter().enumerate();
            picked
                .filter(|(at, _)| choice & (1 << at) != 0)
                .fold(ALPHA_MASK | MOTION, |word, (_, bit)| word | bit)
        })
        .filter(|&word| permutation::buildable(word))
        .collect()
}

/// The builds that pass the most values in the other passes.
fn fullest() -> Vec<u32> {
    use permutation::{
        ALPHA_COVERAGE, ALPHA_HASH, ALPHA_MASK, CASTER, LOD_FADE, PICK, PREPASS, RECEIVE_SHADOWS,
        ROW_VALUES, VERTEX_COLOR,
    };
    let rows = ROW_VALUES | VERTEX_COLOR;
    let masked = rows | ALPHA_MASK;
    vec![
        ROW_VALUES | PICK,
        masked | CASTER | ALPHA_HASH,
        masked | PREPASS | LOD_FADE | ALPHA_COVERAGE,
        masked | RECEIVE_SHADOWS | ALPHA_HASH,
        masked | RECEIVE_SHADOWS | LOD_FADE | ALPHA_COVERAGE,
        rows | RECEIVE_SHADOWS | LOD_FADE,
    ]
}

/// The shading builds among the fullest, with light that passes through the surface.
fn fullest_with_light_through() -> Vec<u32> {
    use permutation::{RECEIVE_SHADOWS, TRANSLUCENCY};
    fullest()
        .into_iter()
        .filter(|word| word & RECEIVE_SHADOWS != 0)
        .map(|word| word | TRANSLUCENCY)
        .collect()
}

/// The builds of a custom material for `words` that have WGSL, and the warnings of all of them.
fn build_words(path: &str, source: &str, words: &[u32]) -> (Vec<(u32, String)>, Vec<Problem>) {
    let inputs = Inputs::read(&root()).expect("the repository's shaders");
    let template = MaterialTemplate::load(&inputs).expect("the template of custom materials");
    let mut compiler = Compiler::new(&inputs.files).expect("the shader library");
    compiler.build_only(words.iter().copied());
    let built = compiler
        .compile_material(
            &template,
            &MaterialSource {
                path: path.to_owned(),
                source: source.to_owned(),
                share: None,
                words: None,
                build: None,
                modules: Vec::new(),
            },
        )
        .unwrap_or_else(|error| panic!("{path}: {error}"));
    let sources = built
        .variants
        .into_values()
        .filter_map(|build| Some((build.permutation, build.wgsl?.source.to_string())))
        .collect();
    (sources, compiler.take_warnings())
}

fn assert_no_warning(path: &str, warnings: &[Problem]) {
    assert!(
        !warnings.iter().any(|one| one.message.contains("places")),
        "{path}: {warnings:#?}"
    );
}

#[test]
fn a_material_that_reads_every_input_fits_every_phone() {
    let light_through = everything_with_light_through();
    for (source, words) in [
        (EVERYTHING, [motions(), fullest()].concat()),
        (&light_through, fullest_with_light_through()),
    ] {
        let (built, warnings) = build_words("everything.wgsl", source, &words);
        for word in words {
            assert!(
                built.iter().any(|(made, _)| *made == word),
                "the template makes no build {word:#x}, so this test checks nothing for it"
            );
        }
        assert_no_warning("everything.wgsl", &warnings);
    }
}

/// The text with every run of spaces and line ends as one space.
fn on_one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The text between the first `before` and the next `after`.
fn between<'a>(text: &'a str, before: &str, after: &str) -> &'a str {
    let start = text.find(before).unwrap_or_else(|| panic!("no `{before}`")) + before.len();
    let end = text[start..]
        .find(after)
        .unwrap_or_else(|| panic!("no `{after}` after `{before}`"));
    &text[start..start + end]
}

/// A build gives the object's origin no location of its own where the object's matrix passes: the
/// fragment stage reads it from the last components of the matrix's rows. That holds while the
/// vertex stage's origin is the point zero of the same rows, in every build.
#[test]
fn the_rows_of_an_objects_matrix_carry_its_origin_in_every_build() {
    let words = [motions(), fullest()].concat();
    let (built, _) = build_words("everything.wgsl", EVERYTHING, &words);
    assert!(built.len() >= words.len());
    for (word, wgsl) in &built {
        let wgsl = on_one_line(wgsl);
        // The origin that the vertex stage finds, and the rows that it passes, are of one instance.
        let instance = between(&wgsl, "out.world_x = ", ".row_x;");
        for axis in ["y", "z"] {
            let row = format!("out.world_{axis} = {instance}.row_{axis};");
            assert!(wgsl.contains(&row), "{word:#x}: no `{row}`");
        }
        let origin = format!("({instance}, vec3(0f));");
        assert!(wgsl.contains(&origin), "{word:#x}: no `{origin}`");
        // Its place is each row's dot product with the point, whose fourth component is one, so
        // the point zero gives each row's last component.
        let place = between(&wgsl, "fn transform_point(", "}");
        let product = "return vec3<f32>(dot(t.x, q), dot(t.y, q), dot(t.z, q));";
        assert!(place.contains(product), "{word:#x}: {place}");
        assert!(
            place.contains("let q = vec4<f32>(p, 1f);"),
            "{word:#x}: {place}"
        );
        let rows = between(&wgsl, "fn transform_of(", "}");
        let in_order = [".row_x, ", ".row_y, ", ".row_z);"];
        assert!(
            in_order.iter().all(|row| rows.contains(row)),
            "{word:#x}: {rows}"
        );
        // A pick build's fragment stage writes the object's key and runs none of the material.
        if word & permutation::PICK == 0 {
            let rest = between(&wgsl, ".world_x.w, ", "));");
            let fields = rest.split(", ").filter_map(|one| one.split_once('.'));
            let fields: Vec<_> = fields.map(|(_, field)| field).collect();
            assert_eq!(fields, ["world_y.w", "world_z.w"], "{word:#x}");
        }
    }
}

/// The WGSL files of the add-ons that draw a mesh, by the folder that holds each kind.
fn add_on_materials() -> Vec<PathBuf> {
    let folders = ["packages", "examples/addons"].map(|folder| root().join(folder));
    let mut waiting: Vec<PathBuf> = folders.into();
    let mut found = Vec::new();
    while let Some(folder) = waiting.pop() {
        for entry in std::fs::read_dir(folder).expect("a folder of the repository") {
            let path = entry.expect("its entry").path();
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            if path.is_dir() {
                if !["node_modules", "generated", "dist", "tests"].contains(&name) {
                    waiting.push(path);
                }
            } else if path
                .extension()
                .is_some_and(|extension| extension == "wgsl")
            {
                let source = std::fs::read_to_string(&path).expect("its text");
                let draws = [
                    "fn surface(",
                    "fn unlit(",
                    "fn coverage(",
                    "fn vertexOffset(",
                    "InstanceIn",
                ];
                if draws.iter().any(|mark| source.contains(mark)) {
                    found.push(path);
                }
            }
        }
    }
    found
}

#[test]
fn every_add_ons_material_fits_every_phone() {
    let paths = add_on_materials();
    for name in ["cards.wgsl", "water.wgsl", "grass.wgsl", "terrain.wgsl"] {
        assert!(paths.iter().any(|path| path.ends_with(name)), "{name}");
    }
    // The motion pass passes the most values. An add-on that moves no vertex has no build for it,
    // so each add-on also makes its plain build.
    let words = [vec![0], motions()].concat();
    let words = &words;
    std::thread::scope(|scope| {
        for path in &paths {
            scope.spawn(move || {
                let source = std::fs::read_to_string(path).expect("the add-on's WGSL");
                let path = path.display().to_string();
                let (built, warnings) = build_words(&path, &source, words);
                assert!(!built.is_empty(), "{path} has no build to check");
                assert_no_warning(&path, &warnings);
            });
        }
    });
}
