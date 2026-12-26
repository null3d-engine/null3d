//! Modules that a project shares between its own shaders: the rules of the files, each with the
//! place that its problem names, and a build of each kind of WGSL that imports one.

use std::collections::BTreeMap;
use std::path::Path;

use null3d_shaders::{
    BuildError, Compiler, EffectOutput, EffectSource, Inputs, MaterialOutput, MaterialSource,
    MaterialTemplate, ModuleSource, Pipeline, PostTemplates, Problem, ShaderSource, SkyLayerSource,
    SkyLayerTemplates, Target, Variant, VariantOutput,
};

/// A module that imports one of the engine's and another of the project's.
const BUMP: &str = "#define_import_path site::bump
#import null3d::math::{square}
#import site::noise

fn bump_height(p: vec2f) -> f32 {
    return square(noise::grain(p)) * 0.625;
}
";

const NOISE: &str = "#define_import_path site::noise

fn grain(p: vec2f) -> f32 {
    return fract(dot(p, vec2f(0.75, 0.375)));
}
";

/// A surface function that calls a function of the module `site::bump`.
const SURFACE: &str = "#import site::bump::{bump_height}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.roughness = bump_height(input.uv);
    return s;
}
";

fn module(path: &str, source: &str) -> ModuleSource {
    ModuleSource {
        path: path.to_owned(),
        source: source.to_owned(),
    }
}

/// The two modules, the importing one first, so that the compiler must order them.
fn bump_and_noise() -> Vec<ModuleSource> {
    vec![
        module("shaders/bump.wgsl", BUMP),
        module("shaders/noise.wgsl", NOISE),
    ]
}

fn inputs() -> Inputs {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    Inputs::read(&root).expect("the repository's shaders")
}

fn compiler() -> Compiler {
    Compiler::new(&inputs().files).expect("the shader library")
}

/// The one problem of `result`, which should fail.
fn only_problem<T: std::fmt::Debug>(result: Result<T, BuildError>) -> Problem {
    let error = result.expect_err("the modules should fail");
    assert_eq!(error.problems.len(), 1, "{error}");
    error.problems[0].clone()
}

/// Builds a custom material's build without permutation bits, for each path.
fn material(
    compiler: &mut Compiler,
    source: &str,
    modules: Vec<ModuleSource>,
) -> Result<MaterialOutput, BuildError> {
    let template = MaterialTemplate::load(&inputs()).expect("the template of custom materials");
    compiler.build_only([0]);
    compiler.compile_material(
        &template,
        &MaterialSource {
            path: "src/wall.wgsl".to_owned(),
            source: source.to_owned(),
            share: None,
            words: None,
            build: None,
            modules,
        },
    )
}

fn effect(source: &str, modules: Vec<ModuleSource>) -> Result<EffectOutput, BuildError> {
    let templates = PostTemplates::load(&inputs()).expect("the templates of effects");
    let mut compiler = compiler();
    compiler.build_only([0]);
    compiler.compile_effect(
        &templates,
        &EffectSource {
            path: "src/grade.wgsl".to_owned(),
            source: source.to_owned(),
            words: None,
            modules,
        },
    )
}

/// Checks that some build for each path holds `text`.
fn both_paths_hold(variants: &BTreeMap<String, VariantOutput>, text: &str) {
    let wgsl = variants.values().filter_map(|v| v.wgsl.as_ref());
    assert!(
        wgsl.map(|w| &w.source).any(|s| s.contains(text)),
        "the WGSL lacks {text}"
    );
    let glsl = variants.values().filter_map(|v| v.glsl.as_ref());
    let mut programs = glsl.flat_map(BTreeMap::values);
    assert!(
        programs.any(|p| p.fragment.source.contains(text)),
        "the GLSL lacks {text}"
    );
}

/// A discard in a function that the material imports shapes the material's depth as its own does, and
/// a module that the material does not import changes nothing.
#[test]
fn a_material_that_imports_a_discard_shapes_its_depth() {
    let cut = "#define_import_path site::cut\nfn cut(x: f32) {\n    if x < 0.5 {\n        discard;\n    }\n}\n";
    let shapes = |import: &str, call: &str| {
        let source = format!(
            "{import}\nfn surface(input: SurfaceInput) -> Surface {{\n    {call}\n    return defaultSurface(input);\n}}\n"
        );
        let modules = vec![module("shaders/cut.wgsl", cut)];
        let built = material(&mut compiler(), &source, modules).expect("the material builds");
        built.shapes_depth
    };
    assert!(shapes("#import site::cut::{cut}", "cut(input.uv.x);"));
    assert!(!shapes("", ""));
}

#[test]
fn a_check_gives_each_import_path_in_the_order_of_the_files() {
    let names = compiler().check_modules(&bump_and_noise());
    assert_eq!(
        names.expect("the modules pass"),
        ["site::bump", "site::noise"]
    );
}

/// Modules that break a rule, the file and the place that the problem names, and part of its message.
type BrokenModules = (Vec<ModuleSource>, &'static str, (u32, u32), &'static str);

#[test]
fn each_rule_names_the_file_and_the_place_that_break_it() {
    let define =
        |name: &str| format!("\n#define_import_path {name}\nfn f() -> f32 {{ return 1.0; }}\n");
    let cases: Vec<BrokenModules> = vec![
        (
            vec![module("a.wgsl", "fn f() -> f32 { return 1.0; }\n")],
            "a.wgsl",
            (1, 1),
            "has no import path",
        ),
        (
            vec![module("a.wgsl", &define("null3d::math"))],
            "a.wgsl",
            (2, 1),
            "`null3d::math` is reserved",
        ),
        (
            vec![module("a.wgsl", &define("null3d"))],
            "a.wgsl",
            (2, 1),
            "`null3d` is reserved",
        ),
        (
            vec![module("a.wgsl", &define("site/bump"))],
            "a.wgsl",
            (2, 1),
            "`site/bump` is not an import path",
        ),
        (
            vec![
                module("a.wgsl", &define("site::f")),
                module("b.wgsl", &define("site::f")),
            ],
            "b.wgsl",
            (2, 1),
            "`site::f` is also the import path of a.wgsl",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\n#import site::{gone::g}\nfn f() -> f32 { return g(); }\n",
            )],
            "a.wgsl",
            (2, 16),
            "no module has the import path `site::gone`",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\n#import null3d::gone\nfn f() -> f32 { return gone::g(); }\n",
            )],
            "a.wgsl",
            (2, 17),
            "no module has the import path `null3d::gone`",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::water::height\n#import site::terrain::height\nfn f() -> f32 { return height::h(); }\n",
            )],
            "a.wgsl",
            (2, 24),
            "no module has the import path `site::terrain::height`",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\nvar height: texture_2d<f32>;\n",
            )],
            "a.wgsl",
            (2, 5),
            "declares no uniforms, storage buffers, textures or samplers, and `height` is one",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\n@group(3) @binding(9) var spot_map: texture_2d<f32>;\n",
            )],
            "a.wgsl",
            (2, 27),
            "`spot_map` is one",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\nvar linear: sampler;\n",
            )],
            "a.wgsl",
            (2, 5),
            "`linear` is one",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\nvar<uniform> spot_values: vec4f;\n",
            )],
            "a.wgsl",
            (2, 14),
            "`spot_values` is one",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\n@group(0) @binding(0) var<storage, read> rows: array<f32>;\n",
            )],
            "a.wgsl",
            (2, 42),
            "`rows` is one",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\nvar<private> seed: f32;\nfn next() -> f32 { seed = fract(seed + 0.5); return seed; }\n",
            )],
            "a.wgsl",
            (2, 14),
            "declares no private variables, and `seed` is one",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\nfn f() -> f32 { return 1.0; }\nenable subgroups;\n",
            )],
            "a.wgsl",
            (3, 1),
            "enable",
        ),
        (
            vec![module(
                "a.wgsl",
                "#define_import_path site::a\n#define FAST\n",
            )],
            "a.wgsl",
            (2, 1),
            "#define",
        ),
    ];
    let mut compiler = compiler();
    for (modules, file, (line, column), message) in cases {
        let problem = only_problem(compiler.check_modules(&modules));
        assert_eq!(problem.file.as_deref(), Some(file), "{problem}");
        assert_eq!(
            (problem.line, problem.column),
            (Some(line), Some(column)),
            "{problem}"
        );
        assert!(problem.message.contains(message), "{problem}");
    }
}

/// A project's message for an import that no module declares names the option that lists the
/// project's modules, and says that an add-on's WGSL imports only the engine's library: the check
/// of an add-on builds it without the option.
#[test]
fn an_unknown_import_speaks_to_projects_and_to_add_ons() {
    let problem = only_problem(material(&mut compiler(), SURFACE, Vec::new()));
    for part in [
        "no module has the import path `site::bump`",
        "add its file to that option",
        "The WGSL of an add-on can import only the engine's library",
    ] {
        assert!(problem.message.contains(part), "{problem}");
    }
}

/// A module may declare `workgroup` variables, which no shader binds. Only compute shaders use
/// them, and those join nothing.
#[test]
fn a_module_may_declare_workgroup_variables() {
    let modules = [module(
        "a.wgsl",
        "#define_import_path site::a\nvar<workgroup> tile: array<f32, 64>;\nfn keep(i: u32, v: f32) { tile[i] = v; }\n",
    )];
    let names = compiler().check_modules(&modules);
    assert_eq!(names.expect("the module passes"), ["site::a"]);
}

/// A module outside the cycle that imports one inside it waits too, and the problem leaves it out.
#[test]
fn a_cycle_names_its_modules_at_an_import_of_the_first() {
    let importer = |name: &str, other: &str| {
        module(
            &format!("{name}.wgsl"),
            &format!(
                "#define_import_path site::{name}\n\n#import site::{other}::{{f_{other}}}\nfn f_{name}() -> f32 {{ return f_{other}(); }}\n"
            ),
        )
    };
    let modules = [
        importer("outside", "a"),
        importer("a", "b"),
        importer("b", "a"),
    ];
    let problem = only_problem(compiler().check_modules(&modules));
    assert_eq!(problem.file.as_deref(), Some("a.wgsl"), "{problem}");
    assert_eq!((problem.line, problem.column), (Some(3), Some(15)));
    assert!(
        problem.message.contains("site::a -> site::b -> site::a."),
        "{problem}"
    );
    let alone = [importer("a", "a")];
    let problem = only_problem(compiler().check_modules(&alone));
    assert!(problem.message.contains("site::a -> site::a."), "{problem}");
}

#[test]
fn a_material_calls_a_module_that_imports_the_engine_and_another_module() {
    let built = material(&mut compiler(), SURFACE, bump_and_noise()).expect("the material builds");
    for text in ["bump_height(", "grain(", "square(", "0.625"] {
        both_paths_hold(&built.variants, text);
    }
}

#[test]
fn a_full_shader_an_effect_a_tone_curve_and_a_sky_layer_call_a_module() {
    let shader = ShaderSource {
        path: "src/fill.wgsl".to_owned(),
        source: "#import site::{bump::bump_height, noise}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i), noise::grain(vec2f(0.0)), 0.0, 1.0);
}
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
    return vec4f(bump_height(at.xy));
}
"
        .to_owned(),
        pipelines: BTreeMap::from([(
            "main".to_owned(),
            Pipeline {
                vertex: "vs".to_owned(),
                fragment: "fs".to_owned(),
            },
        )]),
        variants: BTreeMap::from([(
            "both".to_owned(),
            Variant {
                defs: Vec::new(),
                permutations: Vec::new(),
                required: Vec::new(),
                targets: vec![Target::Wgsl, Target::Glsl],
            },
        )]),
        modules: bump_and_noise(),
    };
    let built = compiler().compile(&shader).expect("the full shader builds");
    both_paths_hold(&built, "0.625");

    let built = effect(
        "#import site::bump::{bump_height}\nfn effect(input: EffectInput) -> vec4f {\n    return input.color * bump_height(input.uv);\n}\n",
        bump_and_noise(),
    )
    .expect("the effect builds");
    both_paths_hold(&built.variants, "0.625");

    let built = effect(
        "#import site::bump::{bump_height}\nfn toneCurve(color: vec3f) -> vec3f {\n    return color * bump_height(color.xy);\n}\n",
        bump_and_noise(),
    )
    .expect("the tone curve builds");
    both_paths_hold(&built.variants, "0.625");

    let templates = SkyLayerTemplates::load(&inputs()).expect("the sky-layer template");
    let layer = SkyLayerSource {
        path: "src/aurora.wgsl".to_owned(),
        source: "#import site::bump::{bump_height}\nfn skyLayer(input: SkyLayerInput) -> SkyLayer {\n    return SkyLayer(vec3f(bump_height(input.direction.xy)), 0.5);\n}\n".to_owned(),
        modules: bump_and_noise(),
    };
    let built = compiler()
        .compile_sky_layer(&templates, &layer)
        .expect("the sky layer builds");
    both_paths_hold(&built.variants, "0.625");
}

#[test]
fn a_problem_in_a_module_names_the_modules_own_file_and_line() {
    let broken = |body: &str| {
        let noise = format!(
            "#define_import_path site::noise\n\nfn grain(p: vec2f) -> f32 {{\n    {body}\n}}\n"
        );
        let modules = vec![
            module("shaders/bump.wgsl", BUMP),
            module("shaders/noise.wgsl", &noise),
        ];
        let error = material(&mut compiler(), SURFACE, modules)
            .expect_err("the module's fault should fail");
        error.problems[0].clone()
    };
    for (body, line, message) in [
        ("return missing(p);", 4, "missing"),
        ("return p;", 3, "grain"),
        ("return f32(f16(p.x));", 4, "f16"),
        ("var q = p; q.xy = p; return q.x;", 4, "swizzle"),
        (
            "return p.x; }\nstruct Spot { uv1: f32 }\nfn spot() -> Spot { return Spot(1.0);",
            5,
            "cannot declare `uv1`",
        ),
        (
            "return p.x; }\nalias Pair = vec2f;\nfn pair() -> Pair { return Pair(1.0);",
            5,
            "cannot declare `Pair`",
        ),
    ] {
        let problem = broken(body);
        assert_eq!(
            problem.file.as_deref(),
            Some("shaders/noise.wgsl"),
            "{problem}"
        );
        assert_eq!(problem.line, Some(line), "{body}: {problem}");
        assert!(problem.message.contains(message), "{body}: {problem}");
    }
}

/// A module of the project with items named like those that the build of a piece uses after an
/// effect's or a tone curve's WGSL: the host's slot reader, the glue's run and the hook of the
/// final pass.
const READER: &str = "#define_import_path site::reader

fn effect_value_at(slot: u32, part: u32) -> vec4f {
    return vec4f(0.25);
}

fn effect_piece_main() -> f32 {
    return 0.5;
}

fn effect_piece_curve(color: vec3f) -> vec3f {
    return color;
}

fn other_value(slot: u32, part: u32) -> vec4f {
    return vec4f(0.5);
}
";

/// The preprocessor puts an imported item in place of each later use of its name, the uses in the
/// WGSL that the build adds after the effect's too. So a joined copy would call the module's
/// function in place of the host's slot reader, or fail with no line.
#[test]
fn an_import_of_a_name_that_the_pieces_use_names_the_import_and_the_modules_line() {
    const EFFECT: &str = "src/grade.wgsl";
    const MODULE: &str = "shaders/reader.wgsl";
    let gain = "struct Uniforms { gain: f32 }
fn effect(input: EffectInput) -> vec4f {
    return input.color * uniforms.gain;
}
";
    let cases: [(String, &[(&str, u32)]); 6] = [
        (
            format!("#import site::reader::{{effect_value_at}}\n{gain}"),
            &[(EFFECT, 1), (MODULE, 3)],
        ),
        (
            format!(
                "#import site::reader::{{\n    // the host's reader\n    effect_value_at,\n}}\n{gain}"
            ),
            &[(EFFECT, 3), (MODULE, 3)],
        ),
        (
            format!(
                "struct Kept {{ x: f32 }}\n#import site::reader::{{effect_piece_main}}\n{gain}"
            ),
            &[(EFFECT, 2), (MODULE, 7)],
        ),
        (
            format!("#import site::reader::{{other_value as effect_value_at}}\n{gain}"),
            &[(EFFECT, 1)],
        ),
        (
            "#import null3d::color::{luminance as EffectInput}
fn effect(input: EffectInput) -> vec4f {
    return input.color;
}
"
            .to_owned(),
            &[(EFFECT, 1)],
        ),
        (
            "#import site::reader::{effect_piece_curve}
fn toneCurve(color: vec3f) -> vec3f {
    return effect_piece_curve(color);
}
"
            .to_owned(),
            &[(EFFECT, 1), (MODULE, 11)],
        ),
    ];
    for (source, places) in cases {
        let error =
            effect(&source, vec![module(MODULE, READER)]).expect_err("the import should fail");
        let found: Vec<(&str, u32)> = error
            .problems
            .iter()
            .map(|problem| {
                (
                    problem.file.as_deref().unwrap_or(""),
                    problem.line.unwrap_or(0),
                )
            })
            .collect();
        assert_eq!(found, places, "{source}{error}");
        assert!(
            error.problems[0]
                .message
                .contains("an `#import` line cannot bind"),
            "{error}"
        );
    }
    let qualified = format!(
        "#import site::reader\n{}",
        gain.replace(
            "uniforms.gain",
            "uniforms.gain * reader::effect_value_at(0u, 0u).x"
        )
    );
    effect(&qualified, vec![module(MODULE, READER)]).expect("a call by the module's name builds");
}

/// A module of the project with items named like those that the build adds after an effect's or a
/// material's WGSL in its own pass: the template's readers of the values that the engine writes,
/// the array of the textures' layers and the material's loader. Each gives a value that no build
/// of the engine holds.
const VALUES: &str = "#define_import_path site::values

fn effect_value(part: u32) -> vec4f {
    return vec4f(0.3125);
}

fn custom_value(id: u32, k: u32) -> vec4f {
    return vec4f(0.3125);
}

const custom_texture_layers = array<i32, 1>(3);

fn load_material_uniforms(id: u32) -> f32 {
    return 0.3125;
}
";

/// The value that each item of [`VALUES`] gives, as both paths write it.
const VALUES_MARK: &str = "0.3125";

/// The GPU paths that have a build that holds `text`, in either stage.
fn paths_holding(variants: &BTreeMap<String, VariantOutput>, text: &str) -> Vec<&'static str> {
    let wgsl = variants
        .values()
        .filter_map(|v| v.wgsl.as_ref())
        .any(|w| w.source.contains(text));
    let glsl = variants
        .values()
        .filter_map(|v| v.glsl.as_ref())
        .flat_map(BTreeMap::values)
        .any(|p| p.vertex.source.contains(text) || p.fragment.source.contains(text));
    [(wgsl, "WebGPU"), (glsl, "WebGL2")]
        .into_iter()
        .filter_map(|(holds, path)| holds.then_some(path))
        .collect()
}

/// The file and the line of each problem of `error`.
fn places(error: &BuildError) -> Vec<(&str, u32)> {
    error
        .problems
        .iter()
        .map(|problem| {
            (
                problem.file.as_deref().unwrap_or(""),
                problem.line.unwrap_or(0),
            )
        })
        .collect()
}

/// The build of an effect's own pass and of a custom material of each kind adds WGSL after the
/// user's lines and in them: the uniforms' loader, the textures' bindings and the layer of each
/// texture call. An import of a name that this WGSL uses would put the module's item in place of
/// the template's in every build: an effect's own pass would read each uniform from the module.
/// So the import line and the module's line get a problem, as does a declaration of a name that
/// the added WGSL declares.
#[test]
fn an_import_of_a_name_that_an_own_pass_or_a_material_uses_names_the_import_and_the_modules_line() {
    const EFFECT: &str = "src/grade.wgsl";
    const MATERIAL: &str = "src/wall.wgsl";
    const MODULE: &str = "shaders/values.wgsl";
    let gain = "struct Uniforms { gain: f32 }
fn effect(input: EffectInput) -> vec4f {
    return input.color * uniforms.gain;
}
";
    let texture = "var tex: texture_2d<f32>;
fn effect(input: EffectInput) -> vec4f {
    return input.color * textureSampleLevel(tex, texSampler, input.uv, 0.0);
}
";
    let effects: [(String, &[(&str, u32)]); 4] = [
        (
            format!("#import site::values::{{effect_value}}\n{gain}"),
            &[(EFFECT, 1), (MODULE, 3)],
        ),
        (
            format!("#import site::values::{{effect_value}}\n{texture}"),
            &[(EFFECT, 1), (MODULE, 3)],
        ),
        (
            format!("#import site::values::{{custom_texture_layers}}\n{texture}"),
            &[(EFFECT, 1), (MODULE, 11)],
        ),
        (
            format!("fn load_effect_uniforms() -> f32 {{\n    return 0.5;\n}}\n{gain}"),
            &[(EFFECT, 1)],
        ),
    ];
    let uniforms = "struct Uniforms { gain: f32 }\n";
    let hooks = [
        "fn surface(input: SurfaceInput) -> Surface {\n    var s = defaultSurface(input);\n    s.roughness = material.gain;\n    return s;\n}\n",
        "fn unlit(input: SurfaceInput) -> vec4f {\n    return vec4f(material.gain);\n}\n",
        "fn vertexOffset(input: VertexInput) -> vec3f {\n    return vec3f(material.gain);\n}\n",
        "fn lobe(input: LobeInput) -> vec3f {\n    return vec3f(material.gain);\n}\n",
        "fn coverage(input: SurfaceInput) -> f32 {\n    return material.gain;\n}\n",
    ];
    let mut materials: Vec<(String, &[(&str, u32)])> = hooks
        .iter()
        .map(|hook| {
            (
                format!("#import site::values::{{custom_value}}\n{uniforms}{hook}"),
                &[(MATERIAL, 1), (MODULE, 7)][..],
            )
        })
        .collect();
    materials.extend([
        (
            "#import site::values::{custom_texture_layers}
var tex: texture_2d<f32>;
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.roughness = textureSample(tex, texSampler, input.uv).x;
    return s;
}
"
            .to_owned(),
            &[(MATERIAL, 1), (MODULE, 11)][..],
        ),
        (
            format!(
                "#import site::values::{{load_material_uniforms}}\n{uniforms}{}",
                hooks[0]
            ),
            &[(MATERIAL, 1), (MODULE, 13)][..],
        ),
        (
            format!(
                "{uniforms}fn load_material_uniforms(id: u32) -> f32 {{\n    return 0.5;\n}}\n{}",
                hooks[0]
            ),
            &[(MATERIAL, 2)][..],
        ),
    ]);
    // What each case gives that it should not, so that one run lists every kind that fails.
    let wrong = |source: &str,
                 result: Result<BTreeMap<String, VariantOutput>, BuildError>,
                 expected: &[(&str, u32)]| match result {
        Ok(built) => Some(format!(
            "{source}builds, and the module's item takes the template's place on {:?}",
            paths_holding(&built, VALUES_MARK)
        )),
        Err(error)
            if places(&error) != expected
                || !error.problems[0]
                    .message
                    .contains("the build adds WGSL that uses the name") =>
        {
            Some(format!("{source}fails at {:?}: {error}", places(&error)))
        }
        Err(_) => None,
    };
    let mut wrongs: Vec<String> = effects
        .iter()
        .filter_map(|(source, expected)| {
            let result = effect(source, vec![module(MODULE, VALUES)]).map(|built| built.variants);
            wrong(source, result, expected)
        })
        .collect();
    let mut compiler = compiler();
    for (source, expected) in &materials {
        let result = material(&mut compiler, source, vec![module(MODULE, VALUES)])
            .map(|built| built.variants);
        wrongs.extend(wrong(source, result, expected));
    }
    assert!(wrongs.is_empty(), "{}", wrongs.join("\n\n"));
    let renamed = format!("#import site::values::{{effect_value as other_value}}\n{gain}");
    let built = effect(&renamed, vec![module(MODULE, VALUES)])
        .expect("an import under another name builds");
    assert!(paths_holding(&built.variants, VALUES_MARK).is_empty());
    let renamed = format!(
        "#import site::values::{{custom_value as other_value}}\n{uniforms}{}",
        hooks[0]
    );
    let built = material(&mut compiler, &renamed, vec![module(MODULE, VALUES)])
        .expect("an import under another name builds");
    assert!(paths_holding(&built.variants, VALUES_MARK).is_empty());
}

/// A module of the project with items named like a parameter or a local of the WGSL that the build
/// adds, and like an item that the same added function reads at module scope: the hook of the final
/// pass takes `color` and is `effect_piece_curve`, the loader of an effect's piece takes `slot` and
/// calls `effect_value_at`, and the loader of a material takes `id`, keeps a value in `v0` and
/// calls `custom_value` with numbers such as `0u`, whose `u` the preprocessor reads as a name.
const LOCALS: &str = "#define_import_path site::locals

fn color(c: vec3f) -> vec3f {
    return c * 0.71875;
}

fn slot(x: f32) -> f32 {
    return x * 0.59375;
}

fn id(x: f32) -> f32 {
    return x * 0.40625;
}

fn effect_piece_curve(c: vec3f) -> vec3f {
    return c;
}

fn effect_value_at(at: u32, part: u32) -> vec4f {
    return vec4f(0.3125);
}

fn custom_value(at: u32, k: u32) -> vec4f {
    return vec4f(0.3125);
}

fn u(x: f32) -> f32 {
    return x;
}

fn v0(x: f32) -> f32 {
    return x * 0.28125;
}
";

/// The preprocessor gives a parameter or a local of the added WGSL the imported item's name
/// together with each of its uses, so an import under such a name changes nothing there: it
/// builds, and each path calls the module's function. An import of an item that the same added
/// function reads at module scope would put the module's item in its place, so it gets a problem
/// at the import line and at the module's line. So does an import of `u`, which the preprocessor
/// reads in the loader's numbers, such as `0u`, and the problems say so. Both ways that the
/// problem gives to import the item build. A material with texture calls builds and refuses as
/// one without them.
#[test]
fn an_import_named_like_a_parameter_or_a_local_of_the_added_wgsl_builds_and_its_items_do_not() {
    const MODULE: &str = "shaders/locals.wgsl";
    const EFFECT: &str = "src/grade.wgsl";
    const MATERIAL: &str = "src/wall.wgsl";
    // Each kind of WGSL, with `@` where it calls the imported function.
    let curve = "fn toneCurve(c: vec3f) -> vec3f {\n    return @(c);\n}\n";
    let effect_with = |call: &str| {
        format!(
            "struct Uniforms {{ gain: f32 }}\nfn effect(input: EffectInput) -> vec4f {{\n    return input.color * {call};\n}}\n"
        )
    };
    let material_with = |call: &str| {
        format!(
            "struct Uniforms {{ gain: f32 }}\nfn surface(input: SurfaceInput) -> Surface {{\n    var s = defaultSurface(input);\n    s.roughness = {call};\n    return s;\n}}\n"
        )
    };
    let mut compiler = compiler();
    let mut build = |source: &str, file: &str| {
        let modules = vec![module(MODULE, LOCALS)];
        if file == MATERIAL {
            material(&mut compiler, source, modules).map(|built| built.variants)
        } else {
            effect(source, modules).map(|built| built.variants)
        }
    };
    // A material of each kind with texture calls, whose loaders take `id` too. The build puts
    // parts of calls into each texture call, and the check reads them before the loaders. Only a
    // shadow caster calls `coverage`, and no build of the first permutation word casts a shadow.
    let both: &[&str] = &["WebGPU", "WebGL2"];
    let texture = "var tex: texture_2d<f32>;\n";
    let textured = [
        format!(
            "{texture}struct Uniforms {{ gain: f32 }}\nfn surface(input: SurfaceInput) -> Surface {{\n    var s = defaultSurface(input);\n    s.roughness = @(textureSample(tex, texSampler, input.uv).x * material.gain);\n    s.metalness = textureSample(tex, texSampler, input.uv * 2.0).y;\n    return s;\n}}\n"
        ),
        format!(
            "{texture}fn unlit(input: SurfaceInput) -> vec4f {{\n    return vec4f(@(textureSample(tex, texSampler, input.uv).x));\n}}\n"
        ),
        format!(
            "{texture}fn vertexOffset(input: VertexInput) -> vec3f {{\n    return input.normal * @(textureSampleLevel(tex, texSampler, input.uv, 0.0).x);\n}}\n"
        ),
        format!(
            "{texture}fn lobe(input: LobeInput) -> vec3f {{\n    return vec3f(@(textureSampleLevel(tex, texSampler, vec2f(0.5), 0.0).x));\n}}\n"
        ),
        format!(
            "{texture}fn coverage(input: SurfaceInput) -> f32 {{\n    return @(textureSample(tex, texSampler, input.uv).x);\n}}\n"
        ),
    ];
    let parameters = [
        (curve.to_owned(), "color", "0.71875", EFFECT),
        (effect_with("@(uniforms.gain)"), "slot", "0.59375", EFFECT),
        (material_with("@(material.gain)"), "id", "0.40625", MATERIAL),
        (material_with("@(material.gain)"), "v0", "0.28125", MATERIAL),
    ]
    .into_iter()
    .chain(
        textured
            .into_iter()
            .map(|body| (body, "id", "0.40625", MATERIAL)),
    )
    .map(|(body, name, mark, file)| {
        let paths = if body.contains("fn coverage") {
            &[][..]
        } else {
            both
        };
        (body, name, mark, file, paths)
    });
    // What each case gives that it should not, so that one run lists every case that fails.
    let wrongs: Vec<String> = parameters
        .filter_map(|(body, name, mark, file, paths)| {
            let source = format!(
                "#import site::locals::{{{name}}}\n{}",
                body.replace('@', name)
            );
            match build(&source, file) {
                Ok(built) if paths_holding(&built, mark) == paths => None,
                Ok(built) => Some(format!(
                    "{source}builds, and only {:?} call the module",
                    paths_holding(&built, mark)
                )),
                Err(error) => Some(format!("{source}{error}")),
            }
        })
        .collect();
    assert!(wrongs.is_empty(), "{}", wrongs.join("\n\n"));
    let items = [
        (curve.to_owned(), "effect_piece_curve", 15, EFFECT),
        (
            effect_with("uniforms.gain * @(0u, 0u).x"),
            "effect_value_at",
            19,
            EFFECT,
        ),
        (
            material_with("material.gain * @(0u, 0u).x"),
            "custom_value",
            23,
            MATERIAL,
        ),
        (material_with("@(material.gain)"), "u", 27, MATERIAL),
        (
            format!(
                "{texture}{}",
                material_with("textureSample(tex, texSampler, input.uv).x * @(0u, 0u).x")
            ),
            "custom_value",
            23,
            MATERIAL,
        ),
        (
            format!(
                "{texture}{}",
                material_with("@(textureSample(tex, texSampler, input.uv).x)")
            ),
            "u",
            27,
            MATERIAL,
        ),
    ];
    for (body, name, line, file) in &items {
        let source = format!(
            "#import site::locals::{{{name}}}\n{}",
            body.replace('@', name)
        );
        let error = build(&source, file).expect_err("the import should fail");
        assert_eq!(
            places(&error),
            [(*file, 1), (MODULE, *line)],
            "{source}{error}"
        );
        assert!(
            error.problems[0]
                .message
                .contains("an `#import` line cannot bind"),
            "{error}"
        );
        // The problems say why the build reads the name: an item that it uses, or the letters of
        // a number that it writes.
        let why = if *name == "u" {
            "with the number `0u` to a custom material, and an import also reads the `u` of a number as a name".to_owned()
        } else {
            format!("uses the name `{name}`")
        };
        for problem in &error.problems {
            assert!(problem.message.contains(&why), "{error}");
        }
        let renamed = format!(
            "#import site::locals::{{{name} as renamed}}\n{}",
            body.replace('@', "renamed")
        );
        let qualified = format!(
            "#import site::locals\n{}",
            body.replace('@', &format!("locals::{name}"))
        );
        for advised in [renamed, qualified] {
            build(&advised, file).unwrap_or_else(|error| panic!("{advised}{error}"));
        }
    }
}

/// One compiler serves every request, so a request sees its own modules alone: an edit of a
/// module takes effect, and a request without modules finds none.
#[test]
fn each_request_sees_its_own_modules_alone() {
    let mut compiler = compiler();
    material(&mut compiler, SURFACE, bump_and_noise()).expect("the material builds");
    let mut edited = bump_and_noise();
    edited[1].source = NOISE.replace("0.375", "0.4375");
    let built = material(&mut compiler, SURFACE, edited).expect("the edited module builds");
    both_paths_hold(&built.variants, "0.4375");

    let problem = only_problem(material(&mut compiler, SURFACE, Vec::new()));
    assert_eq!(problem.file.as_deref(), Some("src/wall.wgsl"), "{problem}");
    assert!(
        problem
            .message
            .contains("no module has the import path `site::bump`"),
        "{problem}"
    );
    let problem = only_problem(compiler.check_modules(&[module("a.wgsl", "\n")]));
    assert!(problem.message.contains("no import path"), "{problem}");
    material(&mut compiler, SURFACE, bump_and_noise()).expect("the compiler recovers");
}
