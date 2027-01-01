//! Pieces of custom effects and tone curves, joined into the engine's built hosts by the engine's
//! own joiner (`packages/engine/src/gpu/effect-joiner.ts`, which Bun runs): each effect's items
//! before the host's chain, a curve's before the final pass's hook, each shared item once, and a
//! chain that calls each effect in turn. naga then reads and validates the joined WGSL, and a
//! check of the joined GLSL stands in for a WebGL2 driver.

mod made_names;
mod subset;

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::process::{Command, Stdio};

use null3d_shaders::{
    BuildError, Compiler, EffectOutput, EffectSource, Inputs, ModuleSource, PieceOutput,
    PostTemplates, VariantOutput,
};
use subset::repository_subset;

/// Brightens each pixel by a uniform: an effect that reads only its own pixel.
const GAIN: &str = "struct Uniforms { gain: f32 }

fn effect(input: EffectInput) -> vec4f {
    return vec4f(input.color.rgb * uniforms.gain, input.color.a);
}
";

/// Fades to gray with the distance: an effect that reads only its own pixel and the depth.
const FOG: &str = "fn effect(input: EffectInput) -> vec4f {
    let fade = 1.0 - exp(-effectDistance(input.uv) * 0.1);
    return vec4f(mix(input.color.rgb, vec3f(0.5), fade), input.color.a);
}
";

/// Splits the colors across: an effect that reads its neighbors, through a helper of its own.
const SPLIT: &str = "struct Uniforms { amount: f32 }

fn shifted(uv: vec2f, by: f32) -> vec4f {
    return effectColor(uv + vec2f(by, 0.0));
}

fn effect(input: EffectInput) -> vec4f {
    let step = uniforms.amount / input.size.x;
    return vec4f(shifted(input.uv, step).r, input.color.g, shifted(input.uv, -step).b, input.color.a);
}
";

/// Reads one neighbor through `effectPixel`.
const EDGE: &str = "fn effect(input: EffectInput) -> vec4f {
    let left = effectPixel(vec2i(input.pixel) - vec2i(1, 0));
    return abs(input.color - left);
}
";

/// Reinhard's tone curve.
const REINHARD: &str = "fn toneCurve(color: vec3f) -> vec3f {
    return color / (vec3f(1.0) + color);
}
";

/// Light shafts from the sky toward a point: an effect that reads only its own pixel and the depth
/// in a loop. naga's GLSL keeps a flag for each loop under a name that is unique across the module,
/// so the loop of the host's entry point after this one's takes another name in the piece's build.
const RAYS: &str = "struct Uniforms { sun: vec2f, strength: f32, tint: vec3f }

fn effect(input: EffectInput) -> vec4f {
    let toward = uniforms.sun - input.uv;
    let step = toward / 28.0;
    var uv = input.uv;
    var lit = 0.0;
    var weight = 1.0;
    for (var i = 0; i < 28; i++) {
        lit += select(0.0, weight, effectDepth(uv) == 0.0);
        weight *= 0.95;
        uv += step;
    }
    let rays = lit / 28.0 * uniforms.strength;
    return vec4f(input.color.rgb + uniforms.tint * rays * input.color.a, input.color.a);
}
";

fn root() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn compile(source: &str) -> EffectOutput {
    compile_with(source, Vec::new())
}

/// Builds an effect that may import `modules` of its project.
fn compile_with(source: &str, modules: Vec<ModuleSource>) -> EffectOutput {
    try_compile_with(source, modules).expect("the WGSL builds")
}

/// Builds an effect that may import `modules` of its project, or gives its problems.
fn try_compile_with(source: &str, modules: Vec<ModuleSource>) -> Result<EffectOutput, BuildError> {
    let inputs = Inputs::read(&root()).expect("the repository's shaders");
    let templates = PostTemplates::load(&inputs).expect("the templates of effects and curves");
    let mut compiler = Compiler::new(&inputs.files).expect("the shader library");
    compiler.compile_effect(
        &templates,
        &EffectSource {
            path: "src/sketch.ts".to_owned(),
            source: source.to_owned(),
            words: None,
            modules,
        },
    )
}

/// The engine's builds of a host shader, by build name, from a build of that shader alone.
fn host(name: &str) -> BTreeMap<String, VariantOutput> {
    let mut output =
        null3d_shaders::build(&repository_subset(&[name])).expect("the host shader builds");
    output.shaders.remove(name).expect("the host's builds")
}

/// The engine's joiner, which joins the pieces into a host's builds at run time.
const JOINER: &str = "../../packages/engine/src/gpu/effect-joiner.ts";

/// Joins pieces into the build `build` of `hosts` with the engine's own joiner, which Bun runs:
/// `effects`, with slots from 0, in place of the host's `effect_chain`, and a curve in place of
/// the final pass's `tone_curve_hook`. Gives the joined WGSL, or the joined GLSL fragment shader.
fn join_pieces(
    hosts: &BTreeMap<String, VariantOutput>,
    build: &str,
    effects: &[&PieceOutput],
    curve: Option<&PieceOutput>,
) -> String {
    let host = &hosts[build];
    let target = if host.wgsl.is_some() { "wgsl" } else { "glsl" };
    let joiner = Path::new(env!("CARGO_MANIFEST_DIR")).join(JOINER);
    let script = format!(
        "import {{ joinShaders }} from {};\n\
         const {{ host, members, curve, target }} = await Bun.stdin.json();\n\
         const joined = joinShaders(host, members, curve ?? undefined, target);\n\
         process.stdout.write(JSON.stringify(joined));\n",
        serde_json::to_string(&joiner).expect("the joiner's path as JSON")
    );
    let members: Vec<serde_json::Value> = effects
        .iter()
        .enumerate()
        .map(|(slot, piece)| {
            serde_json::json!({ "pieces": BTreeMap::from([(build, piece)]), "slot": slot })
        })
        .collect();
    let request = serde_json::json!({
        "host": BTreeMap::from([(build, host)]),
        "members": members,
        "curve": curve.map(|piece| BTreeMap::from([(build, piece)])),
        "target": target,
    });
    let mut child = Command::new("bun")
        .arg("-e")
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("Bun runs the engine's joiner");
    serde_json::to_writer(child.stdin.take().expect("the joiner's input"), &request)
        .expect("the request reaches the joiner");
    let output = child.wait_with_output().expect("the joiner finishes");
    assert!(
        output.status.success(),
        "the engine's joiner failed:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let joined: serde_json::Value =
        serde_json::from_slice(&output.stdout).expect("the joined builds as JSON");
    let source = match target {
        "wgsl" => &joined[build]["wgsl"]["source"],
        _ => &joined[build]["glsl"]["main"]["fragment"]["source"],
    };
    source.as_str().expect("the joined shader").to_owned()
}

/// The name of the function that a line of naga's GLSL starts to define: a line at the first
/// column that opens a body after a parameter list, and not a struct's or a uniform block's.
fn glsl_function(line: &str) -> Option<&str> {
    if line.starts_with(char::is_whitespace)
        || !line.trim_end().ends_with('{')
        || line.starts_with("struct ")
        || line.starts_with("layout(")
    {
        return None;
    }
    let before = line[..line.find('(')?].trim_end();
    let start = before
        .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .map_or(0, |at| at + 1);
    Some(&before[start..])
}

/// The names that `line` calls, with the place of each call's opening parenthesis.
fn glsl_calls(line: &str) -> impl Iterator<Item = (&str, usize)> {
    line.match_indices('(').filter_map(move |(at, _)| {
        let before = &line[..at];
        let start = before
            .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .map_or(0, |at| at + 1);
        (start < at).then(|| (&before[start..], at))
    })
}

/// The number of arguments of the call whose opening parenthesis is at `open`: its top-level
/// commas, one more than those when it holds anything.
fn glsl_arguments(text: &str, open: usize) -> usize {
    let mut depth = 0usize;
    let mut commas = 0usize;
    let mut empty = true;
    for byte in text.as_bytes()[open..].iter() {
        match byte {
            b'(' | b'[' => depth += 1,
            b')' | b']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return if empty { 0 } else { commas + 1 };
                }
            }
            b',' if depth == 1 => commas += 1,
            b' ' | b'\t' | b'\n' | b'\r' => {}
            _ => empty = false,
        }
    }
    panic!("a call is not closed: {text}");
}

/// Checks GLSL as a WebGL2 driver would refuse it where joins can go wrong: a function defined
/// twice, `main` among them, one called before its definition, which GLSL needs first, or a call
/// that does not fit the function it calls, which a driver refuses where the call's arguments do
/// not match its parameters. naga cannot read GLSL ES, so this stands in for a driver.
fn check_glsl(glsl: &str) {
    let clashes = made_names::made_name_clashes(glsl);
    assert!(clashes.is_empty(), "{clashes:#?}\n{glsl}");
    let lines: Vec<&str> = glsl.lines().collect();
    let functions: Vec<&str> = lines
        .iter()
        .filter_map(|line| glsl_function(line))
        .collect();
    // The parameters of each function the shader defines, by name.
    let mut parameters: BTreeMap<&str, usize> = BTreeMap::new();
    for line in &lines {
        if let Some(name) = glsl_function(line) {
            let open = line.find('(').expect("a definition has a parameter list");
            parameters.insert(name, glsl_arguments(line, open));
        }
    }
    let mut defined: Vec<&str> = Vec::new();
    let mut inside: Option<&str> = None;
    for (number, line) in lines.iter().enumerate() {
        if let Some(name) = glsl_function(line) {
            assert!(
                !defined.contains(&name),
                "line {}: `{name}` is defined twice\n{glsl}",
                number + 1
            );
            defined.push(name);
            inside = Some(name);
            continue;
        }
        if line.starts_with('}') {
            inside = None;
        }
        let Some(caller) = inside else { continue };
        for (name, open) in glsl_calls(line) {
            assert!(
                !functions.contains(&name) || (defined.contains(&name) && name != caller),
                "line {}: `{caller}` calls `{name}` before its definition\n{glsl}",
                number + 1
            );
            if let Some(&count) = parameters.get(name) {
                let arguments = glsl_arguments(line, open);
                assert_eq!(
                    arguments,
                    count,
                    "line {}: `{caller}` calls `{name}` with {arguments} arguments, which takes {count}\n{glsl}",
                    number + 1
                );
            }
        }
    }
    assert_eq!(
        defined.iter().filter(|name| **name == "main").count(),
        1,
        "{glsl}"
    );
}

/// A host's GLSL fragment shader of its build `build`.
fn host_glsl(hosts: &BTreeMap<String, VariantOutput>, build: &str) -> String {
    hosts[build].glsl.as_ref().expect("a GLSL build")["main"]
        .fragment
        .source
        .to_string()
}

/// Reads and validates WGSL with naga, as a browser would refuse it.
fn validate(wgsl: &str) {
    let module = naga::front::wgsl::parse_str(wgsl).unwrap_or_else(|e| {
        panic!("{}\n{wgsl}", e.emit_to_string(wgsl));
    });
    naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::MULTISAMPLED_SHADING,
    )
    .validate(&module)
    .unwrap_or_else(|e| panic!("{e:?}\n{wgsl}"));
}

#[test]
fn effects_that_read_only_their_own_pixel_join_and_neighbor_readers_do_not() {
    assert!(compile(GAIN).joins);
    assert!(
        compile(FOG).joins,
        "a depth read joins: the depth is the scene's own"
    );
    assert!(!compile(SPLIT).joins, "effectColor, through a helper");
    assert!(!compile(EDGE).joins, "effectPixel");
    assert!(
        !compile(REINHARD).joins,
        "a tone curve folds, it does not join"
    );
}

#[test]
fn each_effect_has_pieces_for_both_hosts_and_a_curve_for_the_final_pass() {
    let fog = compile(FOG);
    let mut group: Vec<&str> = fog.pieces.group.keys().map(String::as_str).collect();
    group.sort_unstable();
    assert_eq!(group, ["webgl2", "webgpu", "webgpu_depth_multisampled"]);
    assert_eq!(fog.pieces.fold.len(), 3);
    let piece = &fog.pieces.group["webgl2"];
    let glsl = piece.glsl.as_ref().expect("a GLSL piece");
    // The depth texture is the piece's own: the host binds none until a piece reads it.
    assert_eq!(glsl.textures.len(), 1, "{:?}", glsl.textures);
    assert!(glsl.run.ends_with("effect_piece_main"));
    let curve = compile(REINHARD);
    assert!(curve.pieces.group.is_empty());
    let mut fold: Vec<&str> = curve.pieces.fold.keys().map(String::as_str).collect();
    fold.sort_unstable();
    assert_eq!(fold, ["webgl2", "webgpu"]);
    assert!(
        curve.pieces.fold["webgpu"]
            .wgsl
            .as_ref()
            .unwrap()
            .run
            .ends_with("toneCurve")
    );
}

#[test]
fn a_shared_helper_reads_the_same_in_every_piece() {
    // The split and a second effect that reads its neighbors both hold `effectColor`: the joined
    // shader holds it once only if both pieces write it alike.
    let split = compile(SPLIT);
    let blur = compile(
        "fn effect(input: EffectInput) -> vec4f {
    return 0.5 * (effectColor(input.uv) + effectColor(input.uv + vec2f(0.01, 0.0)));
}
",
    );
    for build in ["webgpu", "webgl2"] {
        let find = |output: &EffectOutput| -> String {
            let piece = &output.pieces.group[build];
            let items = match &piece.wgsl {
                Some(wgsl) => wgsl.items.clone(),
                None => piece.glsl.as_ref().unwrap().items.clone(),
            };
            items
                .into_iter()
                .find(|item| item.contains(" effectColor("))
                .expect("the piece holds effectColor")
        };
        assert_eq!(find(&split), find(&blur), "{build}");
    }
}

#[test]
fn joined_effects_make_a_valid_group_shader() {
    let hosts = host("effect_group");
    let split = compile(SPLIT);
    let gain = compile(GAIN);
    let fog = compile(FOG);
    // The neighbor reader first, then two effects that join it, one of them twice.
    let joined = join_pieces(
        &hosts,
        "webgpu",
        &[
            &split.pieces.group["webgpu"],
            &gain.pieces.group["webgpu"],
            &fog.pieces.group["webgpu"],
            &gain.pieces.group["webgpu"],
        ],
        None,
    );
    validate(&joined);
    assert_eq!(joined.matches("fn effectColor(").count(), 1);
    // Each instance of the same effect reads the block at its own slot.
    assert!(joined.contains("(link, 1u)") && joined.contains("(link, 3u)"));
    let multisampled = join_pieces(
        &hosts,
        "webgpu",
        &[
            &gain.pieces.group["webgpu"],
            &fog.pieces.group["webgpu_depth_multisampled"],
        ],
        None,
    );
    validate(&multisampled);
    assert!(multisampled.contains("texture_multisampled_2d"));
    let joined = join_pieces(
        &hosts,
        "webgl2",
        &[
            &split.pieces.group["webgl2"],
            &gain.pieces.group["webgl2"],
            &fog.pieces.group["webgl2"],
            &gain.pieces.group["webgl2"],
        ],
        None,
    );
    check_glsl(&joined);
    assert_eq!(joined.matches(" effectColor(vec2 ").count(), 1);
}

/// Two packages of one app may each build an effect with a module of its own, and both modules may
/// give one name to functions that differ. Effects that share one module share its items.
#[test]
fn effects_join_with_the_items_of_the_modules_that_each_was_built_with() {
    let module = |scale: &str| {
        vec![ModuleSource {
            path: "shaders/site.wgsl".to_owned(),
            source: format!(
                "#define_import_path site::grade\nstruct Grade {{ gain: f32 }}\nfn graded(c: vec4f) -> vec4f {{\n    let g = Grade({scale});\n    return c * g.gain;\n}}\n"
            ),
        }]
    };
    // The name of the effect's own variable is the first part of the module's path.
    let calls = |term: &str| {
        format!(
            "#import site::grade\nconst site: f32 = 0.5;\nfn effect(input: EffectInput) -> vec4f {{\n    return grade::graded(input.color){term};\n}}\n"
        )
    };
    let first = compile_with(&calls(""), module("1.125"));
    let second = compile_with(&calls(""), module("1.375"));
    let third = compile_with(&calls(" * site"), module("1.125"));
    let effects =
        |build: &str| [&first, &second, &third].map(|effect| effect.pieces.group[build].clone());
    let hosts = host("effect_group");
    let pieces = effects("webgpu");
    let joined = join_pieces(&hosts, "webgpu", &pieces.each_ref(), None);
    validate(&joined);
    let pieces = effects("webgl2");
    let joined_glsl = join_pieces(&hosts, "webgl2", &pieces.each_ref(), None);
    check_glsl(&joined_glsl);
    for text in [&joined, &joined_glsl] {
        assert_eq!(text.matches("1.125").count(), 1, "{text}");
        assert_eq!(text.matches("1.375").count(), 1, "{text}");
    }
}

/// An effect's or a curve's piece for the build `build` of the host `name`: the final pass takes
/// fold pieces, the group host group pieces.
fn piece_for<'a>(output: &'a EffectOutput, name: &str, build: &str) -> &'a PieceOutput {
    let pieces = match name {
        "final_effects" => &output.pieces.fold,
        _ => &output.pieces.group,
    };
    &pieces[build]
}

/// Joins the effects' pieces, and a curve's, into the host `name` on both paths, checks each joined
/// shader as a browser would, and gives the WGSL and the GLSL.
fn join(name: &str, effects: &[&EffectOutput], curve: Option<&EffectOutput>) -> [String; 2] {
    let hosts = host(name);
    let pieces = |build: &str| -> Vec<&PieceOutput> {
        effects
            .iter()
            .map(|effect| piece_for(effect, name, build))
            .collect()
    };
    let wgsl = join_pieces(
        &hosts,
        "webgpu",
        &pieces("webgpu"),
        curve.map(|curve| piece_for(curve, name, "webgpu")),
    );
    validate(&wgsl);
    let glsl = join_pieces(
        &hosts,
        "webgl2",
        &pieces("webgl2"),
        curve.map(|curve| piece_for(curve, name, "webgl2")),
    );
    check_glsl(&glsl);
    [wgsl, glsl]
}

/// The composer gives a module the defines of the effect that imports it, so one module's function
/// has a body for each value of a define that it tests. Each body joins under a name of its own.
#[test]
fn effects_that_set_a_define_that_their_module_tests_join_with_both_bodies() {
    let grade = vec![ModuleSource {
        path: "shaders/grade.wgsl".to_owned(),
        source: "#define_import_path site::grade\nfn graded(c: vec4f) -> vec4f {\n#ifdef SOFT\n    return c * 0.375;\n#else\n    return c;\n#endif\n}\n".to_owned(),
    }];
    let calls = |define: &str| {
        format!(
            "{define}#import site::grade\nfn effect(input: EffectInput) -> vec4f {{\n    return grade::graded(input.color);\n}}\n"
        )
    };
    let soft = compile_with(&calls("#define SOFT\n"), grade.clone());
    let plain = compile_with(&calls(""), grade.clone());
    let again = compile_with(&calls("\n#define SOFT\n"), grade);
    for text in join("effect_group", &[&soft, &plain, &again], None) {
        assert_eq!(text.matches("0.375").count(), 1, "{text}");
    }
}

/// A module's function calls an engine function whose name another engine module also declares.
/// The call reads the same whether or not the effect also uses the other one.
#[test]
fn a_modules_call_of_an_engine_function_reads_the_same_beside_its_namesake() {
    let grade = vec![ModuleSource {
        path: "shaders/grade.wgsl".to_owned(),
        source: "#define_import_path site::grade\n#import null3d::atmosphere::{rayleigh_phase}\nfn graded(c: vec4f) -> vec4f {\n    return c * rayleigh_phase(c.a);\n}\n".to_owned(),
    }];
    let alone = compile_with(
        "#import site::grade\nfn effect(input: EffectInput) -> vec4f {\n    return grade::graded(input.color);\n}\n",
        grade.clone(),
    );
    let beside = compile_with(
        "#import site::grade\n#import null3d::sky_scattering\nfn effect(input: EffectInput) -> vec4f {\n    return grade::graded(input.color * sky_scattering::rayleigh_phase(input.color.a));\n}\n",
        grade,
    );
    join("effect_group", &[&alone, &beside], None);
}

/// Two engine modules declare functions of one name with different bodies. Effects that each call
/// one of them join and fold, each with its own copy, and a piece that folds into the final pass
/// shares the host's own copy of a function.
#[test]
fn engine_functions_of_one_name_join_and_fold_without_a_second_copy() {
    let calls = |module: &str| {
        format!(
            "#import null3d::color\n#import null3d::{module}\nfn effect(input: EffectInput) -> vec4f {{\n    let c = color::linear_to_srgb(input.color.rgb);\n    return vec4f(c * {module}::rayleigh_phase(input.color.a), 1.0);\n}}\n"
        )
    };
    let air = compile(&calls("atmosphere"));
    let sky = compile(&calls("sky_scattering"));
    join("effect_group", &[&air, &sky], None);
    let fold = host("final_effects");
    let host_wgsl = &fold["webgpu"].wgsl.as_ref().unwrap().source;
    assert!(host_wgsl.contains("fn linear_to_srgb("), "{host_wgsl}");
    let pieces = [&air.pieces.fold["webgpu"], &sky.pieces.fold["webgpu"]];
    let joined = join_pieces(&fold, "webgpu", &pieces, None);
    validate(&joined);
    for (name, count) in [
        ("linear_to_srgb", 1),
        ("linear_to_srgb_null3d_color", 0),
        ("rayleigh_phase_null3d_atmosphere", 1),
        ("rayleigh_phase_null3d_sky_scattering", 1),
    ] {
        let head = format!("fn {name}(");
        let defined = joined.lines().filter(|line| line.starts_with(&head));
        assert_eq!(defined.count(), count, "{name}: {joined}");
    }
    check_glsl(&join_pieces(
        &fold,
        "webgl2",
        &[&air.pieces.fold["webgl2"], &sky.pieces.fold["webgl2"]],
        None,
    ));
}

/// An effect's define reaches the engine's modules too: here it selects the 8-bit path's body of a
/// function of the output transform. That body joins beside the host's own one under another name.
#[test]
fn an_effect_that_sets_a_define_of_an_engine_module_joins_beside_one_that_does_not() {
    let calls = |define: &str| {
        format!(
            "{define}#import null3d::tonemap::{{Output, scene_color_write}}\nfn effect(input: EffectInput) -> vec4f {{\n    var output: Output;\n    return vec4f(scene_color_write(input.color.rgb, input.pixel, output), 1.0);\n}}\n"
        )
    };
    let mapped = compile(&calls("#define TONE_MAP\n"));
    let plain = compile(&calls(""));
    let [wgsl, _] = join("effect_group", &[&mapped, &plain], None);
    let defined = wgsl
        .lines()
        .filter(|line| line.starts_with("fn ") && line.contains("scene_color_write("));
    assert_eq!(defined.count(), 2, "{wgsl}");
}

/// The definitions of functions whose names end with `_{name}` in joined WGSL and GLSL.
fn definitions(wgsl: &str, glsl: &str, name: &str) -> [usize; 2] {
    let tail = format!("_{name}");
    let wgsl = wgsl.lines().filter(|line| {
        line.strip_prefix("fn ")
            .and_then(|rest| rest.split('(').next())
            .is_some_and(|function| function.ends_with(&tail))
    });
    let glsl = glsl
        .lines()
        .filter(|line| glsl_function(line).is_some_and(|function| function.ends_with(&tail)));
    [wgsl.count(), glsl.count()]
}

/// Two modules whose functions take, return and hold a struct, and loop. The WebGL2 build splits
/// each struct value into parameters and locals that have no names (`flatten.rs`). naga's GLSL
/// writer names those, the flag of each loop with a continuing block, and the flag of a `continue`
/// inside a switch, with numbers that count across the whole shader. A function's text in an
/// effect that calls the other module's function first must still read as in an effect that does
/// not, or the join defines the function twice.
#[test]
fn module_functions_with_struct_values_and_loops_join_beside_others_of_their_kind() {
    let modules = vec![
        ModuleSource {
            path: "shaders/shade.wgsl".to_owned(),
            source: "#define_import_path site::shade
struct Grade { gain: f32, bias: f32 }
fn grade_of(gain: f32) -> Grade {
    return Grade(gain, 0.125);
}
fn graded(g: Grade, c: vec4f) -> vec4f {
    var held = g;
    var total = vec4f(0.0);
    for (var i = 0u; i < 3u; i++) {
        switch i {
            default: {
                if i == 1u {
                    continue;
                }
            }
        }
        total += c * held.gain + vec4f(held.bias);
        held.gain *= 0.5;
    }
    return total;
}
"
            .to_owned(),
        },
        ModuleSource {
            path: "shaders/other.wgsl".to_owned(),
            source: "#define_import_path site::other
struct Tint { r: f32, g: f32 }
fn tinted(t: Tint, c: vec4f) -> vec4f {
    var result = c;
    for (var j = 0u; j < 2u; j++) {
        result = vec4f(result.r * t.r, result.g * t.g, result.b, result.a);
    }
    return result;
}
"
            .to_owned(),
        },
    ];
    let first = compile_with(
        "#import site::other
#import site::shade
fn effect(input: EffectInput) -> vec4f {
    let t = other::tinted(other::Tint(0.5, 0.25), input.color);
    return shade::graded(shade::grade_of(2.0), t);
}
",
        modules.clone(),
    );
    let alone = compile_with(
        "#import site::shade
fn effect(input: EffectInput) -> vec4f {
    return shade::graded(shade::grade_of(2.0), input.color);
}
",
        modules,
    );
    // The WebGL2 piece holds each kind of name that the writer makes, so the join meets them all.
    let items = first.pieces.group["webgl2"]
        .glsl
        .as_ref()
        .unwrap()
        .items
        .join("\n");
    for made in ["param", "local", "loop_init", "should_continue"] {
        assert!(
            holds_numbered(&items, made),
            "the piece names no `{made}`:\n{items}"
        );
    }
    let [wgsl, glsl] = join("effect_group", &[&first, &alone], None);
    for name in ["graded", "grade_of", "tinted"] {
        assert_eq!(definitions(&wgsl, &glsl, name), [1, 1], "{name}\n{glsl}");
    }
    // The effects fold into the final pass the same way.
    join("final_effects", &[&first, &alone], None);
}

/// True when `text` holds `name`, or `name`, `_` and a number, as a whole word.
fn holds_numbered(text: &str, name: &str) -> bool {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .any(|word| {
            word.strip_prefix(name).is_some_and(|rest| {
                rest.is_empty()
                    || rest
                        .strip_prefix('_')
                        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            })
        })
}

/// The engine's `fbm2` loops over its octaves, and `worley2` loops too. An effect that calls
/// `worley2` before `fbm2` holds the same `fbm2` as an effect that calls `fbm2` alone, so the join
/// defines it once on both paths.
#[test]
fn an_engine_function_with_a_loop_joins_once_after_another_loop() {
    let calls = |body: &str| {
        format!("#import null3d::noise\nfn effect(input: EffectInput) -> vec4f {{\n{body}\n}}\n")
    };
    let first = compile(&calls(
        "    let w = noise::worley2(input.uv * 8.0);\n    return input.color * (w + noise::fbm2(input.uv * 4.0, 4u));",
    ));
    let alone = compile(&calls(
        "    return input.color * noise::fbm2(input.uv * 4.0, 4u);",
    ));
    let [wgsl, glsl] = join("effect_group", &[&first, &alone], None);
    assert_eq!(defined(&wgsl, &glsl, "fbm2_"), [1, 1], "{glsl}");
}

/// A variable's name in a joined build is its own name and letters that its function's name sets,
/// so it meets no other name of its module. Before, it started with its function's name, and
/// three pairs met: `blur`'s `h_size` and `blur_h`'s `size`; `f`'s `x` and the function `f_x`;
/// and `g`'s `x` and the constant `g_x`. naga renamed the second of a pair in a build that held
/// both, so a function that both effects call read two ways, and the join defined it twice.
#[test]
fn a_variables_name_meets_no_other_name_of_its_module() {
    let module = |name: &str, body: &str| ModuleSource {
        path: format!("shaders/{name}.wgsl"),
        source: format!("#define_import_path site::{name}\n{body}"),
    };
    let modules = vec![
        module(
            "blur",
            "fn blur(c: vec4f) -> vec4f {\n    var h_size = c * 0.5;\n    h_size = h_size + vec4f(0.125);\n    return h_size;\n}\nfn blur_h(c: vec4f) -> vec4f {\n    var size = c * 0.25;\n    size = size + vec4f(0.25);\n    return size;\n}\n",
        ),
        module(
            "step",
            "fn f(x: vec4f) -> vec4f {\n    return x * 0.5;\n}\nfn f_x(c: vec4f) -> vec4f {\n    return c + vec4f(0.375);\n}\nfn stepped(c: vec4f) -> vec4f {\n    return f_x(c) * 0.75;\n}\n",
        ),
        module(
            "scale",
            "const g_x: f32 = 0.625;\nfn g(x: vec4f) -> vec4f {\n    return x * 1.5;\n}\nfn scaled(c: vec4f) -> vec4f {\n    return c * g_x;\n}\n",
        ),
    ];
    let effect = |sum: &str| {
        compile_with(
            &format!(
                "#import site::blur\n#import site::step\n#import site::scale\nfn effect(input: EffectInput) -> vec4f {{\n    let c = input.color;\n    return {sum};\n}}\n"
            ),
            modules.clone(),
        )
    };
    let alone = effect("blur::blur_h(c) + step::stepped(c) + scale::scaled(c)");
    let beside = effect(
        "blur::blur(c) + blur::blur_h(c) + step::f(c) + step::stepped(c) + scale::g(c) + scale::scaled(c)",
    );
    for host in ["effect_group", "final_effects"] {
        let [wgsl, glsl] = join(host, &[&alone, &beside], None);
        for name in ["blur_h", "stepped", "scaled"] {
            assert_eq!(
                definitions(&wgsl, &glsl, name),
                [1, 1],
                "{host} {name}\n{glsl}"
            );
        }
    }
}

/// The definitions of the function `name` in WGSL and in GLSL.
fn defined(wgsl: &str, glsl: &str, name: &str) -> [usize; 2] {
    let head = format!("fn {name}(");
    [
        wgsl.lines().filter(|line| line.starts_with(&head)).count(),
        glsl.lines()
            .filter(|line| glsl_function(line) == Some(name))
            .count(),
    ]
}

/// The final pass defines its chain before its curve's hook, so an item that a tone curve shares
/// with the effects before it stays in the chain's place, where the curve's own items can call it.
/// An effect and a curve that call one function of a module fold with one copy of it.
#[test]
fn an_effect_and_a_curve_that_share_a_module_function_fold_with_one_copy() {
    let bump = vec![ModuleSource {
        path: "shaders/bump.wgsl".to_owned(),
        source: "#define_import_path site::bump\nfn lifted(c: vec3f) -> vec3f {\n    return c * 0.875 + vec3f(0.0625);\n}\n".to_owned(),
    }];
    let effect = compile_with(
        "#import site::bump::{lifted}\nfn effect(input: EffectInput) -> vec4f {\n    return vec4f(lifted(input.color.rgb), input.color.a);\n}\n",
        bump.clone(),
    );
    let curve = compile_with(
        "#import site::bump::{lifted}\nfn toneCurve(color: vec3f) -> vec3f {\n    return lifted(color) / (vec3f(1.0) + color);\n}\n",
        bump,
    );
    let [wgsl, glsl] = join("final_effects", &[&effect], Some(&curve));
    assert_eq!(definitions(&wgsl, &glsl, "lifted"), [1, 1], "{glsl}");
    assert!(wgsl.contains("toneCurve(color))") && glsl.contains("toneCurve(color)"));
}

/// An effect and a tone curve that call an engine function that the final pass does not hold fold
/// with one copy of it, and of the functions that it calls.
#[test]
fn an_effect_and_a_curve_that_share_an_engine_function_fold_with_one_copy() {
    let effect = compile(
        "#import null3d::noise\nfn effect(input: EffectInput) -> vec4f {\n    return input.color * noise::fbm2(input.uv * 4.0, 4u);\n}\n",
    );
    let curve = compile(
        "#import null3d::noise\nfn toneCurve(color: vec3f) -> vec3f {\n    let grain = 0.875 + 0.125 * noise::fbm2(color.rg * 4.0, 4u);\n    return color * grain / (vec3f(1.0) + color);\n}\n",
    );
    // Each piece holds its own copy, as no function of the final pass takes its place.
    for output in [&effect, &curve] {
        let [wgsl, glsl] = ["webgpu", "webgl2"].map(|build| {
            let piece = &output.pieces.fold[build];
            match (&piece.wgsl, &piece.glsl) {
                (Some(wgsl), _) => wgsl.items.join("\n"),
                (_, Some(glsl)) => glsl.items.join("\n"),
                _ => panic!("{build}: a piece without a build"),
            }
        });
        assert_eq!(defined(&wgsl, &glsl, "fbm2_"), [1, 1], "{glsl}");
    }
    let [wgsl, glsl] = join("final_effects", &[&effect], Some(&curve));
    assert_eq!(defined(&wgsl, &glsl, "fbm2_"), [1, 1], "{glsl}");
    assert!(wgsl.contains("toneCurve(color))") && glsl.contains("toneCurve(color)"));
}

/// An effect that keeps private variables, with and without first values, one of them a helper's
/// and one that a define selects. Each call changes them, so a copy that started from the values
/// that the copy before it left would draw another picture than in a pass of its own. The
/// preprocessor reads no line inside a comment, so the `#ifdef` lines in comments select nothing.
const COUNTER: &str = "#define GRAIN
/* A block that no define opens:
/* a nested comment */
#ifdef NEVER_SET
*/
// #ifdef NEVER_SET
var<private> calls: f32;
var<private> tint = vec3f(0.5, 0.25, 1.0);
var<private> weights: array<f32, 2> = array<f32, 2>(0.75, 0.25);
#ifdef GRAIN
var<private> grain = 0.125;
#else
var<private> smooth_grain = 0.0625;
#endif

fn counted() -> f32 {
    calls += 1.0;
    return calls;
}

fn effect(input: EffectInput) -> vec4f {
    tint *= 0.5;
    weights[0] = weights[1];
    grain += 0.25;
    return vec4f(input.color.rgb * tint * counted() * weights[0] * grain, input.color.a);
}
";

/// The private variables of a piece's items in joined WGSL or GLSL, without the effect's uniforms,
/// each with the value that it starts from: its name and the text of its first value.
fn private_variables(text: &str, prefix: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|line| {
            let declared = match line.strip_prefix("var<private> ") {
                Some(rest) => rest,
                // naga's GLSL writes a private variable as a global with its type first.
                None if !line.starts_with(char::is_whitespace) && !line.starts_with("const ") => {
                    line.split_once(' ')?.1
                }
                None => return None,
            };
            let declared = declared.strip_suffix(';')?;
            let (head, value) = match declared.split_once(" = ") {
                Some((head, value)) => (head, value.to_owned()),
                // A WGSL variable without a first value starts from its type's zero value.
                None => {
                    let (_, ty) = declared.split_once(": ")?;
                    (declared, format!("{ty}()"))
                }
            };
            // GLSL may write a precision before the type, so the name is the last word.
            let head = head.split([':', '[']).next().unwrap_or(head).trim();
            let name = head.rsplit(' ').next().unwrap_or(head).to_owned();
            // The WebGL2 build splits the uniforms' struct into a variable for each member.
            let own = name.strip_prefix(prefix)?;
            let uniforms = own == "uniforms"
                || own
                    .strip_prefix("uniforms_")
                    .and_then(|member| member.strip_suffix('_'))
                    .is_some_and(|n| n.bytes().all(|b| b.is_ascii_digit()));
            (!uniforms).then_some((name, value))
        })
        .collect()
}

/// The constants of joined WGSL or GLSL, each with the text of its value.
fn constants(text: &str) -> HashMap<&str, &str> {
    text.lines()
        .filter_map(|line| {
            let declared = line.strip_prefix("const ")?.strip_suffix(';')?;
            let (head, value) = declared.split_once(" = ")?;
            // WGSL names the constant before its type, and GLSL after it.
            let name = match head.split_once(':') {
                Some((name, _)) => name,
                None => head.rsplit(' ').next()?,
            };
            Some((name.trim(), value))
        })
        .collect()
}

/// The lines of the function that a joined WGSL or GLSL shader defines under a name that ends with
/// `tail`, from its head to its closing brace.
fn function_lines<'a>(text: &'a str, tail: &str) -> Vec<&'a str> {
    let mut lines = text.lines().skip_while(|line| {
        let name = line
            .strip_prefix("fn ")
            .and_then(|rest| rest.split('(').next())
            .or_else(|| glsl_function(line));
        !name.is_some_and(|name| name.ends_with(tail))
    });
    let mut body: Vec<&str> = Vec::new();
    for line in lines.by_ref() {
        body.push(line);
        if line.starts_with('}') {
            break;
        }
    }
    body
}

/// The private variable of `names` that the variable `name` of joined WGSL or GLSL stands for. The
/// WebGL2 build gives a private variable of a struct one variable for each member, named after the
/// variable and the member's place (`flatten.rs`), and naga adds `_` to a name that ends with a
/// digit.
fn struct_owner<'a>(name: &'a str, names: &[&str]) -> &'a str {
    let member = name
        .strip_suffix('_')
        .and_then(|name| name.rsplit_once('_'))
        .filter(|(owner, place)| {
            names.contains(owner) && !place.is_empty() && place.bytes().all(|b| b.is_ascii_digit())
        });
    match member {
        Some((owner, _)) if !names.contains(&name) => owner,
        _ => name,
    }
}

/// Joins two copies of `effect` into both hosts on both paths. Checks that the joined shader holds
/// `names`, the effect's private variables, once each, and that the copies call one run function.
/// Each copy's run sets each variable to its first value before it calls the effect, itself or in
/// a function of the piece that it calls without arguments, so each copy starts where a pass of its
/// own starts.
fn assert_copies_start_from_first_values(effect: &EffectOutput, names: &[&str]) {
    assert!(effect.joins, "the effect reads only its own pixel");
    let run = &effect.pieces.group["webgpu"].wgsl.as_ref().unwrap().run;
    let prefix = run.trim_end_matches("effect_piece_main");
    let effect_call = format!("{prefix}effect(");
    for host in ["effect_group", "final_effects"] {
        for text in join(host, &[effect, effect], None) {
            let variables = private_variables(&text, prefix);
            let mut found: Vec<&str> = variables
                .iter()
                .map(|(name, _)| struct_owner(name.strip_prefix(prefix).unwrap(), names))
                .collect();
            found.sort_unstable();
            assert_eq!(
                found, names,
                "{host}: each private variable once, one that a define leaves out not at all\n{text}"
            );
            let body = function_lines(&text, "effect_piece_main");
            let calls = body
                .iter()
                .position(|line| line.contains(&effect_call))
                .unwrap_or_else(|| panic!("{host}: the run calls the effect\n{text}"));
            let mut before: Vec<&str> = body[..calls].to_vec();
            let called: Vec<&str> = body[..calls]
                .iter()
                .filter_map(|line| line.trim().strip_suffix("();"))
                .filter(|name| name.starts_with(prefix))
                .collect();
            for name in called {
                before.extend(function_lines(&text, name));
            }
            // The WebGL2 build fills an array's value one element at a time in a temporary array
            // first (`glsl.rs`), so there the run sets the array to that temporary.
            let glsl = !text.contains("var<private> ");
            let constants = constants(&text);
            for (name, value) in &variables {
                let head = format!("    {name} = ");
                // naga writes a variable's first value with each constant's value in its place.
                let sets = |line: &&str| {
                    line.strip_prefix(&head)
                        .and_then(|set| set.strip_suffix(';'))
                        .is_some_and(|set| {
                            (glsl && value.contains("](") && set.starts_with("_n3d_array"))
                                || set == value
                                || constants.get(set) == Some(&value.as_str())
                        })
                };
                let set_lines: Vec<&&str> = before
                    .iter()
                    .filter(|line| line.starts_with(&head))
                    .collect();
                assert!(
                    set_lines.len() == 1 && sets(set_lines[0]),
                    "{host}: the run sets `{name}` once, to {value}, before it calls the effect\n{}",
                    before.join("\n")
                );
            }
            assert_eq!(
                text.matches(&format!("{run}(")).count(),
                3,
                "{host}: one run, which both copies call\n{text}"
            );
        }
    }
}

#[test]
fn each_copy_of_an_effect_starts_from_the_first_values_of_its_private_variables() {
    assert_copies_start_from_first_values(
        &compile(COUNTER),
        &["calls", "grain", "tint", "weights"],
    );
}

/// The preprocessor skips all Unicode white space before a line's `#`. Text copied from a web page
/// can start a line with a no-break space, and a vertical tab is white space too. A define selects
/// the first of two first values in a block whose lines start with such white space.
#[test]
fn a_preprocessor_line_after_white_space_selects_the_first_value_in_each_copy() {
    for lead in ['\u{a0}', '\u{b}', '\u{3000}'] {
        let source = format!(
            "#define SOFT
{lead}#ifdef SOFT
var<private> n: f32 = 1.0;
{lead}#else
var<private> n: f32 = 3.0;
{lead}#endif

fn effect(input: EffectInput) -> vec4f {{
    n += 1.0;
    return input.color * n;
}}
"
        );
        assert_copies_start_from_first_values(&compile(&source), &["n"]);
    }
}

/// The run function of an effect's piece takes the input and the slot as `input` and `slot`. An
/// effect may give those names to its own constants and private variables: a private variable that
/// starts from a constant `slot`, one named `input`, and one named `slot` beside the uniforms,
/// which the run loads from its slot. Each keeps its meaning in each copy. One variable sits in a
/// block that the preprocessor opens with a space after `#`, and a `#define` after the block
/// selects it, as the preprocessor reads defines from the whole file.
const NAMED_LIKE_THE_RUN: [&str; 2] = [
    "const slot: u32 = 3u;
var<private> idx: u32 = slot;
var<private> input: f32 = 0.5;
# ifdef SPACED
var<private> spaced = 0.25;
# else
var<private> unspaced = 0.75;
# endif
#define SPACED

fn effect(pixel: EffectInput) -> vec4f {
    idx += 1u;
    input += 0.25;
    spaced += 0.125;
    return pixel.color * f32(idx) * input * spaced;
}
",
    "struct Uniforms { gain: f32 }
const input: f32 = 0.75;
var<private> slot: f32 = input;

fn effect(pixel: EffectInput) -> vec4f {
    slot += uniforms.gain;
    return pixel.color * slot;
}
",
];

#[test]
fn an_effects_names_keep_their_meaning_beside_the_runs_parameters() {
    for (source, names) in NAMED_LIKE_THE_RUN
        .into_iter()
        .zip([&["idx", "input", "spaced"][..], &["slot"]])
    {
        assert_copies_start_from_first_values(&compile(source), names);
    }
}

/// A module of the project that shares a constant, a struct, and a function that takes a private
/// variable of that struct by pointer. A module declares no private variables, so an effect that
/// keeps the state declares the variable and passes a pointer to it.
const SHARED: &str = "#define_import_path site::shared
const START_GAIN: f32 = 0.5;
struct Rng { state: u32 }
fn next(rng: ptr<private, Rng>) -> f32 {
    (*rng).state = (*rng).state * 747796405u + 2891336453u;
    return f32((*rng).state >> 8u) / 16777216.0;
}
";

/// A private variable may start from an imported constant, or have an imported struct as its
/// type, in each form of import. The run's copy of its start value reads the same items as the
/// effect's own line, so each effect builds, and each copy in a join starts where a pass of its
/// own starts.
#[test]
fn private_variables_that_start_from_imported_items_join_and_each_copy_starts_from_them() {
    let shared = vec![ModuleSource {
        path: "shaders/shared.wgsl".to_owned(),
        source: SHARED.to_owned(),
    }];
    let cases: [(&str, &[&str]); 4] = [
        (
            "#import null3d::math::{PI}
var<private> angle: f32 = PI;
fn effect(input: EffectInput) -> vec4f {
    angle += 0.25;
    return input.color * sin(angle);
}
",
            &["angle"],
        ),
        (
            "#import site::shared::{START_GAIN, Rng, next}
var<private> gain: f32 = START_GAIN;
var<private> rng: Rng;
fn effect(input: EffectInput) -> vec4f {
    gain += next(&rng);
    return input.color * gain;
}
",
            &["gain", "rng"],
        ),
        (
            "#import site::shared::{START_GAIN as SG}
var<private> gain: f32 = SG;
fn effect(input: EffectInput) -> vec4f {
    gain += 0.25;
    return input.color * gain;
}
",
            &["gain"],
        ),
        (
            "#import site::shared
var<private> gain: f32 = shared::START_GAIN;
var<private> rng: shared::Rng;
fn effect(input: EffectInput) -> vec4f {
    gain += shared::next(&rng);
    return input.color * gain;
}
",
            &["gain", "rng"],
        ),
    ];
    let built: Vec<Result<EffectOutput, BuildError>> = cases
        .iter()
        .map(|(source, _)| try_compile_with(source, shared.clone()))
        .collect();
    let refused: Vec<String> = cases
        .iter()
        .zip(&built)
        .filter_map(|((source, _), result)| {
            result
                .as_ref()
                .err()
                .map(|error| format!("{source}{error}"))
        })
        .collect();
    assert!(refused.is_empty(), "{}", refused.join("\n\n"));
    for ((_, names), effect) in cases.iter().zip(built) {
        assert_copies_start_from_first_values(&effect.expect("the WGSL builds"), names);
    }
}

/// The WGSL that a piece's build adds names parameters `slot` and `color`. An import of an item
/// under such a name reaches none of the added WGSL's own names: the preprocessor gives a parameter
/// the item's name together with each of its uses. So the effect and the curve build, their pieces
/// join, and the joined shader calls the module's functions.
#[test]
fn an_import_named_like_a_parameter_of_the_added_wgsl_joins() {
    let locals = vec![ModuleSource {
        path: "shaders/locals.wgsl".to_owned(),
        source: "#define_import_path site::locals
fn slot(x: f32) -> f32 {
    return x * 0.59375;
}
fn color(c: vec3f) -> vec3f {
    return c * 0.71875;
}
"
        .to_owned(),
    }];
    let effect = compile_with(
        "#import site::locals::{slot}
struct Uniforms { gain: f32 }
fn effect(input: EffectInput) -> vec4f {
    return input.color * slot(uniforms.gain);
}
",
        locals.clone(),
    );
    let curve = compile_with(
        "#import site::locals::{color}
fn toneCurve(c: vec3f) -> vec3f {
    return color(c);
}
",
        locals,
    );
    assert!(effect.joins, "the effect reads only its own pixel");
    for (joined, marks) in [
        (
            join("effect_group", &[&effect, &effect], None),
            &["0.59375"][..],
        ),
        (
            join("final_effects", &[&effect], Some(&curve)),
            &["0.59375", "0.71875"],
        ),
    ] {
        for (text, mark) in joined
            .iter()
            .flat_map(|text| marks.iter().map(move |m| (text, m)))
        {
            assert!(
                text.contains(mark),
                "the joined shader lacks {mark}\n{text}"
            );
        }
    }
}

/// A module's functions each build an array from values that are not constants. The WebGL2 build
/// moves each such array into a helper array of its own name (`glsl.rs`). Effects that call
/// different sets of the functions, and an effect and a curve, hold one text of each shared
/// function, so each join defines it once.
#[test]
fn a_module_function_that_builds_an_array_reads_the_same_in_every_piece() {
    let pick = vec![ModuleSource {
        path: "shaders/pick.wgsl".to_owned(),
        source: "#define_import_path site::pick
fn first(c: vec4f, i: u32) -> vec4f {
    let x = array<vec4f, 2>(c, c * 0.5)[i];
    return x;
}
fn second(c: vec4f, i: u32) -> vec4f {
    let y = array<vec4f, 2>(c * 0.25, c)[i];
    return y;
}
"
        .to_owned(),
    }];
    let effect = |body: &str| {
        compile_with(
            &format!(
                "#import site::pick\nfn effect(input: EffectInput) -> vec4f {{\n    return {body};\n}}\n"
            ),
            pick.clone(),
        )
    };
    let second = effect("pick::second(input.color, 1u)");
    let both = effect("pick::first(input.color, 0u) + pick::second(input.color, 1u)");
    let curve = compile_with(
        "#import site::pick\nfn toneCurve(color: vec3f) -> vec3f {\n    let c = vec4f(color, 1.0);\n    return pick::first(c, 1u).rgb + pick::second(c, 0u).rgb;\n}\n",
        pick.clone(),
    );
    for [wgsl, glsl] in [
        join("effect_group", &[&second, &both], None),
        join("final_effects", &[&second], Some(&curve)),
    ] {
        assert!(glsl.contains("_n3d_array1["), "the helper arrays\n{glsl}");
        for name in ["first", "second"] {
            assert_eq!(definitions(&wgsl, &glsl, name), [1, 1], "{name}\n{glsl}");
        }
    }
}

/// The hosts' chains take the input's members, in the order the structure declares them, because
/// the WebGL2 build flattens the structure away (`flatten.rs`). The engine's joiner writes the
/// same members in the same order (`GLSL_INPUT` in `packages/engine/src/gpu/effect-joiner.ts`),
/// and a chain that takes other members, or takes them in another order, leaves the calls it
/// writes for the pieces fitting no function at all: a driver refuses the whole shader then, and
/// the engine draws the joined effects in a pass each instead.
#[test]
fn the_host_chains_take_the_input_members_in_the_structure_order() {
    // The qualifiers that may stand before a parameter's type, which is the last word after them.
    const QUALIFIERS: [&str; 9] = [
        "const", "in", "out", "inout", "lowp", "mediump", "highp", "flat", "smooth",
    ];
    for name in ["effect_group", "final_effects"] {
        let hosts = host(name);
        let glsl = host_glsl(&hosts, "webgl2");
        let line = glsl
            .lines()
            .find(|line| glsl_function(line) == Some("effect_chain"))
            .unwrap_or_else(|| panic!("{name} defines effect_chain in its WebGL2 build:\n{glsl}"));
        let list = &line[line.find('(').unwrap() + 1..line.rfind(')').unwrap()];
        let types: Vec<&str> = list
            .split(',')
            .map(|parameter| {
                // GLSL writes a parameter's qualifiers, then its type, then its name, which naga
                // leaves out where a parameter is unused.
                parameter
                    .split_whitespace()
                    .find(|word| !QUALIFIERS.contains(word))
                    .unwrap_or_else(|| panic!("a parameter of {name}'s chain has a type: {line}"))
            })
            .collect();
        assert_eq!(
            types,
            ["vec4", "vec2", "vec2", "vec2", "float", "uint"],
            "{name}'s chain: {line}"
        );
    }
}

#[test]
fn effects_and_a_curve_fold_into_a_valid_final_pass() {
    let hosts = host("final_effects");
    let gain = compile(GAIN);
    let edge = compile(EDGE);
    let curve = compile(REINHARD);
    let joined = join_pieces(
        &hosts,
        "webgpu",
        &[&edge.pieces.fold["webgpu"], &gain.pieces.fold["webgpu"]],
        Some(&curve.pieces.fold["webgpu"]),
    );
    validate(&joined);
    assert!(joined.contains("toneCurve(color)"));
    // Without a curve the hook keeps the built-in curves.
    validate(&join_pieces(
        &hosts,
        "webgpu",
        &[&gain.pieces.fold["webgpu"]],
        None,
    ));
    check_glsl(&join_pieces(
        &hosts,
        "webgl2",
        &[&edge.pieces.fold["webgl2"], &gain.pieces.fold["webgl2"]],
        Some(&curve.pieces.fold["webgl2"]),
    ));
    check_glsl(&join_pieces(
        &hosts,
        "webgl2",
        &[&gain.pieces.fold["webgl2"]],
        None,
    ));
}

#[test]
fn an_effect_with_a_loop_joins_and_folds_without_the_hosts_functions() {
    let rays = compile(RAYS);
    let gain = compile(GAIN);
    let curve = compile(REINHARD);
    assert!(
        rays.joins,
        "the rays read only their own pixel and the depth"
    );
    for (name, pieces) in [
        ("effect_group", &rays.pieces.group),
        ("final_effects", &rays.pieces.fold),
    ] {
        let hosts = host(name);
        for (build, piece) in pieces {
            let own = &hosts[build.trim_end_matches("_depth_multisampled")];
            // No item of the piece defines a function that the host's build defines already: a
            // function whose names naga changed in the piece's build stays the host's.
            let (items, source) = match (&piece.wgsl, &piece.glsl) {
                (Some(wgsl), _) => (&wgsl.items, own.wgsl.as_ref().unwrap().source.to_string()),
                (_, Some(glsl)) => (&glsl.items, host_glsl(&hosts, build)),
                _ => panic!("{name} {build}: a piece without a build"),
            };
            for item in items {
                let head = item.lines().find(|l| !l.starts_with('@')).unwrap_or("");
                assert!(
                    !source
                        .lines()
                        .any(|line| line == head && line.contains('(') && line.ends_with('{')),
                    "{name} {build}: the piece holds the host's {head}"
                );
            }
        }
    }
    let group = host("effect_group");
    validate(&join_pieces(
        &group,
        "webgpu",
        &[&rays.pieces.group["webgpu"], &gain.pieces.group["webgpu"]],
        None,
    ));
    check_glsl(&join_pieces(
        &group,
        "webgl2",
        &[&rays.pieces.group["webgl2"], &gain.pieces.group["webgl2"]],
        None,
    ));
    let fold = host("final_effects");
    for effects in [
        vec![&rays.pieces.fold["webgpu"]],
        vec![&gain.pieces.fold["webgpu"], &rays.pieces.fold["webgpu"]],
    ] {
        validate(&join_pieces(
            &fold,
            "webgpu",
            &effects,
            Some(&curve.pieces.fold["webgpu"]),
        ));
    }
    check_glsl(&host_glsl(&fold, "webgl2"));
    check_glsl(&join_pieces(
        &fold,
        "webgl2",
        &[&rays.pieces.fold["webgl2"]],
        None,
    ));
    check_glsl(&join_pieces(
        &fold,
        "webgl2",
        &[&gain.pieces.fold["webgl2"], &rays.pieces.fold["webgl2"]],
        Some(&curve.pieces.fold["webgl2"]),
    ));
}

#[test]
fn the_hosts_build_for_both_paths_without_pieces() {
    for name in ["effect_group", "final_effects"] {
        let builds = host(name);
        let mut names: Vec<&str> = builds.keys().map(String::as_str).collect();
        names.sort_unstable();
        assert_eq!(names, ["webgl2", "webgpu"], "{name}");
        let wgsl = &builds["webgpu"].wgsl.as_ref().unwrap().source;
        // Each host has the chain the engine replaces; the final pass also has the curve's hook.
        assert!(wgsl.contains("fn effect_chain("), "{name}");
        let glsl = &builds["webgl2"].glsl.as_ref().unwrap()["main"]
            .fragment
            .source;
        assert!(glsl.contains(" effect_chain("), "{name}");
        if name == "final_effects" {
            assert!(wgsl.contains("fn tone_curve_hook("));
            assert!(glsl.contains(" tone_curve_hook("));
        }
    }
}
