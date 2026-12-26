//! Pieces of custom effects and custom tone curves, which the engine joins into a host at run time.
//!
//! The engine has no shader compiler at run time, so the build gives each effect a piece for each
//! host and each build of it: the top-level items of the built shader that the effect adds to the
//! host's own build. A piece holds the effect's functions, structs and globals, under names that a
//! prefix of its own sets apart, the library functions it calls, and the host's helpers that it
//! calls, which the host's own build drops when nothing there calls them. The engine puts the
//! pieces of a group before the host's chain function, with each item that two pieces share once,
//! and writes a chain that calls each piece's run function in turn (see `effect_group.wgsl`).
//!
//! The items are the shader's own text as naga writes it, for WebGPU and for WebGL2, so a piece
//! joins a build of the same host and the same target as text, with no compiler.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::output::{GlslTexture, GlslUniformBlock};
use crate::scan::{Kind, Token};
use crate::{VariantOutput, uniforms};

/// The host functions that a piece's build replaces and the engine writes again, which no piece
/// holds: the chain, the tone curve's hook, and the wrappers that a piece's build calls them with.
const HOOKS: [&str; 4] = [
    "effect_chain",
    "tone_curve_hook",
    "effect_piece_run",
    "effect_piece_curve",
];

/// The function of an effect's piece that the chain calls with the input and the effect's slot.
pub(crate) const EFFECT_RUN: &str = "effect_piece_main";

/// The function of an effect's piece that sets its private variables to the values that they
/// start from, which the run calls first. It takes no parameters: the run's parameters would hide
/// an effect's constant or private variable of the same name, and here each name is the effect's.
const EFFECT_START: &str = "effect_piece_start";

/// The private global that holds an effect's uniforms in its piece.
const UNIFORMS_GLOBAL: &str = "uniforms";

/// The host's items that the glue of an effect's piece names: the run's input type, and the
/// function that reads the uniform block at a slot. The build gives the prefix to each name that
/// the effect declares, in the glue too, so an item of the effect with such a name would take the
/// place of the host's item.
pub(crate) const HOST_ITEMS: [&str; 2] = ["EffectInput", uniforms::EFFECT_PIECE_VALUE];

/// One build of a piece: the items it adds to the host's build of the same target, by target.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PieceOutput {
    /// The build's permutation bits, as the host's builds and the effect's own record them.
    pub permutation: u32,
    /// The items that the WGSL adds, for WebGPU.
    pub wgsl: Option<WgslPiece>,
    /// The items that the fragment shader adds, for WebGL2.
    pub glsl: Option<GlslPiece>,
}

/// A piece's WGSL items, and the name of its run function in them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WgslPiece {
    pub items: Vec<String>,
    pub run: String,
}

/// A piece's items of a GLSL fragment shader, the name of its run function in them, and the
/// uniform blocks and textures that the piece adds to the host's or reads differently: a texture
/// that the piece samples with a sampler that the host does not.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlslPiece {
    pub items: Vec<String>,
    pub run: String,
    pub uniform_blocks: Vec<GlslUniformBlock>,
    pub textures: Vec<GlslTexture>,
}

/// The prefix that sets a piece's names apart: `fx` and eight hexadecimal digits of a hash of its
/// source. Pieces of the same source share it, so the engine joins their items once.
pub(crate) fn prefix_of(source: &str) -> String {
    format!("fx{:08x}_", fnv1a(source))
}

/// The FNV-1a hash of `text`, which needs no crate and is stable across builds.
pub(crate) fn fnv1a(text: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in text.bytes() {
        hash ^= u32::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// The names that the WGSL declares at module scope: functions, structs, constants, globals,
/// aliases and overrides.
pub(crate) fn declared_names<'a>(tokens: &[Token<'a>]) -> HashSet<&'a str> {
    declarations(tokens).map(|name| name.text).collect()
}

/// The tokens that name what the WGSL declares at module scope, in the order of the text.
pub(crate) fn declarations<'t, 'a>(tokens: &'t [Token<'a>]) -> impl Iterator<Item = &'t Token<'a>> {
    let mut names = Vec::new();
    let mut depth = 0usize;
    let mut index = 0;
    while index < tokens.len() {
        let token = &tokens[index];
        match token.text {
            "{" | "(" | "[" => depth += 1,
            "}" | ")" | "]" => depth = depth.saturating_sub(1),
            "fn" | "struct" | "const" | "alias" | "override" | "var" if depth == 0 => {
                let mut next = index + 1;
                // `var<private>` names its address space before its name.
                if tokens.get(next).is_some_and(|t| t.text == "<") {
                    while tokens.get(next).is_some_and(|t| t.text != ">") {
                        next += 1;
                    }
                    next += 1;
                }
                if let Some(name) = tokens.get(next).filter(|t| t.kind == Kind::Ident) {
                    names.push(name);
                }
            }
            _ => {}
        }
        index += 1;
    }
    names.into_iter()
}

/// The WGSL with each name that it declares at module scope given `prefix`, in every place that
/// names it: not a field after `.`, a part of a module's path beside `::`, or a field that a
/// struct declares.
pub(crate) fn prefixed(source: &str, prefix: &str) -> String {
    let tokens = crate::scan::tokenize(source);
    let names = declared_names(&tokens);
    let mut text = String::with_capacity(source.len() + names.len() * prefix.len() * 4);
    let mut copied = 0;
    // The depth of braces inside a struct's body, or 0 outside one.
    let mut struct_depth = 0usize;
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate() {
        match token.text {
            "{" => {
                depth += 1;
                if struct_depth > 0
                    || (index >= 2 && tokens[index - 2].text == "struct" && depth == 1)
                {
                    struct_depth += 1;
                }
            }
            "}" => {
                depth = depth.saturating_sub(1);
                struct_depth = struct_depth.saturating_sub(1);
            }
            _ => {}
        }
        if token.kind != Kind::Ident || !names.contains(token.text) {
            continue;
        }
        let before = index.checked_sub(1).map(|i| tokens[i].text);
        if matches!(before, Some("." | "::")) {
            continue;
        }
        let after = tokens.get(index + 1).map(|t| t.text);
        if after == Some("::") || (struct_depth > 0 && after == Some(":")) {
            continue;
        }
        text.push_str(&source[copied..token.start]);
        text.push_str(prefix);
        text.push_str(token.text);
        copied = token.start + token.text.len();
    }
    text.push_str(&source[copied..]);
    text
}

/// The WGSL that a piece's build adds after an effect's own WGSL.
#[derive(Default)]
pub(crate) struct Glue {
    /// The glue as the build adds it.
    pub text: String,
    /// The glue without the lines that it copies from the effect's WGSL, the values that the
    /// private variables start from: the function that starts them has no body here. So it holds
    /// only the names that the glue declares and uses as its own.
    pub own: String,
}

/// The WGSL that a piece's build adds after an effect's own `source`: its loader, which reads the
/// block at a slot, the private global that holds its uniforms, the function that starts the
/// effect's private variables, and the run function. The run calls that function, fills the
/// uniforms and calls the effect. An effect without private variables gets no such function. The
/// build gives all of it the effect's prefix.
pub(crate) fn effect_glue(source: &str, piece_loader: Option<&str>) -> Glue {
    let tokens = crate::scan::tokenize(source);
    let variables = private_variables(source, &tokens);
    let glue = |resets: &str| {
        let (start, call) = if variables.is_empty() {
            (String::new(), String::new())
        } else {
            (
                format!("\nfn {EFFECT_START}() {{\n{resets}}}\n"),
                format!("    {EFFECT_START}();\n"),
            )
        };
        match piece_loader {
            Some(loader) => format!(
                "{loader}\nvar<private> {UNIFORMS_GLOBAL}: {struct_name};\n{start}\nfn {EFFECT_RUN}(input: EffectInput, slot: u32) -> vec4f {{\n{call}    {UNIFORMS_GLOBAL} = {load}(slot);\n    return effect(input);\n}}\n",
                struct_name = uniforms::STRUCT,
                load = uniforms::EFFECT_PIECE_LOADER,
            ),
            None => format!(
                "{start}\nfn {EFFECT_RUN}(input: EffectInput, slot: u32) -> vec4f {{\n{call}    return effect(input);\n}}\n"
            ),
        }
    };
    Glue {
        text: glue(&private_resets(source, &tokens, &variables)),
        own: glue(""),
    }
}

/// The private variables that `tokens` of `source` declare at module scope, each with the place of
/// its `var`, its name, and the WGSL of the value that it starts from.
fn private_variables<'a>(source: &'a str, tokens: &[Token<'a>]) -> Vec<(usize, &'a str, String)> {
    let mut variables = Vec::new();
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate() {
        match token.text {
            "{" | "(" | "[" => depth += 1,
            "}" | ")" | "]" => depth = depth.saturating_sub(1),
            "var" if depth == 0 => variables.extend(
                private_start(source, &tokens[index..])
                    .map(|(name, value)| (token.start, name, value)),
            ),
            _ => {}
        }
    }
    variables
}

/// WGSL lines that set each of an effect's private `variables` to the value that it starts from:
/// its first value, or else its type's zero value. The copies of one effect in a join share its
/// items, its private variables among them, so each copy's run first runs these lines, and each
/// copy then starts where a pass of its own starts. The preprocessor's lines of `source` that
/// select a declaration select its line too.
fn private_resets<'a>(
    source: &'a str,
    tokens: &[Token<'a>],
    variables: &[(usize, &str, String)],
) -> String {
    let mut conditions = conditional_lines(source, tokens).into_iter().peekable();
    // The preprocessor's open blocks, each with its lines so far: the line that opens it, and the
    // line that starts each other branch.
    let mut blocks: Vec<Vec<&str>> = Vec::new();
    let mut resets = String::new();
    for (start, name, value) in variables {
        while let Some((_, line, directive)) = conditions.next_if(|(at, _, _)| at < start) {
            match directive {
                Conditional::End => {
                    blocks.pop();
                }
                Conditional::Branch => {
                    if let Some(block) = blocks.last_mut() {
                        block.push(line);
                    }
                }
                Conditional::Open => blocks.push(vec![line]),
            }
        }
        for line in blocks.iter().flatten() {
            resets.push_str(line);
            resets.push('\n');
        }
        resets.push_str(&format!("    {name} = {value};\n"));
        for _ in &blocks {
            resets.push_str("#endif\n");
        }
    }
    resets
}

/// What a line of the preprocessor does to its conditional blocks.
enum Conditional {
    /// `#if`, `#ifdef` or `#ifndef` opens a block.
    Open,
    /// `#else`, alone or before another condition, starts another branch of the open block.
    Branch,
    /// `#endif` closes the open block.
    End,
}

/// What `line`, from its `#`, does to the preprocessor's conditional blocks. The preprocessor
/// reads spaces between `#` and the word, so this does too.
fn conditional(line: &str) -> Option<Conditional> {
    let word = line.strip_prefix('#')?.trim_start();
    let opens = ["ifdef", "ifndef", "if"].iter().any(|open| {
        word.strip_prefix(open)
            .is_some_and(|rest| rest.starts_with(char::is_whitespace))
    });
    if opens {
        Some(Conditional::Open)
    } else if word.starts_with("else") {
        Some(Conditional::Branch)
    } else if word.starts_with("endif") {
        Some(Conditional::End)
    } else {
        None
    }
}

/// The preprocessor's lines of `source` that open a conditional block, start another branch of
/// one or close one, each with the place of its `#`, its text and what it does. The preprocessor
/// reads its lines with the comments taken out, and skips all Unicode white space before a line's
/// `#`, as `char::is_whitespace` reads it. The scanner skips only ASCII white space and keeps
/// other white space, such as a no-break space or a vertical tab, as tokens. So a line counts when
/// each of its `tokens` before a `#` holds only white space, and its text ends at its last token,
/// before a comment.
fn conditional_lines<'a>(
    source: &'a str,
    tokens: &[Token<'a>],
) -> Vec<(usize, &'a str, Conditional)> {
    let end = |token: &Token| token.start + token.text.len();
    // No token holds a line break, so a token starts a line where one comes before it.
    let starts_line = |index: usize| {
        index == 0 || source[end(&tokens[index - 1])..tokens[index].start].contains('\n')
    };
    let mut found = Vec::new();
    // Whether each token before the current one on its line holds only white space.
    let mut blank_before = false;
    for (index, token) in tokens.iter().enumerate() {
        let leads = starts_line(index) || blank_before;
        blank_before = leads && token.text.chars().all(char::is_whitespace);
        if token.text != "#" || !leads {
            continue;
        }
        let last = (index + 1..tokens.len())
            .take_while(|&next| !starts_line(next))
            .last()
            .unwrap_or(index);
        let line = &source[token.start..end(&tokens[last])];
        if let Some(directive) = conditional(line) {
            found.push((token.start, line, directive));
        }
    }
    found
}

/// The name of the private variable that `tokens` declare from their first, `var`, and the WGSL
/// of the value that it starts from. `None` for a declaration of another address space, and for
/// one that gives neither a type nor a first value.
fn private_start<'a>(source: &'a str, tokens: &[Token<'a>]) -> Option<(&'a str, String)> {
    let [_, open, space, close, name, ..] = tokens else {
        return None;
    };
    if open.text != "<" || space.text != "private" || close.text != ">" || name.kind != Kind::Ident
    {
        return None;
    }
    let end = tokens.iter().position(|t| t.text == ";")?;
    let rest = &tokens[5..end];
    let semicolon = tokens[end].start;
    // The `=` before the first value, which ends a token such as `>=` after a type's `>`.
    let equals = rest
        .iter()
        .find(|t| matches!(t.text, "=" | ">=" | ">>="))
        .map(|t| t.start + t.text.len() - 1);
    let typed = rest.first().is_some_and(|t| t.text == ":");
    let value = match equals {
        Some(at) => source[at + 1..semicolon].trim().to_owned(),
        None if typed => format!("{}()", source[rest[0].start + 1..semicolon].trim()),
        None => return None,
    };
    Some((name.text, value))
}

/// The WGSL that calls a piece from its host's hook, which a piece's build adds last, without the
/// prefix: `effect_piece_run` for an effect, `effect_piece_curve` for a tone curve.
pub(crate) fn hook_call(prefix: &str, curve: bool) -> String {
    if curve {
        format!(
            "\nfn effect_piece_curve(color: vec3f) -> vec3f {{\n    return {prefix}toneCurve(color);\n}}\n"
        )
    } else {
        format!(
            "\nfn effect_piece_run(input: EffectInput, slot: u32) -> vec4f {{\n    return {prefix}{EFFECT_RUN}(input, slot);\n}}\n"
        )
    }
}

/// Splits a shader that naga wrote into its top-level items: each preprocessor line, declaration
/// and function, with the attribute lines before it, as text without the blank lines between.
pub(crate) fn top_level_items(source: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut item = String::new();
    let mut depth = 0isize;
    for line in source.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() && depth == 0 && item.is_empty() {
            continue;
        }
        if depth == 0 && item.is_empty() && trimmed.starts_with('#') {
            items.push(line.to_owned());
            continue;
        }
        item.push_str(line);
        item.push('\n');
        for byte in trimmed.bytes() {
            match byte {
                b'{' => depth += 1,
                b'}' => depth -= 1,
                _ => {}
            }
        }
        if depth == 0 && (trimmed.ends_with(';') || trimmed.ends_with('}')) {
            items.push(std::mem::take(&mut item));
        }
    }
    if !item.trim().is_empty() {
        items.push(item);
    }
    items
}

/// The name that an item declares: the name before its first parenthesis, for a function, or the
/// name after `struct` or `var`. `None` for an item that declares no name this way.
fn item_name(item: &str) -> Option<&str> {
    let head = item
        .lines()
        .find(|line| !line.trim_start().starts_with('@'))?;
    let ident = |text: &str| -> Option<usize> {
        let end = text.len();
        let start = text
            .char_indices()
            .rev()
            .take_while(|(_, c)| c.is_ascii_alphanumeric() || *c == '_')
            .last()
            .map(|(i, _)| i)?;
        (start < end).then_some(start)
    };
    let open = head.find('(')?;
    let before = head[..open].trim_end();
    ident(before).map(|start| &before[start..])
}

/// The name of the function that an item defines, or `None` for an item that defines none: a
/// function's head, after its attribute lines, opens its body.
fn function_name(item: &str) -> Option<&str> {
    let head = item
        .lines()
        .find(|line| !line.trim_start().starts_with('@'))?;
    if head.trim_end().ends_with('{') {
        item_name(item)
    } else {
        None
    }
}

/// The items of `piece` that `host` lacks, without the hooks, in the order of `piece`.
///
/// A function that the host defines is the host's own, even where its text differs, as where the
/// piece's build gives one of the function's names a number that the host's build does not.
/// Each host function stays once, where the host's build puts it. A piece that held one again
/// would define it twice, and the joined GLSL would call the functions after the chain before it
/// defines them.
fn added_items(host: &str, piece: &[String]) -> Vec<String> {
    let own_items = top_level_items(host);
    let own: HashSet<&str> = own_items.iter().map(String::as_str).collect();
    let own_functions: HashSet<&str> = own_items.iter().filter_map(|i| function_name(i)).collect();
    piece
        .iter()
        .filter(|item| !own.contains(item.as_str()))
        .filter(|item| {
            !function_name(item)
                .is_some_and(|name| HOOKS.contains(&name) || own_functions.contains(name))
        })
        .cloned()
        .collect()
}

/// The names that naga's GLSL writer makes for what has no name of its own: a parameter or a local
/// that the WebGL2 build splits out of a struct (`flatten.rs`), the flag of a loop with a
/// `continuing` block, and the flag of a `continue` inside a switch. The writer numbers each of
/// them across the whole shader, so a function's text would change with the functions before it.
const GLSL_MADE_NAMES: [&str; 4] = ["param", "local", "loop_init", "should_continue"];

/// The name of a value that the GLSL writer keeps in a local. The value's place in its function's
/// code follows it, with nothing between, so the same function reads another way in a build whose
/// code differs only in parts that the build leaves out.
const GLSL_VALUE_NAME: &str = "_e";

/// The base of `name` when the GLSL writer made it, and what stands between that base and a
/// number: a base of `GLSL_MADE_NAMES` alone or with `_` and a number, or `GLSL_VALUE_NAME` with a
/// number.
fn made_base(name: &str) -> Option<(&'static str, &'static str)> {
    let is_number = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    if name.strip_prefix(GLSL_VALUE_NAME).is_some_and(is_number) {
        return Some((GLSL_VALUE_NAME, ""));
    }
    let base = GLSL_MADE_NAMES.into_iter().find(|base| {
        name.strip_prefix(base)
            .is_some_and(|rest| rest.is_empty() || rest.strip_prefix('_').is_some_and(is_number))
    })?;
    Some((base, "_"))
}

/// The identifiers of GLSL text, each with its byte range and whether a `.` comes right before it,
/// as before a member. A run of letters, digits and `_` that starts with a digit is a number.
pub(crate) fn glsl_identifiers(text: &str) -> Vec<(std::ops::Range<usize>, bool)> {
    let bytes = text.as_bytes();
    let word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    let mut found = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if !word(bytes[at]) {
            at += 1;
            continue;
        }
        let start = at;
        while at < bytes.len() && word(bytes[at]) {
            at += 1;
        }
        if !bytes[start].is_ascii_digit() {
            found.push((start..at, start > 0 && bytes[start - 1] == b'.'));
        }
    }
    found
}

/// The names of a GLSL shader's items outside its function bodies: each function's name, each
/// struct's name, and every identifier of the other items. A struct's members stay out, because a
/// function names a member only after a `.`. A uniform block's members are names of the whole
/// shader, so they count.
pub(crate) fn glsl_outside_names(items: &[String]) -> HashSet<&str> {
    let mut names = HashSet::new();
    for item in items {
        if let Some(name) = function_name(item) {
            names.insert(name);
        } else if let Some(rest) = item.strip_prefix("struct ") {
            let first = glsl_identifiers(rest).into_iter().next();
            names.extend(first.map(|(range, _)| &rest[range]));
        } else {
            names.extend(
                glsl_identifiers(item)
                    .into_iter()
                    .map(|(range, _)| &item[range]),
            );
        }
    }
    names
}

/// `function`, a GLSL function, with the names that the GLSL writer made numbered from the start of
/// the function, for each base in the order of their first place: `param`, `param_1` and so on, and
/// `_e0`, `_e1` and so on. Each keeps to the names that `made_base` knows, all of which are numbered
/// again, so none meets a name that the shader's author gave.
/// A name in `outside` belongs to the whole shader: it keeps its place, and no made name takes it.
fn renumber_made_names(function: &str, outside: &HashSet<&str>) -> String {
    let mut given: HashMap<&str, String> = HashMap::new();
    let mut counts: HashMap<&str, usize> = HashMap::new();
    let mut text = String::with_capacity(function.len());
    let mut copied = 0;
    for (range, member) in glsl_identifiers(function) {
        let name = &function[range.clone()];
        if member || outside.contains(name) {
            continue;
        }
        let Some((base, gap)) = made_base(name) else {
            continue;
        };
        let renamed = given.entry(name).or_insert_with(|| {
            let count = counts.entry(base).or_default();
            loop {
                let candidate = match *count {
                    0 if !gap.is_empty() => base.to_owned(),
                    n => format!("{base}{gap}{n}"),
                };
                *count += 1;
                if !outside.contains(candidate.as_str()) {
                    break candidate;
                }
            }
        });
        text.push_str(&function[copied..range.start]);
        text.push_str(renamed);
        copied = range.end;
    }
    text.push_str(&function[copied..]);
    text
}

/// `source`, a GLSL shader, with the names that the GLSL writer made numbered from the start of each
/// function. A function's text then follows from the function alone, which the join of pieces needs,
/// and builds that hold the same function share its text.
pub(crate) fn number_made_names(source: &str) -> String {
    let items = top_level_items(source);
    let outside = glsl_outside_names(&items);
    let mut text = String::with_capacity(source.len());
    let mut copied = 0;
    for item in items.iter().filter(|item| function_name(item).is_some()) {
        let item = item.trim_end();
        let at = copied
            + source[copied..]
                .find(item)
                .expect("an item is a part of its source");
        text.push_str(&source[copied..at]);
        text.push_str(&renumber_made_names(item, &outside));
        copied = at + item.len();
    }
    text.push_str(&source[copied..]);
    text
}

/// The piece that a build of the host with an effect or a curve adds to the host's own build of
/// the same target, for the render pipeline `pipeline`. `run` is the name of the piece's function
/// that the chain or the hook calls, which must be among its items.
pub(crate) fn extract(
    host: &VariantOutput,
    piece: &VariantOutput,
    pipeline: &str,
    run: &str,
) -> Result<PieceOutput, String> {
    let has_run = |items: &[String]| items.iter().any(|item| item_name(item) == Some(run));
    let wgsl = match (&host.wgsl, &piece.wgsl) {
        (Some(host), Some(piece)) => {
            let items = added_items(&host.source, &top_level_items(&piece.source));
            if !has_run(&items) {
                return Err(format!(
                    "the piece's WGSL lost its function `{run}`, which is a bug in the shader build"
                ));
            }
            Some(WgslPiece {
                items,
                run: run.to_owned(),
            })
        }
        _ => None,
    };
    let glsl = match (&host.glsl, &piece.glsl) {
        (Some(host), Some(piece)) => {
            let (Some(host), Some(piece)) = (host.get(pipeline), piece.get(pipeline)) else {
                return Err(format!("a host build has no GLSL program `{pipeline}`"));
            };
            let (host, piece) = (&host.fragment, &piece.fragment);
            let items = added_items(&host.source, &top_level_items(&piece.source));
            if !has_run(&items) {
                return Err(format!(
                    "the piece's GLSL lost its function `{run}`, which is a bug in the shader build"
                ));
            }
            Some(GlslPiece {
                items,
                run: run.to_owned(),
                uniform_blocks: piece
                    .uniform_blocks
                    .iter()
                    .filter(|block| !host.uniform_blocks.contains(block))
                    .cloned()
                    .collect(),
                textures: piece
                    .textures
                    .iter()
                    .filter(|texture| !host.textures.contains(texture))
                    .cloned()
                    .collect(),
            })
        }
        _ => None,
    };
    Ok(PieceOutput {
        permutation: piece.permutation,
        wgsl,
        glsl,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The lines that set the private variables of `source` to their start values.
    fn resets(source: &str) -> String {
        let tokens = crate::scan::tokenize(source);
        private_resets(source, &tokens, &private_variables(source, &tokens))
    }

    #[test]
    fn module_scope_names_take_the_prefix_and_fields_and_paths_do_not() {
        let source = "struct Uniforms { gain: f32, tint: vec3f }
const gain: f32 = 2.0;
fn tint(c: vec3f) -> vec3f { return c * gain; }
fn effect(input: EffectInput) -> vec4f {
    let t = null3d::color::tint(input.color.rgb);
    return vec4f(tint(input.color.rgb) * uniforms.gain, input.color.a);
}
";
        let renamed = prefixed(source, "fx1_");
        assert!(renamed.contains("struct fx1_Uniforms { gain: f32, tint: vec3f }"));
        assert!(renamed.contains("const fx1_gain: f32"));
        assert!(renamed.contains("fn fx1_tint(c: vec3f)"));
        assert!(renamed.contains("return c * fx1_gain;"));
        assert!(renamed.contains("fn fx1_effect(input: EffectInput)"));
        // A library path and a field keep their names; `uniforms` is the template's, until the
        // piece's glue declares it.
        assert!(renamed.contains("null3d::color::tint(input.color.rgb)"));
        assert!(renamed.contains("uniforms.gain"));
        assert!(renamed.contains("fx1_tint(input.color.rgb)"));
    }

    #[test]
    fn the_glue_and_the_effect_share_one_prefix() {
        let glue = effect_glue(
            "",
            Some(
                "fn load_effect_piece_uniforms(slot: u32) -> Uniforms {\n    var u: Uniforms;\n    return u;\n}\n",
            ),
        )
        .text;
        let source = format!(
            "struct Uniforms {{ gain: f32 }}\nfn effect(input: EffectInput) -> vec4f {{ return input.color * uniforms.gain; }}\n{glue}"
        );
        let renamed = prefixed(&source, "fx2_");
        assert!(renamed.contains("var<private> fx2_uniforms: fx2_Uniforms;"));
        assert!(renamed.contains("fx2_uniforms = fx2_load_effect_piece_uniforms(slot);"));
        assert!(renamed.contains("return fx2_effect(input);"));
        assert!(renamed.contains("input.color * fx2_uniforms.gain"));
        assert!(renamed.contains("fn fx2_effect_piece_main(input: EffectInput, slot: u32)"));
    }

    #[test]
    fn the_glue_names_only_the_listed_items_of_the_hosts() {
        let source = "struct Uniforms { gain: f32 }\nvar<private> n: f32 = 1.0;\nfn effect(input: EffectInput) -> vec4f {\n    n += uniforms.gain;\n    return input.color * n;\n}\n";
        let found = uniforms::read(
            &crate::scan::tokenize(source),
            source,
            "e.wgsl",
            0,
            uniforms::Owner::Effect,
        )
        .expect("the uniforms are valid")
        .expect("the effect has uniforms");
        let glue = effect_glue(source, Some(&found.piece_loader)).text;
        let tokens = crate::scan::tokenize(&glue);
        let own = declared_names(&tokens);
        let hosts: HashSet<&str> = [
            include_str!("../wgsl/effect_group.wgsl"),
            include_str!("../wgsl/final.wgsl"),
        ]
        .into_iter()
        .flat_map(|host| declared_names(&crate::scan::tokenize(host)))
        .collect();
        // Each name of the glue but a field after `.` that a host declares and the glue does not.
        let mut named: Vec<&str> = tokens
            .iter()
            .enumerate()
            .filter(|&(index, _)| index == 0 || tokens[index - 1].text != ".")
            .map(|(_, token)| token.text)
            .filter(|name| hosts.contains(name) && !own.contains(name))
            .collect();
        named.sort_unstable();
        named.dedup();
        let mut listed = HOST_ITEMS.to_vec();
        listed.sort_unstable();
        assert_eq!(named, listed, "{glue}");
    }

    #[test]
    fn the_run_starts_each_private_variable_where_a_pass_of_its_own_starts() {
        let source = "/* The preprocessor reads no line inside a comment:
/* a nested comment */
#ifdef NEVER_SET
*/
// #ifdef NEVER_SET
var<private> calls: f32;
var<private> tint = vec3f(0.5, 0.25, 1.0);
var<private> m: mat2x2<f32>= mat2x2<f32>(1.0, 0.0, 0.0, 1.0);
@group(1) @binding(0) var<uniform> shared_block: vec4f;
#ifdef A // a comment after a line stays out of the copy
#ifndef B
var<private> a: i32 = 2;
#else
var<private> b: array<f32, 2>;
#endif
#endif
# ifdef C
var<private> c = 0.5;
  #  else ifdef D
var<private> d = 0.25;
# endif
fn effect(input: EffectInput) -> vec4f {
    var local = 1.0;
    return input.color * local;
}
";
        assert_eq!(
            resets(source),
            "    calls = f32();
    tint = vec3f(0.5, 0.25, 1.0);
    m = mat2x2<f32>(1.0, 0.0, 0.0, 1.0);
#ifdef A
#ifndef B
    a = 2;
#endif
#endif
#ifdef A
#ifndef B
#else
    b = array<f32, 2>();
#endif
#endif
# ifdef C
    c = 0.5;
#endif
# ifdef C
#  else ifdef D
    d = 0.25;
#endif
"
        );
        // The run's parameters hide no name of the effect in the function that sets the values.
        let glue = effect_glue(source, None).text;
        assert!(
            glue.starts_with("\nfn effect_piece_start() {\n    calls = f32();\n"),
            "{glue}"
        );
        assert!(
            glue.ends_with("#endif\n}\n\nfn effect_piece_main(input: EffectInput, slot: u32) -> vec4f {\n    effect_piece_start();\n    return effect(input);\n}\n"),
            "{glue}"
        );
        let plain = "fn effect(input: EffectInput) -> vec4f {\n    return input.color;\n}\n";
        assert!(!effect_glue(plain, None).text.contains(EFFECT_START));
    }

    #[test]
    fn a_preprocessor_line_counts_after_each_white_space_that_the_preprocessor_skips() {
        let source = |lead: char| {
            format!(
                "#define SOFT\n{lead}#ifdef SOFT\nvar<private> n: f32 = 1.0;\n{lead}#else\nvar<private> n: f32 = 3.0;\n{lead}#endif\n"
            )
        };
        let selected =
            "#ifdef SOFT\n    n = 1.0;\n#endif\n#ifdef SOFT\n#else\n    n = 3.0;\n#endif\n";
        let leads: Vec<char> = (char::MIN..=char::MAX)
            .filter(|c| c.is_whitespace())
            .collect();
        assert!(leads.contains(&'\u{a0}') && leads.contains(&'\u{b}'));
        for lead in leads {
            assert_eq!(resets(&source(lead)), selected, "{lead:?}");
        }
        // The preprocessor does not skip a left-to-right mark, which WGSL reads as blank space,
        // so such a line is not one of the preprocessor's lines.
        assert_eq!(resets(&source('\u{200e}')), "    n = 1.0;\n    n = 3.0;\n");
    }

    #[test]
    fn items_split_at_the_top_level_with_their_attributes() {
        let wgsl = "struct A {\n    x: f32,\n}\n\n@group(0) @binding(0)\nvar<uniform> a: A;\n\nfn f(x: f32) -> f32 {\n    if x > 0.0 {\n        return x;\n    }\n    return 0.0;\n}\n\n@fragment\nfn main() -> @location(0) vec4<f32> {\n    return vec4(f(a.x));\n}\n";
        let items = top_level_items(wgsl);
        assert_eq!(items.len(), 4, "{items:#?}");
        assert!(items[1].starts_with("@group(0) @binding(0)\nvar<uniform> a: A;"));
        assert_eq!(item_name(&items[2]), Some("f"));
        assert_eq!(item_name(&items[3]), Some("main"));
        let glsl = "#version 300 es\n\nprecision highp float;\nstruct A {\n    float x;\n};\nlayout(std140) uniform A_block { A a; };\n\nfloat f(float x) {\n    return x;\n}\n\nvoid main() {\n    return;\n}\n";
        let items = top_level_items(glsl);
        assert_eq!(items.len(), 6, "{items:#?}");
        assert_eq!(item_name(&items[4]), Some("f"));
        assert_eq!(item_name(&items[5]), Some("main"));
    }

    #[test]
    fn made_glsl_names_count_from_the_start_of_each_function() {
        let items: Vec<String> = [
            "struct S {\n    float local;\n};\n",
            "layout(std140) uniform S_block_0Fragment { S param; };\n",
            "float loop_init_10 = 0.0;\n",
            "vec4 f(float param_2, float param_3) {\n    float local_4 = param_2;\n    bool loop_init_1 = true;\n    while(true) {\n        if (!loop_init_1) {\n        }\n        loop_init_1 = false;\n        local_4 = param.local + param_3 + loop_init_10;\n    }\n    return vec4(local_4);\n}\n",
        ]
        .map(str::to_owned)
        .into();
        let outside = glsl_outside_names(&items);
        for name in ["S", "S_block_0Fragment", "param", "loop_init_10", "f"] {
            assert!(outside.contains(name), "{name}: {outside:?}");
        }
        assert!(!outside.contains("local"), "a struct's member: {outside:?}");
        // The block's member and the global keep their names, and no made name takes them. A
        // member after `.` keeps its name too.
        assert_eq!(
            renumber_made_names(&items[3], &outside),
            "vec4 f(float param_1, float param_2) {\n    float local = param_1;\n    bool loop_init = true;\n    while(true) {\n        if (!loop_init) {\n        }\n        loop_init = false;\n        local = param.local + param_2 + loop_init_10;\n    }\n    return vec4(local);\n}\n"
        );
    }

    #[test]
    fn a_function_reads_the_same_whatever_stands_before_it() {
        let shader = |before: &str, first: u32| {
            let (a, b, c) = (first, first + 3, first + 9);
            format!(
                "#version 300 es\n\nprecision highp float;\n\nuniform vec4 _e0;\nstruct P {{\n    float _e7;\n}};\n{before}float f(float param_{a}, float param_{b}) {{\n    float _e{c} = param_{a}.x;\n    float _e{b} = (_e{c} * param_{b});\n    float e_{a}_kept = p._e7;\n    return (_e{b} + _e0.x);\n}}\n\nvoid main() {{\n    float _e{c} = f(1.0, 2.0);\n    return;\n}}\n"
            )
        };
        let own = |source: &str| -> Vec<String> {
            let mut items = top_level_items(&number_made_names(source));
            items.split_off(items.len() - 2)
        };
        let other = "vec3 g(vec3 param) {\n    return param;\n}\n\n";
        let alone = own(&shader("", 1).replace("e_1_kept", "kept"));
        assert_eq!(alone, own(&shader(other, 4).replace("e_4_kept", "kept")));
        // The uniform and the member keep their names, and no value's local takes the uniform's.
        assert_eq!(
            alone[0],
            "float f(float param, float param_1) {\n    float _e1 = param.x;\n    float _e2 = (_e1 * param_1);\n    float kept = p._e7;\n    return (_e2 + _e0.x);\n}\n"
        );
    }

    #[test]
    fn numbering_the_made_names_keeps_the_rest_of_the_text() {
        let source = "#version 300 es\n\nprecision highp float;\n\n\nfloat f(float x) {\n\n    return x;\n}\n\nvoid main() {\n    return;\n}\n\n";
        assert_eq!(number_made_names(source), source);
        let numbered = number_made_names(&source.replace('x', "local_12"));
        assert_eq!(numbered, source.replace('x', "local"));
        assert_eq!(number_made_names(&numbered), numbered);
        let named = "float f(float _e) {\n    float _e4 = _e;\n    return _e4;\n}\n";
        assert_eq!(number_made_names(named), named.replace("_e4", "_e0"));
    }

    /// The folder of the naga crate that this crate builds with, as Cargo resolves it.
    fn naga_folder() -> std::path::PathBuf {
        let cargo = |args: &[&str]| -> Vec<u8> {
            let output = std::process::Command::new(env!("CARGO"))
                .args(args)
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .output()
                .expect("Cargo runs");
            let errors = String::from_utf8_lossy(&output.stderr);
            assert!(output.status.success(), "cargo {args:?}:\n{errors}");
            output.stdout
        };
        let version = String::from_utf8(cargo(&["-vV"])).expect("Cargo's version as text");
        let host = version
            .lines()
            .find_map(|line| line.strip_prefix("host: "))
            .expect("Cargo names its host");
        let metadata = cargo(&[
            "metadata",
            "--format-version",
            "1",
            "--locked",
            "--filter-platform",
            host,
        ]);
        let metadata: serde_json::Value =
            serde_json::from_slice(&metadata).expect("Cargo's metadata as JSON");
        let manifests: Vec<&str> = metadata["packages"]
            .as_array()
            .expect("the packages")
            .iter()
            .filter(|package| package["name"] == "naga")
            .filter_map(|package| package["manifest_path"].as_str())
            .collect();
        assert_eq!(manifests.len(), 1, "one naga: {manifests:?}");
        std::path::Path::new(manifests[0])
            .parent()
            .expect("the crate's folder")
            .to_path_buf()
    }

    /// The names that `source` gives naga's namer as text of their own: `call("name")`, or
    /// `call_or(label, "name")`, whose name serves where the label is `None`. Its tests stay out.
    fn literal_namer_names(source: &str) -> Vec<String> {
        let code = source.split("#[cfg(test)]").next().unwrap_or(source);
        let code = code.split("#[test]").next().unwrap_or(code);
        let mut names = Vec::new();
        for call in [".call(", ".call_or("] {
            for (at, _) in code.match_indices(call) {
                let start = at + call.len();
                let mut depth = 1usize;
                let Some(end) = code[start..].find(|c: char| {
                    match c {
                        '(' => depth += 1,
                        ')' => depth -= 1,
                        _ => {}
                    }
                    depth == 0
                }) else {
                    continue;
                };
                let last = code[start..start + end]
                    .rsplit(',')
                    .next()
                    .unwrap_or_default()
                    .trim();
                if let Some(name) = last.strip_prefix('"').and_then(|l| l.strip_suffix('"'))
                    && !name.contains(['"', '{'])
                {
                    names.push(name.to_owned());
                }
            }
        }
        names
    }

    /// naga's GLSL writer gives its namer some names as fixed text: the names of things without a
    /// name of their own, and the flags that it adds. The namer counts each across the shader, so
    /// each that a function can hold must be in `GLSL_MADE_NAMES`, which numbers them again in each
    /// function. The others name a struct's member, which has its own count in each
    /// struct, or items of the whole shader, which keep their place. A naga update that adds such a
    /// name fails here until the name joins one list or the other.
    #[test]
    fn the_glsl_writer_makes_no_counted_name_that_the_renumbering_lacks() {
        const OUTSIDE_FUNCTIONS: [&str; 3] = ["member", "function", "global"];
        let naga = naga_folder();
        let mut files = vec![naga.join("src/proc/namer.rs")];
        for (folder, deep) in [("src/back", false), ("src/back/glsl", true)] {
            let mut pending = vec![naga.join(folder)];
            while let Some(folder) = pending.pop() {
                let entries = std::fs::read_dir(&folder).expect("naga's source folder");
                for entry in entries.map(|entry| entry.expect("a folder entry").path()) {
                    if entry.is_dir() {
                        if deep {
                            pending.push(entry);
                        }
                    } else if entry.extension().is_some_and(|e| e == "rs") {
                        files.push(entry);
                    }
                }
            }
        }
        let mut found = std::collections::BTreeSet::new();
        for file in &files {
            let source = std::fs::read_to_string(file).expect("naga's source");
            found.extend(literal_namer_names(&source));
        }
        let known: std::collections::BTreeSet<String> = GLSL_MADE_NAMES
            .iter()
            .chain(&OUTSIDE_FUNCTIONS)
            .map(|name| (*name).to_owned())
            .collect();
        assert_eq!(found, known, "in {}", naga.display());
    }

    #[test]
    fn a_prefix_follows_the_source() {
        assert_eq!(prefix_of("a"), prefix_of("a"));
        assert_ne!(prefix_of("a"), prefix_of("b"));
        assert!(prefix_of("a").starts_with("fx") && prefix_of("a").ends_with('_'));
    }
}
