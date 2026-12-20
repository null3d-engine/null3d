//! Arrays of floats in written WGSL that Arm's Mali drivers compile.
//!
//! WebGPU's compatibility mode hands a shader to the phone's OpenGL ES driver as GLSL. Chrome then
//! turns `array<vec3f, 9>(a, b, ...)` into `vec3[9](a, b, ...)`. Mali's compiler refuses such a
//! constructor of floats whose values are not constants: it finds no default precision for the
//! array type, although the shader declares one for `float`. It takes an array that its values
//! fill one element at a time, a constructor of constants, and arrays of whole numbers and of
//! structures. The GLSL that this crate writes for WebGL2 follows the same rule in `glsl.rs`.

use crate::scan::{self, Kind};

/// The start of the names of the variables that take array constructors' values. naga's namer
/// never gives a user's name a leading underscore, and naga's own names start with `_e`.
const TEMPORARY: &str = "_n3d_array";
/// The start of an array type, as naga writes it.
const ARRAY: &str = "array<";

/// Rewrites the WGSL that naga wrote so that no function constructs an array of floats from values
/// that are not constants. Each such constructor becomes a variable that its values fill one
/// element at a time, on the lines before the constructor's line. A `let` whose whole value is
/// the constructor becomes that variable itself.
///
/// naga writes each call on a line of its own, and the other expressions have no side effects, so
/// a constructor's values can move to the lines before the line that holds it. The names count
/// from one in each function, so a function's text depends on that function alone.
pub(crate) fn fill_float_arrays(wgsl: &str) -> String {
    let mut out = String::with_capacity(wgsl.len() + wgsl.len() / 64);
    let mut temporaries = 0;
    for line in wgsl.split_inclusive('\n') {
        // Only a function's body is indented and holds constructors of values. A declaration at
        // module scope holds constants, and starts or ends a function.
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            temporaries = 0;
        }
        if indent == 0 || !line.contains(ARRAY) {
            out.push_str(line);
            continue;
        }
        fill_line(line, indent, &mut temporaries, &mut out);
    }
    out
}

/// Writes one line of a function's body, with its constructors filled on the lines before it. The
/// last constructor in the line goes first, so one that holds another takes its variable.
fn fill_line(line: &str, indent: usize, temporaries: &mut usize, out: &mut String) {
    let (indent, body) = line.split_at(indent);
    let mut text = body.trim_end_matches('\n').to_owned();
    let mut limit = text.len();
    while let Some(constructor) = last_constructor(&text[..limit], &text) {
        let Constructor {
            start,
            end,
            ty,
            values,
        } = constructor;
        limit = start;
        if !holds_floats(ty) || values.iter().all(|value| is_constant(value)) {
            continue;
        }
        let declared = text[..start]
            .strip_prefix("let ")
            .and_then(|head| head.strip_suffix(" = "))
            .filter(|_| &text[end..] == ";");
        let whole_line = declared.is_some();
        let name = declared.map_or_else(
            || {
                *temporaries += 1;
                format!("{TEMPORARY}{temporaries}")
            },
            str::to_owned,
        );
        out.push_str(&format!("{indent}var {name}: {ty};\n"));
        for (index, value) in values.iter().enumerate() {
            out.push_str(&format!("{indent}{name}[{index}] = {value};\n"));
        }
        if whole_line {
            return;
        }
        text.replace_range(start..end, &name);
    }
    out.push_str(indent);
    out.push_str(&text);
    out.push('\n');
}

/// An array constructor in a line: where it starts and ends, its type and its values.
struct Constructor<'a> {
    start: usize,
    end: usize,
    ty: &'a str,
    values: Vec<&'a str>,
}

/// The constructor that starts last in `head`, which is the start of `text`.
fn last_constructor<'a>(head: &str, text: &'a str) -> Option<Constructor<'a>> {
    head.rmatch_indices(ARRAY).find_map(|(start, _)| {
        let named_alone = !text[..start].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
        let type_end = start + type_length(&text[start..])?;
        let first = type_end + text[type_end..].strip_prefix('(').map(|_| 1)?;
        let (values, length) = arguments(&text[first..])?;
        named_alone.then_some(Constructor {
            start,
            end: first + length + 1,
            ty: &text[start..type_end],
            values,
        })
    })
}

/// The length of the type with a template list that `text` starts with.
fn type_length(text: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (at, c) in text.char_indices() {
        match c {
            '<' => depth += 1,
            '>' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(at + 1);
                }
            }
            _ => {}
        }
    }
    None
}

/// The arguments of a call, from the text after its opening parenthesis, and their length.
fn arguments(text: &str) -> Option<(Vec<&str>, usize)> {
    let mut values = Vec::new();
    let mut depth = 0usize;
    let mut start = 0;
    let mut at = 0;
    while at < text.len() {
        // The comma in an array's type separates no arguments.
        if text[at..].starts_with(ARRAY) {
            at += type_length(&text[at..])?;
            continue;
        }
        match text.as_bytes()[at] {
            b'(' | b'[' => depth += 1,
            b')' if depth == 0 => {
                let last = text[start..at].trim();
                if !last.is_empty() {
                    values.push(last);
                }
                return Some((values, at));
            }
            b')' | b']' => depth = depth.checked_sub(1)?,
            b',' if depth == 0 => {
                values.push(text[start..at].trim());
                start = at + 1;
            }
            _ => {}
        }
        at += text[at..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

/// True for the type of an array whose innermost elements are floats, or vectors or matrices of
/// floats.
fn holds_floats(ty: &str) -> bool {
    let mut element = ty;
    while let Some(inner) = element.strip_prefix(ARRAY) {
        element = inner;
    }
    let element = element.split([',', '>']).next().unwrap_or(element);
    let (name, component) = element.split_once('<').unwrap_or((element, ""));
    match component {
        "" => matches!(name, "f32" | "f16") || (is_value_type(name) && name.ends_with(['f', 'h'])),
        _ => is_value_type(name) && matches!(component, "f32" | "f16"),
    }
}

/// True for a value that holds literals and constructors of them alone.
fn is_constant(value: &str) -> bool {
    scan::tokenize(value).iter().all(|token| {
        token.kind != Kind::Ident
            || matches!(token.text, "true" | "false" | "array")
            || is_value_type(token.text)
    })
}

/// True for the name of a scalar, vector or matrix type, such as `f32`, `vec3`, `vec3f` or
/// `mat4x4`.
fn is_value_type(name: &str) -> bool {
    if matches!(name, "f32" | "f16" | "i32" | "u32" | "bool") {
        return true;
    }
    let size = |c: u8| (b'2'..=b'4').contains(&c);
    let component = |rest: &[u8]| matches!(rest, [] | [b'f' | b'h' | b'i' | b'u']);
    match name.as_bytes() {
        [b'v', b'e', b'c', n, rest @ ..] => size(*n) && component(rest),
        [b'm', b'a', b't', c, b'x', r, rest @ ..] => size(*c) && size(*r) && component(rest),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The body of one function, rewritten.
    fn filled(body: &str) -> String {
        let text = fill_float_arrays(&format!("fn f() {{\n{body}}}\n"));
        text.strip_prefix("fn f() {\n")
            .and_then(|rest| rest.strip_suffix("}\n"))
            .expect("the function's first and last lines stay")
            .to_owned()
    }

    #[test]
    fn a_let_of_a_constructor_becomes_a_variable_that_its_values_fill() {
        assert_eq!(
            filled("    let sh_1 = array<vec3<f32>, 3>(u.a.xyz, min(b, c), vec3(d[1], 0f, 1f));\n"),
            "    var sh_1: array<vec3<f32>, 3>;\n    sh_1[0] = u.a.xyz;\n    sh_1[1] = min(b, c);\n    sh_1[2] = vec3(d[1], 0f, 1f);\n"
        );
    }

    #[test]
    fn a_constructor_inside_a_line_moves_to_a_variable_before_it() {
        assert_eq!(
            filled(
                "    a = array<vec4<f32>, 2>(a[1], a[0]);\n        return S(array<f32, 2>(x, y), 1f);\n"
            ),
            "    var _n3d_array1: array<vec4<f32>, 2>;\n    _n3d_array1[0] = a[1];\n    _n3d_array1[1] = a[0];\n    a = _n3d_array1;\n        var _n3d_array2: array<f32, 2>;\n        _n3d_array2[0] = x;\n        _n3d_array2[1] = y;\n        return S(_n3d_array2, 1f);\n"
        );
    }

    #[test]
    fn a_constructor_that_holds_another_takes_its_variable() {
        assert_eq!(
            filled(
                "    let g = array<array<f32, 2>, 2>(array<f32, 2>(x, y), array<f32, 2>(0f, 1f));\n"
            ),
            "    var _n3d_array1: array<f32, 2>;\n    _n3d_array1[0] = x;\n    _n3d_array1[1] = y;\n    var g: array<array<f32, 2>, 2>;\n    g[0] = _n3d_array1;\n    g[1] = array<f32, 2>(0f, 1f);\n"
        );
    }

    #[test]
    fn the_names_count_from_one_in_each_function() {
        let one = "fn a() {\n    return array<f32, 1>(x);\n}\n";
        let text = fill_float_arrays(&format!("{one}\n{one}"));
        assert_eq!(text.matches("var _n3d_array1:").count(), 2, "{text}");
    }

    #[test]
    fn other_arrays_stay_as_they_are() {
        let body = "    let a = array<vec3<f32>, 2>(vec3(1f), vec3<f32>(0f, 1f, 2f));\n    let b = array<vec2<u32>, 2>(x.xy, x.zw);\n    let c = array<Read, 2>(x, y);\n    let d = array<f32, 2>();\n    var e: array<vec3<f32>, 2>;\n    let f = textures_array<g;\n    let h = array<bool, 1>(x);\n";
        assert_eq!(filled(body), body);
        let module = "const LIST: array<f32, 2> = array<f32, 2>(A, B);\n";
        assert_eq!(fill_float_arrays(module), module);
    }

    #[test]
    fn short_type_names_count_as_floats_too() {
        for (ty, floats) in [
            ("array<vec3f, 2>", true),
            ("array<vec3h, 2>", true),
            ("array<mat3x3<f32>, 2>", true),
            ("array<array<vec4<f16>, 2>, 3>", true),
            ("array<vec3u, 2>", false),
            ("array<vec3<i32>, 2>", false),
            ("array<half, 2>", false),
        ] {
            assert_eq!(holds_floats(ty), floats, "{ty}");
        }
    }
}
