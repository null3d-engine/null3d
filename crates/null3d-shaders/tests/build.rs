//! The shader build, tested on small shaders held in memory. With `NULL3D_SHADER_COMPILER` set,
//! each build also runs through the shader compiler's WebAssembly module (see `common`).

mod common;
mod precision;
mod subset;

use std::collections::BTreeMap;

use common::{
    SEE_RULES, SHADER, assert_feature, build, build_each_in_shader_compiler, build_wgsl, column_of,
    compiler_processes, only_problem, project, same, wgsl,
};

use null3d_shaders::{
    ALLOWED_LANGUAGE_FEATURES, Binding, Cache, Compiler, GlslTexture, GlslUniformBlock, Inputs,
    Output, Part, ShaderSource, Shard, ShardPlan, literals_safari_refuses, typescript,
};
use precision::{newer_built_in_calls, precision_breaks};

/// A vertex and fragment pair with a flat varying, a uniform block per stage, a data texture read
/// in the vertex stage and a sampled texture in the fragment stage.
const MESH: &str = r"#import null3d::math

struct Camera { view_projection: mat4x4f, }
struct Material { tint: vec4f, }

@group(0) @binding(0) var<uniform> camera: Camera;
@group(1) @binding(0) var<uniform> material: Material;
@group(1) @binding(1) var instance_data: texture_2d<f32>;
@group(1) @binding(2) var base_color: texture_2d<f32>;
@group(1) @binding(3) var base_sampler: sampler;

struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
    @location(1) @interpolate(flat, either) id: u32,
}

@vertex
fn vs_main(@location(0) position: vec3f, @builtin(instance_index) instance: u32) -> VertexOut {
    let offset = textureLoad(instance_data, vec2u(0u, instance), 0).xyz;
    var out: VertexOut;
    out.position = camera.view_projection * vec4f(position + offset, 1.0);
    out.uv = position.xy;
    out.id = instance;
    return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
    let color = textureSample(base_color, base_sampler, in.uv);
    return color * material.tint * null3d::math::square(f32(in.id));
}
";

const BOTH_TARGETS: &str = "{ targets = [\"wgsl\", \"glsl\"] }";

#[test]
fn composition_through_the_math_import_works_with_and_without_a_shader_def() {
    let source = r"#import null3d::math

@fragment
fn fs_main() -> @location(0) vec4f {
#ifdef BRIGHT
    return vec4f(null3d::math::square(0.75));
#else
    return vec4f(0.25);
#endif
}
";
    let variants = [
        ("plain", "{ targets = [\"wgsl\"] }"),
        ("bright", "{ defs = [\"BRIGHT\"], targets = [\"wgsl\"] }"),
    ];
    let output = build(&project(source, &variants, &[])).unwrap();
    let plain = wgsl(&output, "plain");
    let bright = wgsl(&output, "bright");
    assert!(plain.contains("0.25f"), "{plain}");
    assert!(!plain.contains("fn square"), "{plain}");
    assert!(bright.contains("fn square(x: f32) -> f32"), "{bright}");
    assert!(bright.contains("square(0.75f)"), "{bright}");
    assert!(!bright.contains("naga_oil"), "{bright}");
}

#[test]
fn library_modules_can_import_each_other_and_shared_names_stay_apart() {
    let source = r"#import null3d::a
#import null3d::b

@fragment
fn fs_main() -> @location(0) vec4f {
    return vec4f(null3d::a::helper() + null3d::b::helper());
}
";
    let library = [
        (
            "a.wgsl",
            "#define_import_path null3d::a\n#import null3d::math\nfn helper() -> f32 { return null3d::math::square(2.0); }\n",
        ),
        (
            "b.wgsl",
            "#define_import_path null3d::b\nfn helper() -> f32 { return 3.0; }\n",
        ),
    ];
    let output = build(&project(
        source,
        &[("v", "{ targets = [\"wgsl\"] }")],
        &library,
    ))
    .unwrap();
    let text = wgsl(&output, "v");
    assert!(text.contains("fn helper_null3d_a() -> f32"), "{text}");
    assert!(text.contains("fn helper_null3d_b() -> f32"), "{text}");
    assert!(text.contains("fn square(x: f32) -> f32"), "{text}");
}

#[test]
fn a_requires_directive_for_any_other_feature_fails_naming_it() {
    let source = "requires pointer_composite_access, swizzle_assignment;\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    return vec4f(1.0);\n}\n";
    assert_feature(source, "swizzle_assignment", 1, "swizzle_assignment");
    let unknown = source.replace("swizzle_assignment", "buffer_view");
    assert_feature(&unknown, "buffer_view", 1, "buffer_view");
}

#[test]
fn the_three_allowed_features_pass() {
    assert_eq!(
        ALLOWED_LANGUAGE_FEATURES,
        [
            "packed_4x8_integer_dot_product",
            "pointer_composite_access",
            "readonly_and_readwrite_storage_textures",
        ]
    );
    let source = r"requires packed_4x8_integer_dot_product, pointer_composite_access, readonly_and_readwrite_storage_textures;

struct Counts { total: u32, }

@group(0) @binding(0) var image: texture_storage_2d<r32float, read_write>;
@group(0) @binding(1) var input: texture_storage_2d<rgba8unorm, read>;
@group(0) @binding(2) var<storage, read_write> counts: Counts;

fn add(p: ptr<function, Counts>, value: u32) {
    p.total += value;
}

@compute @workgroup_size(8, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
    let texel = textureLoad(input, id.xy);
    textureStore(image, id.xy, textureLoad(image, id.xy) + texel);
    var local = Counts(0u);
    add(&local, dot4U8Packed(pack4xU8(vec4u(1u, 2u, 3u, 4u)), 0x01010101u));
    counts.total = local.total;
}
";
    let output = build_wgsl(source).unwrap();
    let text = wgsl(&output, "v");
    assert!(text.contains("dot4U8Packed"), "{text}");
    assert!(
        text.contains("r32float") && text.contains("read_write"),
        "{text}"
    );
}

#[test]
fn swizzle_assignment_is_rejected() {
    let source = "@fragment\nfn fs_main() -> @location(0) vec4f {\n    var color = vec4f(0.0);\n    color.rgb *= 2.0;\n    return color;\n}\n";
    assert_feature(source, "swizzle_assignment", 4, ".rgb");
}

#[test]
fn a_struct_member_named_like_a_swizzle_can_be_assigned() {
    let source = "struct Pair { xy: f32, }\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    var pair: Pair;\n    pair.xy = 2.0;\n    return vec4f(pair.xy);\n}\n";
    assert!(build_wgsl(source).is_ok());
}

#[test]
fn a_let_holding_a_texture_or_a_sampler_is_rejected() {
    let source = r"@group(0) @binding(0) var base_color: texture_2d<f32>;
@group(0) @binding(1) var base_sampler: sampler;

@fragment
fn fs_main() -> @location(0) vec4f {
    let tex = base_color;
    return textureSample(tex, base_sampler, vec2f(0.5));
}
";
    assert_feature(source, "texture_and_sampler_let", 6, "tex");
    let sampler = source
        .replace("let tex = base_color;", "let copy = base_sampler;")
        .replace(
            "textureSample(tex, base_sampler",
            "textureSample(base_color, copy",
        );
    assert_feature(&sampler, "texture_and_sampler_let", 6, "copy");
}

#[test]
fn a_let_holding_a_texture_parameter_is_rejected_in_a_helper() {
    let source = r"@group(0) @binding(0) var data: texture_2d<f32>;

fn first(t: texture_2d<f32>) -> vec4f {
    let copy = t;
    return textureLoad(copy, vec2i(0), 0);
}

@fragment
fn fs_main() -> @location(0) vec4f {
    return first(data);
}
";
    assert_feature(source, "texture_and_sampler_let", 4, "copy");
}

#[test]
fn a_pointer_parameter_into_storage_memory_is_rejected() {
    let source = r"@group(0) @binding(0) var<storage, read_write> values: array<f32>;

fn clear(
    dest: ptr<storage, array<f32>, read_write>,
) {
    dest[0] = 0.0;
}

@compute @workgroup_size(1)
fn cs_main() {
    clear(&values);
}
";
    assert_feature(source, "unrestricted_pointer_parameters", 4, "dest");
}

#[test]
fn a_pointer_parameter_into_workgroup_memory_is_rejected() {
    let source = r"var<workgroup> shared_values: array<f32, 64>;

fn clear(dest: ptr<workgroup, array<f32, 64>>) {
    dest[0] = 0.0;
}

@compute @workgroup_size(64)
fn cs_main() {
    clear(&shared_values);
}
";
    assert_feature(source, "unrestricted_pointer_parameters", 3, "dest");
}

#[test]
fn a_pointer_to_part_of_a_variable_as_an_argument_is_rejected() {
    let source = r"struct Pair { a: f32, b: f32, }

fn set_one(p: ptr<function, f32>) {
    *p = 1.0;
}

@fragment
fn fs_main() -> @location(0) vec4f {
    var pair: Pair;
    var whole = 0.0;
    set_one(&whole);
    set_one(&pair.b);
    return vec4f(pair.b + whole);
}
";
    assert_feature(source, "unrestricted_pointer_parameters", 12, "set_one");
}

#[test]
fn a_uniform_buffer_with_the_storage_layout_is_rejected() {
    let source = r"struct Weights { values: array<f32, 4>, }

@group(0) @binding(0)
var<uniform> weights: Weights;

@fragment
fn fs_main() -> @location(0) vec4f {
    return vec4f(weights.values[0]);
}
";
    assert_feature(source, "uniform_buffer_standard_layout", 4, "weights");
}

#[test]
fn the_immediate_address_space_is_rejected() {
    let source = "var<immediate> tint: vec4f;\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    return tint;\n}\n";
    assert_feature(source, "immediate_address_space", 1, "var");
}

#[test]
fn linear_indexing_built_ins_are_rejected() {
    let source = "@compute @workgroup_size(64)\nfn cs_main(\n    @builtin(global_invocation_index) index: u32,\n) {\n}\n";
    assert_feature(source, "linear_indexing", 3, "@builtin");
}

#[test]
fn subgroup_id_built_ins_are_rejected() {
    let source = "@compute @workgroup_size(64)\nfn cs_main(@builtin(subgroup_id) id: u32) {\n}\n";
    assert_feature(source, "subgroup_id", 2, "@builtin");
}

#[test]
fn a_depth_mode_on_frag_depth_is_rejected() {
    let source =
        "@fragment\nfn fs_main() -> @builtin(frag_depth, less) f32 {\n    return 0.5;\n}\n";
    assert_feature(source, "fragment_depth", 2, "@builtin");
}

#[test]
fn buffer_views_are_rejected() {
    let source = "@group(0) @binding(0) var<storage, read_write> bytes: buffer<64>;\n\n@compute @workgroup_size(1)\nfn cs_main() {\n}\n";
    assert_feature(source, "buffer_view", 1, "buffer<");
}

#[test]
fn tier1_storage_texel_formats_are_rejected() {
    let source = "@group(0) @binding(0) var mask: texture_storage_2d<r8unorm, write>;\n\n@compute @workgroup_size(1)\nfn cs_main() {\n    textureStore(mask, vec2i(0), vec4f(1.0));\n}\n";
    assert_feature(source, "texture_formats_tier1", 1, "r8unorm");
}

/// Asserts that a shader with one WGSL variant fails once, at the first `at` in a line of the entry
/// shader, with a message that holds `needs` and ends with a link to the rules page.
fn assert_optional_feature(source: &str, line: u32, at: &str, needs: &str) {
    let problem = only_problem(build_wgsl(source));
    let shown = problem.to_string();
    assert_eq!(problem.feature, None, "{shown}");
    assert_eq!(problem.file.as_deref(), Some(SHADER), "{shown}");
    let column = column_of(source, line, at);
    assert_eq!(
        (problem.line, problem.column),
        (Some(line), Some(column)),
        "{shown}"
    );
    assert!(problem.message.contains(needs), "{shown}");
    assert!(problem.message.ends_with(SEE_RULES), "{shown}");
}

#[test]
fn enable_f16_is_rejected_once_with_a_fix() {
    let source = "enable f16;\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    let half: f16 = 0.5h;\n    return vec4f(f32(half));\n}\n";
    assert_optional_feature(source, 1, "f16", "`shader-f16`");
    let problem = only_problem(build_wgsl(source));
    assert!(
        problem.message.contains("Write the math in `f32`"),
        "{problem}"
    );
}

#[test]
fn half_floats_without_enable_are_rejected_at_the_first_one() {
    let typed = "@fragment\nfn fs_main() -> @location(0) vec4f {\n    let tint = vec3h(1.0, 0.5, 0.25);\n    let alpha: f16 = 1.0h;\n    return vec4f(vec3f(tint), f32(alpha));\n}\n";
    assert_optional_feature(typed, 3, "vec3h", "The type `vec3h` uses 16-bit floats");
    let valued =
        "@fragment\nfn fs_main() -> @location(0) vec4f {\n    return vec4f(f32(0.5h));\n}\n";
    assert_optional_feature(valued, 3, "0.5h", "The value `0.5h` uses 16-bit floats");
}

/// A library module that does its math in 16-bit floats, with a constant and a function.
const TINT_MODULE: &str = "enable f16;\n#define_import_path null3d::tint\n\nconst SCALE: f16 = 0.5h;\n\nfn tint(c: vec3f) -> vec3f {\n    return vec3f(vec3h(c) * SCALE);\n}\n";

/// A shader whose fragment stage calls the 16-bit module.
const TINTED: &str = "#import null3d::tint::{tint}\n\n@vertex\nfn vs_main() -> @builtin(position) vec4f {\n    return vec4f(0.0);\n}\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    return vec4f(tint(vec3f(1.0)), 1.0);\n}\n";

#[test]
fn a_library_module_keeps_its_half_floats_only_in_webgpu_builds_of_the_half_bit() {
    let inputs = project(
        TINTED,
        &[
            (
                "webgpu",
                "{ permutations = [\"HALF\"], targets = [\"wgsl\"] }",
            ),
            (
                "webgl2",
                "{ permutations = [\"HALF\"], targets = [\"glsl\"] }",
            ),
        ],
        &[("tint.wgsl", TINT_MODULE)],
    );
    let output = build(&inputs).expect("the half precision module builds");
    let half = wgsl(&output, "webgpu_half");
    assert!(half.starts_with("enable f16;"), "{half}");
    assert!(half.contains("vec3<f16>"), "{half}");
    let full = wgsl(&output, "webgpu");
    assert!(!full.contains("f16") && full.contains("0.5f"), "{full}");
    for name in ["webgl2", "webgl2_half"] {
        let glsl = output.shaders["shader"][name].glsl.as_ref().expect("GLSL");
        let fragment = &glsl["main"].fragment.source;
        let mediump = |item: &str| format!("precision mediump float;\n{item}");
        assert!(
            fragment.contains(&mediump("const float SCALE = 0.5;\nprecision highp float;")),
            "{fragment}"
        );
        assert!(
            fragment.contains(&mediump("vec3 tint(vec3 c) {")),
            "{fragment}"
        );
        assert!(fragment.starts_with("#version 300 es\n\nprecision highp float;"));
    }
}

#[test]
fn a_half_precision_variant_has_one_target() {
    let inputs = project(
        TINTED,
        &[(
            "both",
            "{ permutations = [\"HALF\"], targets = [\"wgsl\", \"glsl\"] }",
        )],
        &[("tint.wgsl", TINT_MODULE)],
    );
    let problem = only_problem(build(&inputs));
    assert!(
        problem
            .message
            .contains("HALF permutation bit and more than one target"),
        "{problem}"
    );
}

#[test]
fn an_enable_line_for_an_optional_webgpu_feature_is_rejected() {
    let shader = |extension: &str| {
        format!(
            "enable {extension};\n\n@fragment\nfn fs_main() -> @location(0) vec4f {{\n    return vec4f(1.0);\n}}\n"
        )
    };
    assert_optional_feature(&shader("subgroups"), 1, "subgroups", "`subgroups`");
    assert_optional_feature(
        &shader("clip_distances"),
        1,
        "clip_distances",
        "`clip-distances`",
    );
    assert_optional_feature(
        &shader("chromium_experimental_framebuffer_fetch"),
        1,
        "chromium",
        "not every browser supports",
    );
}

#[test]
fn vec2u_atomic_store_min_and_max_are_rejected() {
    let source = "@group(0) @binding(0) var<storage, read_write> depth: atomic<vec2<u32>>;\n\n@compute @workgroup_size(1)\nfn cs_main() {\n    atomicStoreMin(&depth, vec2u(1u, 2u));\n}\n";
    assert_feature(source, "atomic_vec2u_min_max", 5, "atomicStoreMin");
}

#[test]
fn features_in_a_library_module_name_the_module_file() {
    let library = [(
        "swizzle.wgsl",
        "#define_import_path null3d::swizzle\n\nfn widen(v: vec4f) -> vec4f {\n    var out = v;\n    out.xy = vec2f(1.0);\n    return out;\n}\n",
    )];
    let source = "#import null3d::swizzle\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    return null3d::swizzle::widen(vec4f(0.0));\n}\n";
    let result = build(&project(
        source,
        &[("v", "{ targets = [\"wgsl\"] }")],
        &library,
    ));
    let problem = only_problem(result);
    assert_eq!(problem.feature.as_deref(), Some("swizzle_assignment"));
    assert_eq!(
        problem.file.as_deref(),
        Some("crates/null3d-shaders/wgsl/lib/swizzle.wgsl")
    );
    assert_eq!(
        (problem.line, problem.column),
        (Some(5), Some(column_of(library[0].1, 5, ".xy")))
    );
    assert_eq!(problem.variants, ["shader.v"]);
}

#[test]
fn composer_errors_point_at_their_place_after_a_library_call_on_the_line() {
    // The composer reads `null3d::math::square` under a longer name, so its own report of this
    // line counts columns in the wrong place.
    let source = "#import null3d::math\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    let y = null3d::math::square(2.0) 3.0;\n    return vec4f(y);\n}\n";
    let problem = only_problem(build_wgsl(source));
    assert_eq!(problem.file.as_deref(), Some(SHADER));
    assert_eq!(
        (problem.line, problem.column),
        (Some(5), Some(column_of(source, 5, "3.0")))
    );
    assert!(
        problem.message.starts_with("expected `;`, found"),
        "{problem}"
    );

    let wrong_type = source.replace("square(2.0) 3.0", "square(2u)");
    let problem = only_problem(build_wgsl(&wrong_type));
    assert_eq!(
        (problem.line, problem.column),
        (Some(5), Some(column_of(&wrong_type, 5, "2u")))
    );
    assert!(
        problem
            .message
            .contains("Argument 0 value [0] doesn't match the type"),
        "{problem}"
    );
}

#[test]
fn a_composer_error_in_a_library_module_points_into_it_with_plain_names() {
    let library = [(
        "broken.wgsl",
        "#define_import_path null3d::broken\n\nfn add(a: f32) -> f32 {\n    return a + 1u;\n}\n",
    )];
    let source = "#import null3d::broken\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    return vec4f(null3d::broken::add(1.0));\n}\n";
    let problem = only_problem(build(&project(
        source,
        &[("v", "{ targets = [\"wgsl\"] }")],
        &library,
    )));
    assert_eq!(
        problem.file.as_deref(),
        Some("crates/null3d-shaders/wgsl/lib/broken.wgsl")
    );
    assert_eq!(
        (problem.line, problem.column),
        (Some(4), Some(column_of(library[0].1, 4, "a + 1u")))
    );
    assert!(
        problem.message.contains("'null3d::broken::add' is invalid"),
        "{problem}"
    );
    assert!(!problem.message.contains("naga_oil"), "{problem}");
}

#[test]
fn code_behind_an_unset_shader_def_is_not_checked() {
    let source = "@fragment\nfn fs_main() -> @location(0) vec4f {\n    var color = vec4f(0.0);\n#ifdef SWIZZLE\n    color.xy = vec2f(1.0);\n#endif\n    return color;\n}\n";
    let variants = [
        ("plain", "{ targets = [\"wgsl\"] }"),
        ("swizzle", "{ defs = [\"SWIZZLE\"], targets = [\"wgsl\"] }"),
    ];
    let problem = only_problem(build(&project(source, &variants, &[])));
    assert_eq!(problem.feature.as_deref(), Some("swizzle_assignment"));
    assert_eq!(
        (problem.line, problem.column),
        (Some(5), Some(column_of(source, 5, ".xy")))
    );
    assert_eq!(problem.variants, ["shader.swizzle"]);
}

#[test]
fn flat_either_interpolation_passes_validation_and_reaches_both_outputs() {
    let output = build(&project(MESH, &[("v", BOTH_TARGETS)], &[])).unwrap();
    let variant = &output.shaders["shader"]["v"];
    let wgsl = &variant.wgsl.as_ref().unwrap().source;
    assert!(
        wgsl.contains("@location(1) @interpolate(flat, either) id: u32"),
        "{wgsl}"
    );
    let program = &variant.glsl.as_ref().unwrap()["main"];
    assert!(
        program
            .vertex
            .source
            .contains("flat out highp uint _vs2fs_location1;")
    );
    assert!(
        program
            .fragment
            .source
            .contains("flat in highp uint _vs2fs_location1;")
    );
}

#[test]
fn flat_interpolation_without_either_is_rejected() {
    for attribute in ["@interpolate(flat)", "@interpolate(flat, first)"] {
        let source = MESH.replace("@interpolate(flat, either)", attribute);
        let problem = only_problem(build(&project(&source, &[("v", BOTH_TARGETS)], &[])));
        assert_eq!(problem.file.as_deref(), Some(SHADER));
        assert_eq!(
            (problem.line, problem.column),
            (Some(15), Some(column_of(&source, 15, "@interpolate")))
        );
        assert!(
            problem.message.contains("`@interpolate(flat, either)`"),
            "{problem}"
        );
        assert!(problem.message.ends_with(SEE_RULES), "{problem}");
    }
}

/// A compute shader that claims a slot with an atomic compare-exchange.
const COMPARE_EXCHANGE: &str = r"var<workgroup> slots: array<atomic<u32>, 64>;

@compute @workgroup_size(64)
fn cs_main(@builtin(local_invocation_index) lane: u32) {
    let claim = atomicCompareExchangeWeak(&slots[lane], 0u, 1u);
}
";

#[test]
fn atomic_compare_exchange_fails_the_engines_shader_build() {
    let source = COMPARE_EXCHANGE;
    let problem = only_problem(build_wgsl(source));
    assert_eq!(problem.file.as_deref(), Some(SHADER));
    assert_eq!(
        (problem.line, problem.column),
        (
            Some(5),
            Some(column_of(source, 5, "atomicCompareExchangeWeak"))
        )
    );
    assert!(problem.message.contains("Safari 27.0"), "{problem}");
    assert!(problem.message.ends_with(SEE_RULES), "{problem}");
}

#[test]
fn atomic_compare_exchange_in_a_users_shader_builds_with_a_warning() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let inputs = Inputs::read(&root).expect("the repository's shaders");
    let mut compiler = Compiler::new(&inputs.files).expect("the shader library");
    let shader: ShaderSource = serde_json::from_value(serde_json::json!({
        "path": SHADER,
        "source": COMPARE_EXCHANGE,
        "variants": { "webgpu": { "targets": ["wgsl"] } },
    }))
    .expect("a shader source");
    let built = compiler.compile(&shader).expect("the user's shader builds");
    assert!(built["webgpu"].wgsl.is_some());
    let warnings = compiler.take_warnings();
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    let warning = &warnings[0];
    assert_eq!(
        (warning.line, warning.column),
        (
            Some(5),
            Some(column_of(COMPARE_EXCHANGE, 5, "atomicCompareExchangeWeak"))
        )
    );
    assert_eq!(warning.variants, ["webgpu"]);
    assert!(warning.message.contains("Safari 27.0"), "{warning}");
    assert!(warning.message.contains("321006@main"), "{warning}");
    assert!(compiler.take_warnings().is_empty());
}

/// A vertex shader that reads the draw index in its variant for WebGL2 alone.
const DRAW_INDEX: &str = r"enable draw_index;
#import null3d::math

struct Offsets { values: array<vec4f, 8>, }
@group(0) @binding(0) var<uniform> offsets: Offsets;

@vertex
fn vs_main(
    @location(0) position: vec3f,
#ifdef DRAW_INDEX
    @builtin(draw_index) draw: u32,
#endif
) -> @builtin(position) vec4f {
    var moved = position;
#ifdef DRAW_INDEX
    moved += offsets.values[draw].xyz;
#endif
    return vec4f(moved * null3d::math::square(1.0), 1.0);
}

@fragment
fn fs_main() -> @location(0) vec4f {
    return vec4f(1.0);
}
";

#[test]
fn a_draw_index_variant_writes_the_multi_draw_extension_and_gl_draw_id() {
    let variants = [
        ("plain", BOTH_TARGETS),
        (
            "multi_draw",
            "{ defs = [\"DRAW_INDEX\"], targets = [\"glsl\"] }",
        ),
    ];
    let output = build(&project(DRAW_INDEX, &variants, &[])).unwrap();
    let variants = &output.shaders["shader"];
    let vertex = &variants["multi_draw"].glsl.as_ref().unwrap()["main"]
        .vertex
        .source;
    let lines: Vec<_> = vertex.lines().collect();
    assert_eq!(
        lines[..2],
        [
            "#version 300 es",
            "#extension GL_ANGLE_multi_draw : require"
        ]
    );
    assert!(vertex.contains("uint draw = uint(gl_DrawID);"), "{vertex}");
    let plain = &variants["plain"].glsl.as_ref().unwrap()["main"]
        .vertex
        .source;
    assert!(
        !plain.contains("GL_ANGLE_multi_draw") && !plain.contains("gl_DrawID"),
        "{plain}"
    );
    let plain_wgsl = &variants["plain"].wgsl.as_ref().unwrap().source;
    assert!(!plain_wgsl.contains("draw_index"), "{plain_wgsl}");
}

/// A shader whose SKIN builds change only the vertex shader, with a helper function and a
/// constant that only the vertex shader of those builds reads.
const VERTEX_ONLY_BIT: &str = r"#import null3d::math

struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) shade: f32,
}

#ifdef SKIN
const BEND: f32 = 0.25;

fn bent(position: vec3f) -> vec3f {
    var moved = position;
    for (var k = 0u; k < 2u; k++) {
        moved.y += BEND * moved.x;
    }
    return moved;
}
#endif

fn lit(shade: f32) -> f32 {
    var total = 0.0;
    for (var k = 0u; k < 2u; k++) {
        total += shade * null3d::math::square(0.5);
    }
    return total;
}

@vertex
fn vs_main(@location(0) position: vec3f) -> VertexOut {
#ifdef SKIN
    let placed = bent(position);
#else
    let placed = position;
#endif
    return VertexOut(vec4f(placed, 1.0), placed.z);
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
    return vec4f(lit(in.shade));
}
";

#[test]
fn a_bit_that_changes_only_the_vertex_shader_leaves_the_fragment_shader_as_it_is() {
    let variants = [("v", "{ permutations = [\"SKIN\"], targets = [\"glsl\"] }")];
    let output = build(&project(VERTEX_ONLY_BIT, &variants, &[])).unwrap();
    let program =
        |build: &str| output.shaders["shader"][build].glsl.as_ref().unwrap()["main"].clone();
    let (plain, skinned) = (program("v"), program("v_skin"));
    assert_eq!(plain.fragment.source, skinned.fragment.source);
    assert_ne!(plain.vertex.source, skinned.vertex.source);
    assert!(
        skinned.vertex.source.contains("BEND"),
        "{}",
        skinned.vertex.source
    );
    for text in [&plain.fragment.source, &plain.vertex.source] {
        assert!(!text.contains("BEND") && !text.contains("bent"), "{text}");
    }
}

#[test]
fn the_enable_line_reaches_naga_through_the_composer() {
    let variants = [(
        "multi_draw",
        "{ defs = [\"DRAW_INDEX\"], targets = [\"glsl\"] }",
    )];
    let without = DRAW_INDEX.replacen("enable draw_index;\n", "\n", 1);
    let problem = only_problem(build(&project(&without, &variants, &[])));
    assert!(problem.message.contains("draw_index"), "{problem}");
    assert!(problem.message.contains("enable"), "{problem}");
}

#[test]
fn an_enable_line_below_an_import_is_rejected_with_a_fix() {
    let moved = DRAW_INDEX.replacen(
        "enable draw_index;\n#import null3d::math\n",
        "#import null3d::math\nenable draw_index;\n",
        1,
    );
    let variants = [(
        "multi_draw",
        "{ defs = [\"DRAW_INDEX\"], targets = [\"glsl\"] }",
    )];
    let problem = only_problem(build(&project(&moved, &variants, &[])));
    assert_eq!(problem.file.as_deref(), Some(SHADER));
    assert_eq!((problem.line, problem.column), (Some(2), Some(1)));
    assert!(
        problem
            .message
            .contains("move it above the first `#import`"),
        "{problem}"
    );
}

#[test]
fn the_draw_index_is_rejected_in_a_variant_for_webgpu() {
    let variants = [(
        "both",
        "{ defs = [\"DRAW_INDEX\"], targets = [\"wgsl\", \"glsl\"] }",
    )];
    let problem = only_problem(build(&project(DRAW_INDEX, &variants, &[])));
    assert!(problem.message.contains("DRAW_INDEX"), "{problem}");
    assert!(
        problem.message.contains("targets are just [\"glsl\"]"),
        "{problem}"
    );
}

#[test]
fn the_glsl_reflection_lists_uniform_blocks_and_textures_per_stage() {
    let output = build(&project(MESH, &[("v", BOTH_TARGETS)], &[])).unwrap();
    let program = &output.shaders["shader"]["v"].glsl.as_ref().unwrap()["main"];
    let at = |group, binding| Binding { group, binding };
    assert_eq!(
        program.vertex.uniform_blocks,
        [GlslUniformBlock {
            name: "Camera_block_0Vertex".to_owned(),
            binding: at(0, 0),
        }]
    );
    assert_eq!(
        program.vertex.textures,
        [GlslTexture {
            name: "_group_1_binding_1_vs".to_owned(),
            binding: at(1, 1),
            sampler: None,
        }]
    );
    assert_eq!(
        program.fragment.uniform_blocks,
        [GlslUniformBlock {
            name: "Material_block_0Fragment".to_owned(),
            binding: at(1, 0),
        }]
    );
    assert_eq!(
        program.fragment.textures,
        [GlslTexture {
            name: "_group_1_binding_2_fs".to_owned(),
            binding: at(1, 2),
            sampler: Some(at(1, 3)),
        }]
    );
    for stage in [&program.vertex, &program.fragment] {
        for block in &stage.uniform_blocks {
            assert!(stage.source.contains(&format!("uniform {} {{", block.name)));
        }
        for texture in &stage.textures {
            assert!(
                stage
                    .source
                    .contains(&format!("sampler2D {};", texture.name))
            );
        }
    }
}

/// A fragment shader that compares layers of a depth array with reference depths, as shadow
/// cascades do: once at mip level 0, which works in any stage, and once with implicit
/// derivatives.
const DEPTH_ARRAY: &str = r"
@group(0) @binding(0) var shadow_maps: texture_depth_2d_array;
@group(0) @binding(1) var shadow_sampler: sampler_comparison;

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(f32(index), 0.0, 0.5, 1.0);
}

@fragment
fn fs_main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let uv = position.xy / 64.0;
    let lit = textureSampleCompareLevel(shadow_maps, shadow_sampler, uv, 1, 0.5)
        + textureSampleCompare(shadow_maps, shadow_sampler, uv, 2, 0.25);
    return vec4f(lit);
}
";

#[test]
fn a_depth_array_with_a_comparison_sampler_becomes_a_glsl_array_shadow_sampler() {
    let output = build(&project(DEPTH_ARRAY, &[("v", BOTH_TARGETS)], &[])).unwrap();
    let fragment = &output.shaders["shader"]["v"].glsl.as_ref().unwrap()["main"].fragment;
    let at = |group, binding| Binding { group, binding };
    assert_eq!(
        fragment.textures,
        [GlslTexture {
            name: "_group_0_binding_0_fs".to_owned(),
            binding: at(0, 0),
            sampler: Some(at(0, 1)),
        }]
    );
    let source = &fragment.source;
    assert!(
        source.contains("uniform highp sampler2DArrayShadow _group_0_binding_0_fs;"),
        "{source}"
    );
    // GLSL ES 3.00 has no textureLod for array shadow samplers. The comparison at level 0 reads
    // at the texture's own level instead of with zero gradients, as the map has one level.
    assert!(!source.contains("textureGrad("), "{source}");
    assert_eq!(
        source
            .matches("texture(_group_0_binding_0_fs, vec4(")
            .count(),
        2,
        "{source}"
    );
}

#[test]
fn glsl_that_webgl2_cannot_express_fails_with_the_pipeline_and_stage() {
    let source = MESH.replace(
        "@group(1) @binding(0) var<uniform> material: Material;",
        "@group(1) @binding(0) var<storage> material: Material;",
    );
    let problem = only_problem(build(&project(&source, &[("v", BOTH_TARGETS)], &[])));
    assert!(
        problem
            .message
            .contains("cannot express the fragment shader `fs_main` of pipeline `main`"),
        "{problem}"
    );
}

#[test]
fn a_pipeline_needs_its_entry_points() {
    let mut inputs = project(MESH, &[("v", BOTH_TARGETS)], &[]);
    inputs.manifest = inputs
        .manifest
        .replace("fragment = \"fs_main\"", "fragment = \"fs_missing\"");
    let problem = only_problem(build(&inputs));
    assert!(
        problem
            .message
            .contains("names the fragment entry point `fs_missing`, which this variant"),
        "{problem}"
    );
}

#[test]
fn every_entry_shader_must_be_in_the_manifest_and_every_listed_file_must_exist() {
    let mut inputs = project(MESH, &[("v", BOTH_TARGETS)], &[]);
    inputs
        .files
        .insert("forgotten.wgsl".to_owned(), MESH.to_owned());
    let problem = only_problem(build(&inputs));
    assert_eq!(
        problem.file.as_deref(),
        Some("crates/null3d-shaders/wgsl/forgotten.wgsl")
    );
    assert!(
        problem
            .message
            .contains("not in crates/null3d-shaders/shaders.toml")
    );

    let mut inputs = project(MESH, &[("v", BOTH_TARGETS)], &[]);
    inputs.files.remove("shader.wgsl");
    let problem = only_problem(build(&inputs));
    assert!(
        problem
            .message
            .contains("names \"shader.wgsl\", which does not exist")
    );
}

#[test]
fn a_library_module_must_declare_the_import_path_of_its_file_name() {
    let inputs = project(
        MESH,
        &[("v", BOTH_TARGETS)],
        &[(
            "color.wgsl",
            "#define_import_path null3d::colour\nfn f() {}\n",
        )],
    );
    let problem = only_problem(build(&inputs));
    assert_eq!(
        problem.file.as_deref(),
        Some("crates/null3d-shaders/wgsl/lib/color.wgsl")
    );
    assert!(
        problem
            .message
            .contains("`#define_import_path null3d::color`")
    );
}

#[test]
fn library_modules_that_import_each_other_in_a_cycle_are_rejected() {
    let library = [
        (
            "a.wgsl",
            "#define_import_path null3d::a\n#import null3d::b\nfn fa() -> f32 { return null3d::b::fb(); }\n",
        ),
        (
            "b.wgsl",
            "#define_import_path null3d::b\n#import null3d::a\nfn fb() -> f32 { return null3d::a::fa(); }\n",
        ),
    ];
    let problem = only_problem(build(&project(MESH, &[("v", BOTH_TARGETS)], &library)));
    assert!(
        problem
            .message
            .contains("null3d::a -> null3d::b -> null3d::a"),
        "{problem}"
    );
    assert_eq!(problem.line, Some(2));
}

/// The engine's own library build names the lib folder for an import that no module declares, not
/// the Vite plugin's option, which no engine file can use.
#[test]
fn a_library_module_that_imports_no_module_names_the_lib_folder() {
    let library = [(
        "a.wgsl",
        "#define_import_path null3d::a\n#import null3d::gone\nfn fa() -> f32 { return null3d::gone::fb(); }\n",
    )];
    let problem = only_problem(build(&project(MESH, &[("v", BOTH_TARGETS)], &library)));
    assert!(
        problem
            .message
            .contains("no module has the import path `null3d::gone`: no file in the lib folder"),
        "{problem}"
    );
    assert!(!problem.message.contains("shaders.modules"), "{problem}");
    assert_eq!((problem.line, problem.column), (Some(2), Some(17)));
}

#[test]
fn the_same_problem_in_several_variants_is_listed_once() {
    let source = "@fragment\nfn fs_main() -> @location(0) vec4f {\n    var c = vec4f(0.0);\n    c.xy = vec2f(1.0);\n    return c;\n}\n";
    let variants = [
        ("a", "{ targets = [\"wgsl\"] }"),
        ("b", "{ defs = [\"B\"], targets = [\"wgsl\"] }"),
    ];
    let problem = only_problem(build(&project(source, &variants, &[])));
    assert_eq!(problem.variants, ["shader.a", "shader.b"]);
    assert!(
        problem
            .to_string()
            .ends_with("(shader variants shader.a, shader.b)")
    );
}

/// The builds of an entry compile together on several threads. Each output must still be the
/// build of its own variant, and a problem must name the variants in build order.
#[test]
fn builds_that_compile_together_keep_their_own_outputs_and_order() {
    let count = 16;
    let mut source = String::from("@fragment\nfn fs_main() -> @location(0) vec4f {\n");
    for k in 0..count {
        source.push_str(&format!(
            "#ifdef D{k}\n    let x = {}.5;\n#endif\n",
            100 + k
        ));
    }
    source.push_str("    return vec4f(x);\n}\n");
    let names: Vec<String> = (0..count).map(|k| format!("v{k:02}")).collect();
    let tables: Vec<String> = (0..count)
        .map(|k| format!("{{ defs = [\"D{k}\"], targets = [\"wgsl\"] }}"))
        .collect();
    let variants: Vec<(&str, &str)> = names
        .iter()
        .zip(&tables)
        .map(|(name, table)| (name.as_str(), table.as_str()))
        .collect();
    let output = build(&project(&source, &variants, &[])).unwrap();
    for (k, name) in names.iter().enumerate() {
        let wgsl = &output.shaders["shader"][name].wgsl.as_ref().unwrap().source;
        assert!(wgsl.contains(&format!("{}.5", 100 + k)), "{name}:\n{wgsl}");
    }

    let broken = source.replace(
        "    return vec4f(x);",
        "    var c = vec4f(x);\n    c.xy = vec2f(1.0);\n    return c;",
    );
    let problem = only_problem(build(&project(&broken, &variants, &[])));
    let expected: Vec<String> = names.iter().map(|name| format!("shader.{name}")).collect();
    assert_eq!(problem.variants, expected);
}

/// The library modules that shaders import.
const LIBRARY_MODULES: [&str; 8] = [
    "math", "noise", "color", "lighting", "fog", "vertex", "depth", "sdf",
];

/// Splits a parameter list at the commas outside angle brackets and parentheses.
fn split_parameters(list: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut depth, mut start) = (0, 0);
    for (at, c) in list.char_indices() {
        match c {
            '<' | '(' => depth += 1,
            '>' | ')' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(list[start..at].trim());
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(list[start..].trim());
    parts.into_iter().filter(|part| !part.is_empty()).collect()
}

/// A fragment shader that imports one library module whole and calls each of its functions with
/// zero values, and the names of those functions.
fn calls_every_function(module: &str, text: &str) -> (String, Vec<String>) {
    let structs: Vec<&str> = text
        .lines()
        .filter_map(|line| line.strip_prefix("struct "))
        .filter_map(|rest| rest.split_whitespace().next())
        .collect();
    let lines: Vec<&str> = text.lines().collect();
    let mut names = Vec::new();
    let mut calls = String::new();
    for (at, line) in lines.iter().enumerate() {
        if !line.starts_with("fn ") {
            continue;
        }
        let end = at
            + lines[at..]
                .iter()
                .position(|l| l.trim_end().ends_with('{'))
                .unwrap();
        let signature = lines[at..=end].join(" ");
        let name = signature["fn ".len()..].split('(').next().unwrap().trim();
        let open = signature.find('(').unwrap();
        let close = signature.rfind(')').unwrap();
        let arguments: Vec<String> = split_parameters(&signature[open + 1..close])
            .into_iter()
            .map(|parameter| {
                let ty = parameter.split_once(':').unwrap().1.trim();
                if structs.contains(&ty) {
                    format!("null3d::{module}::{ty}()")
                } else {
                    format!("{ty}()")
                }
            })
            .collect();
        calls.push_str(&format!(
            "    _ = null3d::{module}::{name}({});\n",
            arguments.join(", ")
        ));
        names.push(name.to_owned());
    }
    let source = format!(
        "#import null3d::{module}\n\n@vertex\nfn vs_main() -> @builtin(position) vec4f {{\n    return vec4f(0.0);\n}}\n\n@fragment\nfn fs_main() -> @location(0) vec4f {{\n{calls}    return vec4f(1.0);\n}}\n"
    );
    (source, names)
}

#[test]
fn each_library_module_builds_every_function_for_webgpu_and_webgl2() {
    let root = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
    let library = Inputs::read(root).unwrap().files;
    for module in LIBRARY_MODULES {
        let text = &library[&format!("lib/{module}.wgsl")];
        let (source, names) = calls_every_function(module, text);
        assert!(!names.is_empty(), "null3d::{module} has no functions");
        let mut inputs = project(&source, &[("v", BOTH_TARGETS)], &[]);
        inputs.files.extend(
            library
                .iter()
                .filter(|(file, _)| file.starts_with("lib/"))
                .map(|(file, text)| (file.clone(), text.clone())),
        );
        let output = build(&inputs)
            .unwrap_or_else(|e| panic!("null3d::{module} does not build:\n{e}\n{source}"));
        let variant = &output.shaders["shader"]["v"];
        let wgsl = &variant.wgsl.as_ref().unwrap().source;
        let glsl = &variant.glsl.as_ref().unwrap()["main"].fragment.source;
        for name in &names {
            // The output writer adds `_` to a name that ends in a digit.
            let called = |text: &str| {
                text.contains(&format!("{name}(")) || text.contains(&format!("{name}_("))
            };
            assert!(
                called(wgsl),
                "null3d::{module}::{name} is missing from the WGSL"
            );
            assert!(
                called(glsl),
                "null3d::{module}::{name} is missing from the GLSL"
            );
        }
    }
}

#[test]
fn the_library_test_numbers_its_cases_once_each_without_a_gap() {
    // The page draws each case over the row of its number and compares it with the reference of
    // the same number, so the numbers must be 0..N-1, each once. Two modules can take one number
    // without a build noticing, since each variant enables one module, and the reference table's
    // size check cannot see a repeat either: a case that replaces another leaves the count of
    // numbers alone.
    let path = format!("{}/wgsl/test_library.wgsl", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let start = text
        .find("\nfn run(")
        .expect("the library test's run function");
    let run = &text[start..];
    let run = &run[..run.find("\n        default:").expect("the default case")];

    let mut numbers = Vec::new();
    for line in run.lines() {
        let Some(rest) = line.strip_prefix("        case ") else {
            continue;
        };
        let Some((number, tail)) = rest.split_once('u') else {
            continue;
        };
        if !tail.starts_with(": {") {
            continue;
        }
        numbers.push(
            number
                .parse::<u32>()
                .unwrap_or_else(|e| panic!("the case number `{number}`: {e}")),
        );
    }
    let count = numbers.len();
    assert!(count > 100, "only {count} cases were found in {path}");
    numbers.sort_unstable();
    let expected: Vec<u32> = (0..count as u32).collect();
    assert_eq!(
        numbers, expected,
        "each case number must be used exactly once, with no gap"
    );
}

#[test]
fn a_name_that_an_imported_module_takes_fails_with_a_fix() {
    let source = "#import null3d::math\n\n@fragment\nfn fs_main() -> @location(0) vec4f {\n    let math = 2.0;\n    return vec4f(math);\n}\n";
    let problem = only_problem(build_wgsl(source));
    let shown = problem.to_string();
    assert_eq!(problem.file.as_deref(), Some(SHADER), "{shown}");
    assert_eq!(
        (problem.line, problem.column),
        (Some(5), Some(9)),
        "{shown}"
    );
    assert!(
        problem
            .message
            .starts_with("`math` is the name of the module null3d::math"),
        "{shown}"
    );
    assert!(
        problem.message.contains("`#import null3d::math::{item}`"),
        "{shown}"
    );

    // Importing items by name leaves the module's name free.
    let named = source.replace("#import null3d::math", "#import null3d::math::{square}");
    build_wgsl(&named).unwrap();
}

/// The entries that the determinism check builds twice, to check that a build is the same every
/// time. Between them they make one module of every kind that the build writes. The main, features
/// and permutations modules come with every build. `unlit`, the basic material, writes a device
/// module and a combined loader table, because its feature sets pair features and fill twenty
/// device modules of one kind, and it writes a shared-paragraph table from that twenty-module
/// floor. `environment` writes a whole-shader first-use module. Those two entries make about half
/// a per cent of the whole build, where `lit` alone made a sixth of it and the textured standard
/// material makes most of the rest.
const DETERMINISM_ENTRIES: &[&str] = &["unlit", "environment"];

/// The one test that builds every shader of the repository. A full build takes minutes, and
/// cargo-nextest runs each test in a process of its own, so a test cannot share another test's
/// build. Every check that reads the whole output runs here, on one build of the whole manifest.
/// The check that the output is the same on every build makes a second build, of the entries in
/// [`DETERMINISM_ENTRIES`] alone, and compares the two outputs narrowed to the same entries:
/// building the whole manifest twice doubled the time, and the subset still makes every kind of
/// module that the build writes. Other tests build only the shaders they read, through the tests'
/// `subset` module.
///
/// CI splits the work across jobs with `NULL3D_SHADER_SHARD` ([`Run::from_env`]). A shard
/// builds its share of the builds and runs every check that reads them. The determinism check
/// runs in a job of its own, which builds its entries twice and checks nothing else. A shard may
/// read its native build from the per-entry cache that CI's shader-entries jobs filled
/// ([`native_entries`]).
///
/// With `NULL3D_SHADER_COMPILER` set, the shader compiler builds the repository one entry at a
/// time, and each entry's result must be the native build's. It cannot build the whole manifest in
/// one call: a 32-bit WebAssembly module may hold 4 GB at most and refuses a single allocation
/// above 2 GB, while the repository's builds hold about 1.7 GB and the JSON of their own result is
/// as large again. Asked for the whole manifest, the module stops on an internal error while the
/// native build answers that it is fine. A project's manifest, which is the compiler's own work,
/// stays far below that. With `NULL3D_SHADER_COMPARE=sample`, it builds one bounded piece of each
/// entry of the run in place of every build ([`sampled_piece`]).
#[test]
fn the_repository_build_is_the_same_each_time_and_keeps_every_portability_rule() {
    let root = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
    let whole = Inputs::read(root).unwrap();
    let run = Run::from_env();
    // A shard builds a share of the builds alone, so a floor that guards against an empty build
    // must shrink with the share.
    let (inputs, divide) = match run {
        Run::Whole => (whole, 1),
        Run::Shard(shard) => {
            let plan = ShardPlan::by_build(&whole, shard.count).unwrap();
            show(&format!(
                "This job builds shard {shard} of the shader entries.\n{plan}"
            ));
            (plan.inputs(&whole, shard.index), shard.count)
        }
        Run::Determinism => {
            let plan = ShardPlan::by_entry(&whole, 1).unwrap();
            show(&format!(
                "This job builds the determinism entries twice, {}, at {:.1}% of the whole build each time.\n",
                DETERMINISM_ENTRIES.join(", "),
                plan.percent(plan.cost_of(DETERMINISM_ENTRIES))
            ));
            (subset::repository_subset(DETERMINISM_ENTRIES), 1)
        }
    };
    let cache = if run == Run::Determinism {
        Cache::disabled()
    } else {
        native_entries()
    };
    let (output, stats) = null3d_shaders::build_with_cache(&inputs, &cache).unwrap();
    if cache.is_on() {
        show(&format!(
            "The native build compiled {} entries and read {} from the per-entry cache.\n",
            stats.compiled, stats.reused
        ));
    }
    // The second build runs beside the portability checks, which read only this build. A shard
    // leaves both the second build and the comparison to the determinism job.
    let narrow =
        (!matches!(run, Run::Shard(_))).then(|| subset::repository_subset(DETERMINISM_ENTRIES));
    let checks = run != Run::Determinism;
    let (again, failures) = std::thread::scope(|scope| {
        let again = narrow
            .as_ref()
            .map(|narrow| scope.spawn(|| null3d_shaders::build(narrow).unwrap()));
        let failures: Vec<String> = if checks {
            [
                glsl_keeps_the_rules_of_strict_drivers_and_webgl2(&output, divide),
                glsl_declares_no_structure_value(&output),
                wgsl_has_only_number_literals_that_safari_reads(&output, divide),
                standard_material_samples_each_map_without_a_switch_on_webgpu(&output),
                each_function_drops_fragments_in_one_test(&output),
            ]
            .into_iter()
            .filter_map(Result::err)
            .collect()
        } else {
            Vec::new()
        };
        (again.map(|again| again.join().unwrap()), failures)
    });
    let mut failures = failures;
    if checks {
        failures.extend(the_shader_compiler_builds_every_entry_of_the_repository(
            &inputs, &output,
        ));
    }
    if let Some(again) = again {
        // Rendering every module of a build costs minutes on the larger entries, so each output is
        // rendered once and both checks read the same modules.
        let written = typescript(&narrowed(output, &again, DETERMINISM_ENTRIES));
        let again_written = typescript(&again);
        failures.extend(
            [
                same_modules(&written, &again_written),
                every_module_kind(&again_written),
            ]
            .into_iter()
            .filter_map(Result::err),
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// The per-entry cache that the native build reads, when `NULL3D_SHADER_ENTRIES` names its
/// folder: the `<entries-dir>/<stamp>` that the shader tool's `--cache-keys` prints, whose last
/// name is the compiler's stamp. CI's shader-entries jobs compile every entry natively before its
/// shader-compiler shards start, so a shard reads its share there and spends its time on the
/// shader compiler alone. An entry that the folder lacks compiles, as with no cache. Without the
/// variable the cache is off.
fn native_entries() -> Cache {
    std::env::var_os("NULL3D_SHADER_ENTRIES").map_or_else(Cache::disabled, |folder| {
        let folder = std::path::PathBuf::from(folder);
        let stamp = folder
            .file_name()
            .and_then(|name| name.to_str())
            .expect("NULL3D_SHADER_ENTRIES ends in the compiler's stamp")
            .to_owned();
        Cache::at(&folder, &stamp)
    })
}

/// The part of the repository test that this process runs, as `NULL3D_SHADER_SHARD` names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Run {
    /// No shard, or a value that names none: the whole manifest, every check and the determinism
    /// check, as a run on one machine makes them. A typo costs time, not truth.
    Whole,
    /// `i/n`: shard `i` of `n`, counted from 0, of a split by build ([`ShardPlan::by_build`]).
    /// It builds its share of the builds and runs every check that reads them, and never the
    /// determinism check.
    Shard(Shard),
    /// `determinism`: the determinism check alone, which builds its entries twice.
    Determinism,
}

impl Run {
    fn from_env() -> Self {
        match std::env::var("NULL3D_SHADER_SHARD") {
            Ok(spec) if spec.trim() == "determinism" => Self::Determinism,
            Ok(spec) => Shard::parse(&spec).map_or(Self::Whole, Self::Shard),
            Err(_) => Self::Whole,
        }
    }
}

/// Writes a line for the job's log. It goes to the stream itself, past the test harness's capture
/// of `eprintln!`, so a passing run under `cargo test` shows it too.
fn show(text: &str) {
    let _ = std::io::Write::write_all(&mut std::io::stderr(), text.as_bytes());
}

/// The whole build's entries for the determinism subset, with the subset build's own records of
/// which entries load by device and by feature. The two outputs then make the same modules when
/// every entry and the module generation agree, so the modules can be compared whole.
fn narrowed(mut output: Output, again: &Output, names: &[&str]) -> Output {
    output
        .shaders
        .retain(|name, _| names.contains(&name.as_str()));
    output
        .pipelines
        .retain(|name, _| names.contains(&name.as_str()));
    output.by_device = again.by_device.clone();
    output.first_use = again.first_use.clone();
    output.first_use_shaders = again.first_use_shaders.clone();
    output
}

/// Fails unless the build writes a module of every kind: the main module, the features module, the
/// permutations module, a device module, a shared-paragraph table, a whole-shader first-use module
/// and a combined loader table. The check keeps the determinism comparison covering each kind when
/// the manifest changes.
fn every_module_kind(modules: &BTreeMap<String, String>) -> Result<(), String> {
    let names: Vec<&str> = modules
        .keys()
        .map(|path| path.rsplit('/').next().unwrap_or(path))
        .collect();
    let has = |prefix: &str, suffix: &str| {
        names
            .iter()
            .any(|name| name.starts_with(prefix) && name.ends_with(suffix))
    };
    let kinds = [
        ("the main module", names.contains(&"shaders.ts")),
        ("the features module", names.contains(&"shader-features.ts")),
        (
            "the permutations module",
            names.contains(&"shader-permutations.ts"),
        ),
        ("a device module", has("shaders-", ".js")),
        ("a shared-paragraph table", has("shader-paragraphs-", ".js")),
        (
            "a whole-shader first-use module",
            names.iter().any(|name| {
                name.starts_with("shaders-")
                    && (name.ends_with("-wgsl.ts") || name.ends_with("-glsl.ts"))
            }),
        ),
        (
            // The split names each loader table after its feature family, such as
            // `shaders-wgsl-combos-bump.ts`, so the name holds `-combos` and ends with the family.
            "a combined loader table",
            names.iter().any(|name| {
                name.starts_with("shaders-") && name.contains("-combos") && name.ends_with(".ts")
            }),
        ),
    ];
    let missing: Vec<&str> = kinds
        .into_iter()
        .filter_map(|(kind, present)| (!present).then_some(kind))
        .collect();
    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "the determinism entries make no {}",
            missing.join(", no ")
        ))
    }
}

/// The most builds of an entry that a sampled run gives the shader compiler. The largest entry has
/// over 70,000, and a CI machine's four processes rebuild about nine a second.
const SAMPLED_BUILDS: u64 = 400;

/// How much of each entry goes through the shader compiler.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Compare {
    /// Every build.
    Full,
    /// One piece of at most [`SAMPLED_BUILDS`] builds of each entry, or of each part of an entry that
    /// the run's shard holds.
    Sample,
}

impl Compare {
    /// The comparison that `NULL3D_SHADER_COMPARE` asks for: `sample`, or every build for any other
    /// value and without it. A typo costs time, not truth.
    fn from_env() -> Self {
        match std::env::var("NULL3D_SHADER_COMPARE") {
            Ok(value) if value.trim() == "sample" => Self::Sample,
            _ => Self::Full,
        }
    }
}

/// The piece of `part` of the entry `name`, which makes `cost` builds, that a sampled run compares.
/// A hash of the name chooses it, so a new entry joins the sample by itself, and a run repeats the
/// piece of the run before. The hash holds the part's index too, so the shards that share a large
/// entry take builds of different places. An entry's builds follow the bits of its permutation
/// words, so an odd count of pieces makes the places of one piece mix those bits.
fn sampled_piece(name: &str, part: Part, cost: u64) -> Part {
    let pieces = cost.div_ceil(SAMPLED_BUILDS) | 1;
    // FNV-1a, whose result no release of the standard library changes.
    let hash = name
        .bytes()
        .chain(part.index.to_string().bytes())
        .fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        });
    let count = |value: u64| usize::try_from(value).expect("a count of pieces");
    part.piece(count(hash % pieces), count(pieces))
}

/// The pieces of the entries of `inputs` that go through the shader compiler, each with the inputs
/// that build it alone. A sample takes one of each entry. Otherwise the pieces hold every build, and
/// an entry that costs more than an even share of the compiler `processes` goes to them in several,
/// so no process spends the run on one entry while the others wait.
fn compiler_pieces(inputs: &Inputs, compare: Compare, processes: u64) -> Vec<(String, Inputs)> {
    let costs = null3d_shaders::entry_costs(inputs).expect("the shader manifest");
    assert!(!costs.is_empty(), "the manifest names no shader");
    let total: u64 = costs.iter().map(|(_, cost)| cost).sum();
    let mut pieces = Vec::new();
    for (name, cost) in costs {
        let alone = null3d_shaders::narrowed(inputs, &[&name]);
        let part = alone.parts.get(&name).copied().unwrap_or(Part::WHOLE);
        let parts = match compare {
            Compare::Sample => vec![sampled_piece(&name, part, cost)],
            Compare::Full => {
                let count = (cost * processes)
                    .div_ceil(total.max(1))
                    .clamp(1, cost.max(1));
                let count = usize::try_from(count).expect("a count of pieces");
                (0..count).map(|piece| part.piece(piece, count)).collect()
            }
        };
        for one_part in parts {
            let mut one = alone.clone();
            if one_part != part {
                one.parts.insert(name.clone(), one_part);
            }
            pieces.push((name.clone(), one));
        }
    }
    pieces
}

/// A sample must reach every entry with a bounded piece, or a run would pass with an entry that
/// the shader compiler never built.
#[test]
fn a_sampled_run_gives_the_shader_compiler_a_bounded_piece_of_every_entry() {
    let root = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
    let whole = Inputs::read(root).unwrap();
    let builds: BTreeMap<String, u64> = null3d_shaders::entry_costs(&whole)
        .unwrap()
        .into_iter()
        .filter(|&(_, builds)| builds > 0)
        .collect();
    assert!(!builds.is_empty(), "the manifest names no shader");
    let plan = ShardPlan::by_build(&whole, 6).unwrap();
    let mut sampled = std::collections::BTreeSet::new();
    for shard in 0..6 {
        for (name, piece) in compiler_pieces(&plan.inputs(&whole, shard), Compare::Sample, 4) {
            let part = piece.parts.get(&name).copied().unwrap_or(Part::WHOLE);
            let held = part.builds_of(builds.get(&name).copied().unwrap_or(0));
            assert!(
                held <= SAMPLED_BUILDS,
                "{name} gives {held} builds in shard {shard}"
            );
            if held > 0 {
                sampled.insert(name);
            }
        }
    }
    let missed: Vec<&String> = builds
        .keys()
        .filter(|&name| !sampled.contains(name))
        .collect();
    assert!(missed.is_empty(), "no piece of {missed:?}");
}

/// Builds each entry of the manifest alone through the shader compiler when
/// `NULL3D_SHADER_COMPILER` is set, or a piece of each ([`Compare`]), and gives a failure for each
/// piece whose result differs from the native build of these inputs for that entry. The failures
/// join the test's other checks, so a run reports a difference beside every rule that the native
/// build breaks. Comparing with that build is what keeps the entry built once: the reference
/// `output` is the build the test's other checks read. An entry that builds nothing of its own, such
/// as the template of custom materials, has no such build and is skipped.
fn the_shader_compiler_builds_every_entry_of_the_repository(
    inputs: &Inputs,
    output: &Output,
) -> Vec<String> {
    if std::env::var_os("NULL3D_SHADER_COMPILER").is_none() {
        return Vec::new();
    }
    let compare = Compare::from_env();
    let mut pieces = compiler_pieces(inputs, compare, compiler_processes() as u64);
    pieces.retain(|(name, _)| output.shaders.contains_key(name));
    let requests: Vec<Inputs> = pieces.iter().map(|(_, piece)| piece.clone()).collect();
    let mut failures = Vec::new();
    let mut compared = 0;
    build_each_in_shader_compiler(&requests, |index, compiled| {
        let (name, piece) = &pieces[index];
        let builds = &null3d_shaders::build_names(piece).expect("the piece's manifest")[name];
        compared += builds.len();
        failures.extend(same(name, &compiled, &one_entry(name, output, builds)).err());
    });
    let native: usize = output.shaders.values().map(BTreeMap::len).sum();
    show(&format!(
        "The shader compiler rebuilt {compared} of the native build's {native} builds, in {} pieces.\n",
        pieces.len()
    ));
    failures
}

/// The result that the native build of the shard gives for one entry, with the named builds alone,
/// in the shape of a response to a build of those builds alone.
fn one_entry(name: &str, output: &Output, builds: &[String]) -> serde_json::Value {
    let entry = |built: serde_json::Value| {
        let mut one = serde_json::Map::new();
        one.insert(name.to_owned(), built);
        serde_json::Value::Object(one)
    };
    let wanted: std::collections::BTreeSet<&String> = builds.iter().collect();
    let kept: BTreeMap<&String, &null3d_shaders::VariantOutput> = output.shaders[name]
        .iter()
        .filter(|(build, _)| wanted.contains(build))
        .collect();
    assert_eq!(
        kept.len(),
        builds.len(),
        "the native build of {name} lacks some of the builds that the piece makes"
    );
    let mut built = serde_json::Map::new();
    built.insert(
        "shaders".to_owned(),
        entry(serde_json::to_value(kept).expect("the entry's builds")),
    );
    built.insert(
        "pipelines".to_owned(),
        entry(serde_json::to_value(&output.pipelines[name]).expect("the entry's pipelines")),
    );
    let mut response = serde_json::Map::new();
    response.insert("ok".to_owned(), serde_json::Value::Bool(true));
    response.insert("output".to_owned(), serde_json::Value::Object(built));
    serde_json::Value::Object(response)
}

/// Compares the modules that two builds write. The builds need not have had the same entries:
/// [`narrowed`] gives the whole build the second build's shape before the comparison.
fn same_modules(
    written: &BTreeMap<String, String>,
    again: &BTreeMap<String, String>,
) -> Result<(), String> {
    if written == again {
        Ok(())
    } else {
        Err("two builds of the same shaders wrote different modules".to_owned())
    }
}

/// Runs `check` once on each of `texts`, spread over the machine's cores, and gives back its answer
/// for each. Many builds share a text, and the rules read every line of every text, so a check of
/// each build's text in turn on one core took most of a CI shard's time beside its build.
fn each_distinct<K: Copy + Eq + std::hash::Hash + Send + Sync, T: Send>(
    texts: impl Iterator<Item = K>,
    check: impl Fn(K) -> T + Sync,
) -> std::collections::HashMap<K, T> {
    let texts: std::collections::HashSet<K> = texts.collect();
    let texts: Vec<K> = texts.into_iter().collect();
    let threads = std::thread::available_parallelism().map_or(1, std::num::NonZeroUsize::get);
    let chunk = texts.len().div_ceil(threads).max(1);
    std::thread::scope(|scope| {
        let check = &check;
        let workers: Vec<_> = texts
            .chunks(chunk)
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|&text| (text, check(text)))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap())
            .collect()
    })
}

/// Runs `check` once on each distinct GLSL stage of a build, a text and whether it is a fragment
/// stage ([`each_distinct`]).
fn each_distinct_glsl_stage<T: Send>(
    output: &Output,
    check: impl Fn(&str, bool) -> T + Sync,
) -> std::collections::HashMap<(&str, bool), T> {
    let builds = output.shaders.values().flat_map(BTreeMap::values);
    let programs = builds.flat_map(|built| built.glsl.iter().flat_map(BTreeMap::values));
    let stages = programs.flat_map(|program| {
        [
            (&*program.vertex.source, false),
            (&*program.fragment.source, true),
        ]
    });
    each_distinct(stages, |(source, fragment)| check(source, fragment))
}

fn glsl_keeps_the_rules_of_strict_drivers_and_webgl2(
    output: &Output,
    divide: usize,
) -> Result<(), String> {
    let found = each_distinct_glsl_stage(output, |source, fragment| {
        let mut found = precision_breaks(source, fragment);
        found.extend(newer_built_in_calls(source));
        found
    });
    let mut breaks = Vec::new();
    let mut stages = 0;
    for (shader, variants) in &output.shaders {
        for (variant, built) in variants {
            for (pipeline, program) in built.glsl.iter().flatten() {
                for (stage, fragment) in [(&program.vertex, false), (&program.fragment, true)] {
                    stages += 1;
                    let kind = if fragment { "fragment" } else { "vertex" };
                    breaks.extend(
                        found[&(&*stage.source, fragment)].iter().map(|b| {
                            format!("{shader}.{variant} ({pipeline}, {kind} shader), {b}")
                        }),
                    );
                }
            }
        }
    }
    if stages <= (100 / divide).max(1) {
        return Err(format!("only {stages} GLSL shaders were built"));
    }
    if !breaks.is_empty() {
        return Err(format!(
            "GLSL that Mali GPUs or WebGL2 reject:\n{}",
            breaks.join("\n")
        ));
    }
    Ok(())
}

/// Fails when a built GLSL shader declares a structure-typed local, parameter or result. A
/// uniform block's own declaration is the only place a structure type may name a variable.
fn glsl_declares_no_structure_value(output: &Output) -> Result<(), String> {
    let found = each_distinct_glsl_stage(output, |source, _| structure_variables(source));
    let mut breaks = Vec::new();
    for (shader, variants) in &output.shaders {
        for (variant, built) in variants {
            for (pipeline, program) in built.glsl.iter().flatten() {
                for (source, fragment, kind) in [
                    (&program.vertex.source, false, "vertex"),
                    (&program.fragment.source, true, "fragment"),
                ] {
                    for member in &found[&(&**source, fragment)] {
                        breaks.push(format!(
                            "{shader}.{variant} ({pipeline}, {kind} shader): {member}"
                        ));
                    }
                }
            }
        }
    }
    if breaks.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "GLSL that holds a structure in a variable, which the Adreno 619 driver of a Galaxy Tab A9 Plus stores at 16 bits:\n{}",
            breaks.join("\n")
        ))
    }
}

/// Every line of `source` that declares a structure-typed local, parameter or result.
fn structure_variables(source: &str) -> Vec<String> {
    let structs = structure_names(source);
    let mut found = Vec::new();
    let mut inside = false;
    for (number, line) in source.lines().enumerate() {
        let text = line.trim();
        if text.starts_with("struct ") && text.ends_with('{') {
            inside = true;
            continue;
        }
        if inside {
            if text.starts_with('}') {
                inside = false;
            }
            continue;
        }
        // A uniform block may name its structure type; it is the one allowed declaration.
        if text.contains("uniform ") && text.contains('{') {
            continue;
        }
        if structs.iter().any(|name| declares_structure(text, name)) {
            found.push(format!("line {}: {text}", number + 1));
        }
    }
    found
}

/// The names of the structures that `source` declares.
fn structure_names(source: &str) -> Vec<String> {
    source
        .lines()
        .filter_map(|line| {
            let rest = line.trim().strip_prefix("struct ")?;
            let name = rest.split([' ', '{']).next()?;
            (!name.is_empty()).then(|| name.to_owned())
        })
        .collect()
}

/// True when `line` declares a variable or a function of the structure type `name`.
fn declares_structure(line: &str, name: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.';
    let mut from = 0;
    while let Some(at) = line[from..].find(name) {
        let at = from + at;
        from = at + name.len();
        let whole = line[..at].chars().next_back().is_none_or(|c| !word(c));
        let next = line[from..].chars().next();
        let after = line[from..].trim_start();
        if whole
            && next.is_some_and(|c| c.is_ascii_whitespace())
            && after
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        {
            return true;
        }
    }
    false
}

/// A shader whose helpers take, return and hold structures, take pointers to them, and read
/// `modf` and `frexp` results, with a private structure that has an initial value.
const STRUCTURED: &str = r"#import null3d::math

struct Values {
    color: vec3f,
    alpha: f32,
}

struct VertexOut {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}

var<private> tint: Values = Values(vec3f(0.25, 0.5, 0.75), 3.0);

fn bright(v: Values) -> Values {
    var out: Values;
    out.color = v.color * 2.0;
    out.alpha = v.alpha;
    return out;
}

fn brighten(s: ptr<function, Values>) {
    (*s).color = (*s).color * 2.0;
}

fn halve(s: ptr<function, Values>) {
    brighten(s);
    (*s).alpha = (*s).alpha * 0.5;
}

fn fade(s: ptr<private, Values>) {
    (*s).alpha = (*s).alpha * 0.5;
}

@vertex
fn vs_main(@location(0) position: vec3f) -> VertexOut {
    var out: VertexOut;
    out.position = vec4f(position, 1.0);
    out.uv = position.xy;
    return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4f {
    var v = bright(Values(vec3f(in.uv, 0.5), 1.0));
    brighten(&v);
    halve(&v);
    fade(&tint);
    let parts = modf(in.uv.x * 4.0);
    let split = frexp(in.uv * 8.0);
    let mixed = vec3f(parts.fract, parts.whole, f32(split.exp.x)) * split.fract.y;
    return vec4f(v.color * tint.color * tint.alpha + mixed, v.alpha) * null3d::math::square(1.0);
}
";

#[test]
fn glsl_declares_no_structure_variable() {
    let output = build(&project(
        STRUCTURED,
        &[("v", "{ targets = [\"glsl\"] }")],
        &[],
    ))
    .expect("the shader builds");
    let program = &output.shaders["shader"]["v"].glsl.as_ref().expect("GLSL")["main"];
    for (source, kind) in [
        (&program.vertex.source, "vertex"),
        (&program.fragment.source, "fragment"),
    ] {
        let found = structure_variables(source);
        assert!(
            found.is_empty(),
            "the {kind} shader holds a structure:\n{}\n{source}",
            found.join("\n")
        );
    }
    let fragment = &program.fragment.source;
    // The private structure's members keep its initial value.
    for member in ["tint_0_ = vec3(0.25, 0.5, 0.75);", "tint_1_ = 3.0;"] {
        assert!(
            fragment.contains(member),
            "`{member}` is missing:\n{fragment}"
        );
    }
    // The `modf` and `frexp` results are worked out member by member, with no helper.
    for helper in ["naga_modf", "naga_frexp"] {
        assert!(
            !fragment.contains(helper),
            "`{helper}` is called:\n{fragment}"
        );
    }
}

/// An array of structures stays one value, and a structure inside it is composed in place.
#[test]
fn glsl_builds_an_array_of_structures() {
    let shader = r"struct Values {
    color: vec3f,
    alpha: f32,
}

@vertex
fn vs_main(@location(0) position: vec3f) -> @builtin(position) vec4f {
    return vec4f(position, 1.0);
}

@fragment
fn fs_main(@builtin(position) at: vec4f) -> @location(0) vec4f {
    var list = array<Values, 2>(Values(vec3f(0.25), 0.5), Values(vec3f(0.75), 1.0));
    list[1] = Values(at.xyz, at.w);
    let picked = list[u32(at.x) % 2u];
    return vec4f(picked.color, picked.alpha);
}
";
    let output = build(&project(shader, &[("v", "{ targets = [\"glsl\"] }")], &[]))
        .expect("the shader builds");
    assert!(output.shaders["shader"]["v"].glsl.is_some());
}

#[test]
fn the_structure_check_finds_a_structure_variable() {
    let good = "struct S {\n    vec4 a;\n};\nlayout(std140) uniform U { S block; };\nvoid main() {\n    vec4 a = block.a;\n}\n";
    assert!(
        structure_variables(good).is_empty(),
        "{:?}",
        structure_variables(good)
    );
    let bad = "struct S {\n    vec4 a;\n};\nvoid main() {\n    S s = S(vec4(0.0));\n}\n";
    assert_eq!(
        structure_variables(bad).len(),
        1,
        "{:?}",
        structure_variables(bad)
    );
}

#[test]
fn the_precision_check_finds_each_break() {
    let good = "#version 300 es\n\nprecision highp float;\nprecision highp int;\n\nuniform highp sampler2D t;\nlayout(location = 0) out highp uvec4 color;\nprecision mediump float;\nvec3 f(vec3 c, highp int k) {\n    vec3 a[2];\n    a[0] = c * float(uint(k));\n    return a[0];\n}\nprecision highp float;\n";
    assert_eq!(precision_breaks(good, true), Vec::<String>::new());
    let bad = "#version 300 es\n\nuniform sampler2D t;\nprecision highp float;\nvoid main() {\n    vec3 a[2] = vec3[2](b, c);\n    vec3[2] d = a;\n    uvec4 u = uvec4(0u);\n}\nprecision mediump float;\n";
    let found = precision_breaks(bad, true);
    assert_eq!(found.len(), 7, "{found:#?}");
    assert!(found[0].contains("`precision highp float;` is missing"));
    assert!(found[1].contains("`precision highp int;` is missing"));
    assert!(found[2].starts_with("line 3: a sampler uniform"));
    assert!(found[3].starts_with("line 6: an array type with its size"));
    assert!(found[4].starts_with("line 7: an array type with its size"));
    assert!(found[5].starts_with("line 8: a whole number declared without a precision"));
    assert!(found[6].contains("ends at `mediump`"));
}

#[test]
fn the_built_in_check_finds_calls_that_webgl2_lacks() {
    let source = "uint s = (1u + uint(bitCount((word & 7u))));
float x = myldexp(a);
int b = findMSB(c);
";
    let found = newer_built_in_calls(source);
    assert_eq!(found.len(), 2, "{found:#?}");
    assert!(found[0].starts_with("line 1: `bitCount`"));
    assert!(found[1].starts_with("line 3: `findMSB`"));
}

fn wgsl_has_only_number_literals_that_safari_reads(
    output: &Output,
    divide: usize,
) -> Result<(), String> {
    let builds = output.shaders.values().flat_map(BTreeMap::values);
    let texts = builds.filter_map(|built| built.wgsl.as_ref().map(|wgsl| &*wgsl.source));
    let found = each_distinct(texts, literals_safari_refuses);
    let mut refused = Vec::new();
    let mut modules = 0;
    for (shader, variants) in &output.shaders {
        for (variant, built) in variants {
            let Some(wgsl) = &built.wgsl else { continue };
            modules += 1;
            refused.extend(
                found[&*wgsl.source]
                    .iter()
                    .map(|literal| format!("{shader}.{variant}: {literal}")),
            );
        }
    }
    if modules <= (100 / divide).max(1) {
        return Err(format!("only {modules} WGSL modules were built"));
    }
    if !refused.is_empty() {
        return Err(format!(
            "number literals that Safari 26 refuses:\n{}",
            refused.join("\n")
        ));
    }
    Ok(())
}

fn standard_material_samples_each_map_without_a_switch_on_webgpu(
    output: &Output,
) -> Result<(), String> {
    // A switch that picked each map's texture by its slot, though the slot was a constant at each
    // call, made every textured draw many times slower in Chrome on Apple GPUs with a multisampled
    // target (decision record D-89). Only the WebGL2 builds pick a shared unit with a switch.
    // A shard builds a share of the builds, so it may hold this entry, a part of it or none of
    // it. Each shard checks the builds it holds, and together the shards check every build.
    let Some(entry) = output.shaders.get("standard_maps") else {
        return Ok(());
    };
    let mut switches = Vec::new();
    let mut modules = 0;
    for (variant, built) in entry {
        let Some(wgsl) = &built.wgsl else { continue };
        modules += 1;
        if wgsl.source.contains("switch ") {
            switches.push(format!(
                "standard_maps.{variant} picks a texture with a switch"
            ));
        }
    }
    if modules <= 10 {
        return Err(format!("only {modules} WGSL modules were built"));
    }
    if !switches.is_empty() {
        return Err(switches.join("\n"));
    }
    Ok(())
}

/// Checks that no function of a build tests twice whether to drop its fragment.
/// It counts inside each function, so it does not see a test in a called function.
///
/// On a Pixel 7 (Mali-G710, driver r36p0), a line whose shader held a test for its dashes and one
/// for its round ends left black gaps: the solid surface behind the dropped fragments was missing.
/// With one test for both reasons it drew whole, and the place of that test made no difference. A
/// build that fades between levels of detail may hold a second test, after its alpha test. Fences
/// that a map cuts out and that fade, lit and unlit, drew whole on that phone.
fn each_function_drops_fragments_in_one_test(output: &Output) -> Result<(), String> {
    let mut texts = Vec::new();
    for (shader, variants) in &output.shaders {
        for (variant, built) in variants {
            let wgsl = built.wgsl.iter().map(|wgsl| &*wgsl.source);
            let programs = built.glsl.iter().flat_map(|programs| programs.values());
            let glsl = programs.map(|program| &*program.fragment.source);
            for source in wgsl.chain(glsl) {
                texts.push((shader, variant, (source, variant.contains("lod_fade"))));
            }
        }
    }
    let found = each_distinct(texts.iter().map(|&(_, _, text)| text), |(source, fades)| {
        // Most builds drop fragments in one place at most, which a plain search shows.
        if source.matches("discard").count() < 2 {
            return Vec::new();
        }
        repeated_discards(source, fades)
    });
    let mut faults = Vec::new();
    for (shader, variant, text) in &texts {
        faults.extend(
            found[text]
                .iter()
                .map(|fault| format!("{shader}.{variant}: {fault}")),
        );
    }
    if !faults.is_empty() {
        return Err(format!(
            "functions that drop fragments in more than one test. Gather the reasons in one \
             variable, and discard once:\n{}",
            faults.join("\n")
        ));
    }
    Ok(())
}

/// Each function of a built shader that discards in more places than it may, with the number of
/// places. A function may discard in one place. A build that `fades` may do it in two, each in a
/// test of its own that no other branch holds.
fn repeated_discards(source: &str, fades: bool) -> Vec<String> {
    let mut faults = Vec::new();
    let mut name = "";
    let mut depth = 0_usize;
    let mut discards: Vec<usize> = Vec::new();
    for line in source.lines() {
        if depth == 0 && line.contains('(') {
            name = line.split('(').next().unwrap_or(line).trim();
        }
        for mark in line.split_inclusive(['{', '}', ';']) {
            if mark.ends_with('{') {
                depth += 1;
            } else if mark.ends_with('}') {
                depth = depth.saturating_sub(1);
            } else if mark.trim() == "discard;" {
                discards.push(depth);
            }
        }
        if depth == 0 {
            let in_a_row = fades && discards.len() == 2 && discards.iter().all(|&at| at == 2);
            if discards.len() > 1 && !in_a_row {
                faults.push(format!("`{name}` discards in {} places", discards.len()));
            }
            discards.clear();
        }
    }
    faults
}

#[test]
fn the_discard_check_finds_a_second_test() {
    let one =
        "fn fs(at: f32) -> f32 {\n    if at > 1.0 {\n        discard;\n    }\n    return at;\n}\n";
    let two = one.replace(
        "    return",
        "    if at < 0.0 {\n        discard;\n    }\n    return",
    );
    assert!(repeated_discards(one, false).is_empty());
    // Two functions with a test each stay apart.
    assert!(repeated_discards(&format!("{one}{one}"), false).is_empty());
    assert_eq!(
        repeated_discards(&two, false),
        ["`fn fs` discards in 2 places"]
    );
    assert!(repeated_discards(&two, true).is_empty());
    let inside = one.replace(
        "        discard;\n",
        "        if at > 2.0 {\n            discard;\n        } else {\n            discard;\n        }\n",
    );
    assert_eq!(
        repeated_discards(&inside, true),
        ["`fn fs` discards in 2 places"]
    );
}

/// The soft edges read the map of the highest casters that `sun_reach.wgsl` draws. Each file holds
/// the size of the squares and the place of each cascade's part, since the code of the soft edges
/// joins the materials as text and can import nothing.
#[test]
fn the_soft_edges_and_the_map_of_the_highest_casters_agree_on_its_parts() {
    let path = format!("{}/wgsl/sun_reach.wgsl", env!("CARGO_MANIFEST_DIR"));
    let map = std::fs::read_to_string(&path).unwrap();
    let shadows = library_module("shadows");
    let bare = |text: &str| -> String {
        let kept = |c: &char| !c.is_whitespace();
        text.replace(".0", "")
            .replace("u,", ",")
            .replace("u)", ")")
            .chars()
            .filter(kept)
            .collect()
    };
    let (map, shadows) = (bare(&map), bare(&shadows));
    assert!(map.contains("constBLOCK:u32=32u;"));
    assert!(shadows.contains("constSUN_SOFT_BLOCK:f32=32;"));
    let parts = "(select(128,0,cascade==1),select(0,128,cascade==1||cascade==2))";
    for text in [map, shadows] {
        assert_eq!(text.replace("1u||", "1||").matches(parts).count(), 1);
    }
}

/// Where the shadow map's texels are coarse, the search leaves out no place, so a pixel there must
/// not pay for the two reads that would tell it so.
#[test]
fn coarse_texels_read_no_map_of_the_highest_casters() {
    let shadows = library_module("shadows");
    let from = shadows.find("fn sun_soft_limit(").unwrap();
    let body = &shadows[from..from + shadows[from..].find("\n}").unwrap()];
    let saves = body.find("slack + 2.0 * texel >= reach").unwrap();
    let read = body.find("sun_soft_nearest(").unwrap();
    assert!(saves < read && body[saves..read].contains("return reach;"));
}

/// Builds share texts, and the rule reads each text once, so it must still name every build that
/// holds a fault, on both GPU paths.
#[test]
fn the_discard_rule_names_each_build_that_holds_a_second_test() {
    let source = "@vertex
fn vs_main() -> @builtin(position) vec4f { return vec4f(0.0); }

@fragment
fn fs_main(@builtin(position) at: vec4f) -> @location(0) vec4f {
    if at.x > 1.0 { discard; }
#ifdef TWICE
    if at.y > 1.0 { discard; }
#endif
    return vec4f(1.0);
}
";
    let variants = [
        ("once", "{ targets = [\"wgsl\", \"glsl\"] }"),
        ("one", "{ targets = [\"wgsl\"], defs = [\"TWICE\"] }"),
        ("other", "{ targets = [\"wgsl\"], defs = [\"TWICE\"] }"),
        ("webgl2", "{ targets = [\"glsl\"], defs = [\"TWICE\"] }"),
    ];
    let output = null3d_shaders::build(&project(source, &variants, &[])).unwrap();
    let faults = each_function_drops_fragments_in_one_test(&output).unwrap_err();
    let named: Vec<&str> = faults
        .lines()
        .skip(1)
        .filter_map(|line| line.split(':').next())
        .collect();
    assert_eq!(named, ["shader.one", "shader.other", "shader.webgl2"]);
}

#[test]
fn the_line_shaders_drop_fragments_in_one_test() {
    let output = null3d_shaders::build(&subset::repository_subset(&["line", "line_lit"])).unwrap();
    each_function_drops_fragments_in_one_test(&output).unwrap();
}

/// The WGSL calls that only a fragment shader may make.
const FRAGMENT_ONLY: &[&str] = &[
    "textureSample",
    "textureSampleBias",
    "textureSampleCompare",
    "textureSampleCompareLevel",
    "textureSampleGrad",
    "textureGather",
    "textureGatherCompare",
    "dpdx",
    "dpdxCoarse",
    "dpdxFine",
    "dpdy",
    "dpdyCoarse",
    "dpdyFine",
    "fwidth",
    "fwidthCoarse",
    "fwidthFine",
];

/// The text of every function that `module`'s entry point with `attribute` calls, itself included.
fn functions_reached_from(module: &str, attribute: &str) -> String {
    let lines: Vec<&str> = module.lines().collect();
    let mut bodies: BTreeMap<String, String> = BTreeMap::new();
    for (at, line) in lines.iter().enumerate() {
        let Some(rest) = line.strip_prefix("fn ") else {
            continue;
        };
        let name = rest.split('(').next().unwrap().trim().to_owned();
        let end = at
            + lines[at..]
                .iter()
                .position(|line| line.trim_end() == "}")
                .unwrap_or_else(|| panic!("the end of fn {name}"));
        bodies.insert(name, lines[at..=end].join("\n"));
    }
    let entry = format!("{attribute}\nfn ");
    let start = module
        .find(&entry)
        .unwrap_or_else(|| panic!("no {attribute} entry point"));
    let name = module[start + entry.len()..]
        .split('(')
        .next()
        .unwrap()
        .trim()
        .to_owned();
    let mut reached: Vec<String> = Vec::new();
    let mut pending = vec![name];
    while let Some(name) = pending.pop() {
        if reached.contains(&name) {
            continue;
        }
        let Some(body) = bodies.get(&name) else {
            continue;
        };
        reached.push(name);
        for (at, _) in body.match_indices('(') {
            let bytes = body.as_bytes();
            let mut first = at;
            while first > 0
                && (bytes[first - 1].is_ascii_alphanumeric() || bytes[first - 1] == b'_')
            {
                first -= 1;
            }
            let called = &body[first..at];
            if bodies.contains_key(called) && !reached.iter().any(|name| name == called) {
                pending.push(called.to_owned());
            }
        }
    }
    reached
        .iter()
        .map(|name| bodies[name].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

/// WGSL lets only a fragment shader call a filtering sample, a gather, a comparison, or a
/// derivative. Naga validates neither stage rule, so the shader build accepts a vertex stage that
/// calls one, and Chrome's Tint then refuses that pipeline on WebGPU. The particle builds that take
/// the scene's light read the sun's shadow from their vertex stage, so none of the particle builds'
/// vertex entry points may reach such a call.
#[test]
fn the_particle_vertex_stages_reach_no_fragment_only_call() {
    let names = [
        "particle",
        "particle_map",
        "particle_lit",
        "particle_lit_map",
        "particle_strip",
        "particle_strip_lit",
        "particle_depth",
        "particle_depth_ms",
    ];
    let output = null3d_shaders::build(&subset::repository_subset(&names)).unwrap();
    let mut checked = 0;
    for (shader, variants) in &output.shaders {
        for (variant, built) in variants {
            if let Some(wgsl) = &built.wgsl {
                let vertex = functions_reached_from(&wgsl.source, "@vertex");
                for call in FRAGMENT_ONLY {
                    assert!(
                        !vertex.contains(&format!("{call}(")),
                        "{shader} ({variant}) calls {call} from its vertex stage"
                    );
                }
                checked += 1;
            }
            if let Some(programs) = &built.glsl {
                for (pipeline, program) in programs {
                    let vertex = &program.vertex.source;
                    for call in [
                        "texture(",
                        "textureGrad(",
                        "textureGather(",
                        "dFdx(",
                        "dFdy(",
                        "fwidth(",
                    ] {
                        assert!(
                            !vertex.contains(call),
                            "{shader} ({variant}, {pipeline}) calls {call} from its vertex stage"
                        );
                    }
                    checked += 1;
                }
            }
        }
    }
    assert!(checked >= names.len(), "checked {checked} particle builds");
}

/// A leaf's cut parts lie in front of what shows through them, and the camera's depth prepass leaves
/// them out, so each layer of them runs the lit shader. It must drop them before the light that they
/// would pay for, and after every derivative, which a dropped fragment still helps its neighbors
/// compute.
#[test]
fn a_cut_out_drops_its_fragment_before_the_light_and_after_every_derivative() {
    let path = format!("{}/wgsl/lit.wgsl", env!("CARGO_MANIFEST_DIR"));
    let module = std::fs::read_to_string(&path).unwrap();
    let shade = function_text(&module, "shade");
    let code: Vec<&str> = shade
        .lines()
        .map(|line| line.split("//").next().unwrap())
        .collect();
    let lines = |words: &[&str]| -> Vec<usize> {
        (0..code.len())
            .filter(|&n| words.iter().any(|word| code[n].contains(word)))
            .collect()
    };
    let drops = lines(&["discard;", "drop_where("]);
    let derivatives = lines(&["dpdx", "dpdy", "fwidth", "alpha_hash_threshold("]);
    let light = lines(&["light_surface("]);
    assert_eq!((drops.len(), light.len()), (5, 1), "{drops:?} {light:?}");
    assert!(!derivatives.is_empty(), "the function takes no derivative");
    assert!(derivatives.last() < drops.first());
    assert!(drops.last() < light.first());
    for line in drops {
        assert!(
            code[line + 1..line + 4]
                .iter()
                .any(|text| text.contains("return")),
            "line {line} of the function goes on to the light"
        );
    }
}

/// The text of the repository's library module `null3d::<name>`.
fn library_module(name: &str) -> String {
    let path = format!("{}/wgsl/lib/{name}.wgsl", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// The lines of function `name` in a module, from its first line to the brace that closes it.
fn function_text<'a>(module: &'a str, name: &str) -> &'a str {
    let start = module
        .find(&format!("\nfn {name}("))
        .unwrap_or_else(|| panic!("no fn {name}"));
    let end = module[start..].find("\n}\n").expect("the function's end") + start;
    &module[start..end]
}

/// The value of a number constant `name` that a module declares.
fn number_constant(module: &str, name: &str) -> f32 {
    let line = module
        .lines()
        .find(|line| line.starts_with(&format!("const {name}: ")))
        .unwrap_or_else(|| panic!("no const {name}"));
    let value = line.split(" = ").nth(1).expect("a value");
    value
        .trim_end_matches(';')
        .trim_end_matches(['f', 'h', 'u'])
        .parse()
        .unwrap_or_else(|e| panic!("{line}: {e}"))
}

#[test]
fn the_probe_grid_shader_never_divides_by_the_raw_inverse_spacing() {
    // The renderer sends an inverse spacing of 0 for an axis whose spacing is 0 or less, which is
    // how it encodes an axis one probe deep. A division by that value gives infinity, and a normal
    // component of 0 then turns the sample point into NaN, which the clamp hides on some GPUs
    // only. So the divisor takes 1 in place of the 0, and every other axis divides by its own
    // inverse spacing exactly.
    let grid = library_module("probe_grid");
    for (number, line) in grid.lines().enumerate() {
        if line.trim_start().starts_with("//") {
            continue;
        }
        let Some((_, divisor)) = line.split_once('/') else {
            continue;
        };
        assert!(
            !divisor.contains("inverse"),
            "line {} divides by the raw inverse spacing: {line}",
            number + 1
        );
    }
    assert!(
        grid.contains("select(vec3f(1.0), inverse, inverse > vec3f(0.0))"),
        "the divisor must put 1 in place of an inverse spacing of 0"
    );
}

#[test]
fn the_half_builds_keep_roughness_to_the_fourth_power_a_normal_16_bit_float() {
    // GGX takes roughness to the fourth power. Below the smallest normal 16-bit float, 2^-14, a
    // GPU may flush it to zero, and the highlight's peak then divides by zero.
    let half = library_module("half");
    let floor = number_constant(&half, "ROUGHNESS_FLOOR");
    assert!(floor.powi(4) >= 2f32.powi(-14), "{floor} to the fourth");
    let direct = function_text(&half, "direct_light");
    assert!(
        direct.contains("max(m.roughness, ROUGHNESS_FLOOR)"),
        "{direct}"
    );
}

#[test]
fn direct_light_takes_the_shade_of_cracks_at_both_precisions() {
    // The library's page runs the full-precision copy alone, so this check holds the half copy to
    // the same factor.
    for (name, factor) in [
        ("lighting", "n_dot_l * m.openness * light"),
        ("half", "n_dot_l * f16(m.openness) * half_color(light)"),
    ] {
        let module = library_module(name);
        let direct = function_text(&module, "direct_light");
        assert!(direct.contains(factor), "{name}: {direct}");
    }
}

#[test]
fn direct_light_spreads_by_the_rough_model_at_both_precisions() {
    // The factor takes the cosines of the light and the view, and multiplies the light, in the half
    // copy too, which the library's page does not run.
    for (name, cosines, factor) in [
        (
            "lighting",
            "m.roughness, n_dot_l, saturate(dot(normal, to_view)), dot(to_light, to_view)",
            "* (shape * (1.0 - fresnel))",
        ),
        (
            "half",
            "m.roughness, f32(n_dot_l), f32(n_dot_v), dot(to_light, to_view)",
            "* (shape * (1.0h - dielectric))",
        ),
    ] {
        let module = library_module(name);
        let direct = function_text(&module, "direct_light");
        let direct = direct.split_whitespace().collect::<Vec<_>>().join(" ");
        let direct = direct.replace("( ", "(").replace(", )", ")");
        let call = format!("rough_diffuse({cosines})");
        assert!(direct.contains(&call), "{name}: {direct}");
        assert!(direct.contains(factor), "{name}: {direct}");
    }
}

#[test]
fn the_ambient_light_limits_its_irradiance_on_both_sides_at_both_precisions() {
    // A light map's texel times its strength can pass the largest 32-bit float, and a texel of 0
    // times that infinity is NaN. A negative texel, which a filter can leave, gives negative
    // infinity. The limit takes either infinity within the largest 16-bit float and NaN to 0
    // before the diffuse color multiplies it, at full and at half precision.
    for (name, product) in [
        ("lighting", "return limited * brdf_lambert(m.diffuse)"),
        ("half", "return vec3f(vec3h(limited) * diffuse"),
    ] {
        let module = library_module(name);
        let ambient = function_text(&module, "indirect_diffuse");
        assert!(
            ambient.contains("let limited = max(limit_hdr(irradiance), vec3f(-HDR_LIMIT));"),
            "{name}: {ambient}"
        );
        assert!(ambient.contains(product), "{name}: {ambient}");
    }
}

#[test]
fn the_sun_shadow_loops_run_the_same_passes_at_every_pixel() {
    // Adreno 830 ran a loop the wrong number of times when its pass count differed between pixels.
    // The cascade count comes from the uniforms, so it is the same at every pixel of a draw. A
    // fixed MAX_CASCADES passes slowed S4's scene pass at Low on Apple's GPUs.
    let shadows = library_module("shadows");
    // The light's strength mixes around the lookup, so the loops live in the function it mixes.
    let sun = function_text(&shadows, "sun_shadow_unmixed");
    let mixed = function_text(&shadows, "sun_shadow");
    assert!(
        mixed.contains("sun_shadow_unmixed("),
        "the strength must mix the lookup: {mixed}"
    );
    // Both lookups, the full one and the lowest tier's short one, share the loop that finds the
    // first cascade. The full one has another, which finds the cascade whose box holds the point.
    let first = function_text(&shadows, "sun_first");
    let quick = function_text(&shadows, "sun_quick");
    for (text, loops) in [(&sun, 1), (&first, 1), (&quick, 0)] {
        let found: Vec<&str> = text
            .lines()
            .map(str::trim)
            .filter(|line| {
                ["for ", "while ", "loop "]
                    .iter()
                    .any(|k| line.starts_with(k))
            })
            .collect();
        assert_eq!(found.len(), loops, "{text}");
        for header in found {
            assert_eq!(header, "for (var k = 0u; k < count; k++) {");
        }
    }
    for text in [&sun, &quick] {
        assert!(
            text.contains("let count = u32(shadows.cascades.forward.w);")
                && text.contains("sun_first(")
                && text.contains(", count)"),
            "{text}"
        );
    }
    assert_eq!(number_constant(&shadows, "MAX_CASCADES"), 4.0);
}

#[test]
fn hdr_color_stops_one_step_below_the_largest_16_bit_float() {
    // Some GPUs store a value past the largest 16-bit float, 65,504, as infinity. The limit keeps
    // one step of margin below it, as Unity's URP limits bloom's input.
    let color = library_module("color");
    let step = 2f32.powi(15 - 10);
    assert_eq!(number_constant(&color, "HDR_LIMIT"), 65_504.0 - step);
    let tonemap = library_module("tonemap");
    let finish = function_text(&tonemap, "finish");
    assert!(finish.contains("limit_hdr(c)"), "{finish}");
}

#[test]
fn the_temporal_resolve_limits_each_scene_color_that_it_reads() {
    // A sum in the scene color can pass the largest 16-bit float, which some GPUs store as
    // infinity. The neighborhood's spread turns infinity into NaN, which the history then keeps.
    let path = format!("{}/wgsl/taa.wgsl", env!("CARGO_MANIFEST_DIR"));
    let taa = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let read = function_text(&taa, "color_at");
    assert!(
        read.contains("return vec4f(limit_hdr(color.rgb), color.a);"),
        "{read}"
    );
    let reads = |texture: &str| -> Vec<&str> {
        taa.lines()
            .filter(|line| line.contains(&format!("textureLoad({texture},")))
            .map(str::trim)
            .collect()
    };
    let scene = reads("scene_color");
    assert!(scene.len() == 1 && read.contains(scene[0]), "{scene:?}");
    let opaque = reads("opaque_color");
    assert!(
        opaque.len() == 1 && opaque[0].contains("limit_hdr(textureLoad(opaque_color"),
        "{opaque:?}"
    );
}

#[test]
fn the_temporal_resolve_limits_the_color_that_becomes_its_history() {
    // The box clamps each YCoCg channel apart, so a history clamped to a corner of the box can
    // pass every neighbor's RGB value and the largest 16-bit float. What the resolve writes is
    // the next frame's history, so every color that it returns takes the scene color's limit.
    let path = format!("{}/wgsl/taa.wgsl", env!("CARGO_MANIFEST_DIR"));
    let taa = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let resolve = function_text(&taa, "resolve");
    let writes: Vec<&str> = resolve
        .lines()
        .map(str::trim)
        .filter(|line| line.starts_with("return "))
        .collect();
    assert!(
        !writes.is_empty() && writes.iter().all(|line| line.contains("limit_hdr(")),
        "{writes:?}"
    );
}
