//! Reads the engine's calls and writes the functions that bind them.
//!
//! The calls are the public functions of `crates/null3d-engine/src/lib.rs`, and their Rust
//! signatures are the one source of every binding. A call's name in JavaScript is its Rust name in
//! camel case. The build script of each binding's crate runs this, so a binding always holds
//! every call as the source gives it now.
//!
//! A call that the bindings cannot carry in a known way stops the build with its name.

use std::fmt::Write;
use std::fs;
use std::path::Path;

use syn::{
    Attribute, Expr, ExprLit, FnArg, Item, ItemFn, Lit, Meta, Pat, ReturnType, Safety, Type,
};
use syn::{Visibility, parse_file};

/// The source of the calls, from the folder of a crate beside it.
pub const SOURCE: &str = "../null3d-engine/src/lib.rs";

/// The types of arguments and results that the bindings carry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Nothing,
    U32,
    I32,
    F32,
    F64,
    Bool,
    /// Borrowed text, which only an argument has.
    Str,
    /// Borrowed floats, which only an argument has.
    Floats,
    /// Owned text, which only a result has.
    Text,
}

impl Kind {
    fn rust(self) -> &'static str {
        match self {
            Self::Nothing => "()",
            Self::U32 => "u32",
            Self::I32 => "i32",
            Self::F32 => "f32",
            Self::F64 => "f64",
            Self::Bool => "bool",
            Self::Str => "&str",
            Self::Floats => "&[f32]",
            Self::Text => "String",
        }
    }

    /// The kind of an argument's type, or none when no binding carries it.
    fn of(kind: &Type) -> Option<Self> {
        let name = |kind: &Type| match kind {
            Type::Path(path) => path.path.get_ident().map(ToString::to_string),
            _ => None,
        };
        if let Type::Reference(reference) = kind {
            if reference.mutability.is_some() {
                return None;
            }
            return match &*reference.elem {
                Type::Slice(slice) => (name(&slice.elem)? == "f32").then_some(Self::Floats),
                other => (name(other)? == "str").then_some(Self::Str),
            };
        }
        Some(match name(kind)?.as_str() {
            "u32" => Self::U32,
            "i32" => Self::I32,
            "f32" => Self::F32,
            "f64" => Self::F64,
            "bool" => Self::Bool,
            "String" => Self::Text,
            _ => return None,
        })
    }
}

/// One call of the engine.
struct Call {
    /// Its name in Rust.
    rust: String,
    /// Its name in JavaScript, and in C after a prefix.
    name: String,
    /// The lines of its doc comment, as the source has them after `///`.
    docs: Vec<String>,
    arguments: Vec<(String, Kind)>,
    result: Kind,
}

/// The engine's calls, in the order of the source.
pub struct Calls(Vec<Call>);

impl Calls {
    /// The calls in the engine's source, for the build script of a crate beside the engine's, which
    /// then runs again when the source changes.
    pub fn read() -> Self {
        println!("cargo::rerun-if-changed={SOURCE}");
        let source = fs::read_to_string(Path::new(SOURCE))
            .unwrap_or_else(|error| panic!("{SOURCE}: {error}"));
        Self::parse(&source)
    }

    /// The calls in `source`, the text of a Rust file.
    pub fn parse(source: &str) -> Self {
        let file = parse_file(source).unwrap_or_else(|error| panic!("{SOURCE}: {error}"));
        let calls: Vec<Call> = file
            .items
            .iter()
            .filter_map(|item| match item {
                Item::Fn(function) if matches!(function.vis, Visibility::Public(_)) => {
                    Some(call(function))
                }
                _ => None,
            })
            .collect();
        assert!(!calls.is_empty(), "{SOURCE} has no public function");
        Self(calls)
    }

    /// The Rust source of the WebAssembly exports, which wasm-bindgen reads. Each has its call's
    /// doc comment, which wasm-bindgen copies into the JavaScript.
    pub fn web(&self) -> String {
        let mut out = String::new();
        for call in &self.0 {
            for line in &call.docs {
                line_of(&mut out, &format!("///{line}"));
            }
            line_of(
                &mut out,
                &format!("#[wasm_bindgen(js_name = {})]", call.name),
            );
            let parameters: Vec<String> = call
                .arguments
                .iter()
                .map(|(name, kind)| format!("{name}: {}", kind.rust()))
                .collect();
            let result = match call.result {
                Kind::Nothing => String::new(),
                kind => format!(" -> {}", kind.rust()),
            };
            let passed: Vec<&str> = call
                .arguments
                .iter()
                .map(|(name, _)| name.as_str())
                .collect();
            line_of(
                &mut out,
                &format!(
                    "pub fn {0}({1}){2} {{\n    null3d_engine::{0}({3})\n}}",
                    call.rust,
                    parameters.join(", "),
                    result,
                    passed.join(", ")
                ),
            );
        }
        out
    }
}

fn line_of(out: &mut String, text: &str) {
    writeln!(out, "{text}").expect("a string takes any text");
}

/// `name`, a Rust name, in camel case.
fn camel_case(name: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for letter in name.chars() {
        if letter == '_' {
            upper = true;
        } else if upper {
            out.extend(letter.to_uppercase());
            upper = false;
        } else {
            out.push(letter);
        }
    }
    out
}

fn call(function: &ItemFn) -> Call {
    let signature = &function.sig;
    let rust = signature.ident.to_string();
    assert!(
        signature.asyncness.is_none()
            && signature.abi.is_none()
            && signature.generics.params.is_empty()
            && matches!(signature.safety, Safety::Default),
        "{rust}: a call is a plain function"
    );
    assert!(
        !function.attrs.iter().any(|a| a.path().is_ident("cfg")),
        "{rust}: every build has every call, so none has a condition"
    );
    let arguments = signature
        .inputs
        .iter()
        .map(|input| {
            let FnArg::Typed(input) = input else {
                panic!("{rust}: a call takes no self");
            };
            let Pat::Ident(name) = &*input.pat else {
                panic!("{rust}: an argument has a plain name");
            };
            let name = name.ident.to_string();
            let kind = Kind::of(&input.ty)
                .filter(|&kind| kind != Kind::Text)
                .unwrap_or_else(|| panic!("{rust}: no binding carries the argument {name}"));
            (name, kind)
        })
        .collect();
    let result = match &signature.output {
        ReturnType::Default => Kind::Nothing,
        ReturnType::Type(_, kind) => Kind::of(kind)
            .filter(|&kind| kind != Kind::Str && kind != Kind::Floats)
            .unwrap_or_else(|| panic!("{rust}: no binding carries the result")),
    };
    Call {
        name: camel_case(&rust),
        rust,
        docs: docs(&function.attrs),
        arguments,
        result,
    }
}

/// The lines of a doc comment.
fn docs(attributes: &[Attribute]) -> Vec<String> {
    attributes
        .iter()
        .filter(|attribute| attribute.path().is_ident("doc"))
        .filter_map(|attribute| match &attribute.meta {
            Meta::NameValue(doc) => match &doc.value {
                Expr::Lit(ExprLit {
                    lit: Lit::Str(text),
                    ..
                }) => Some(text.value()),
                _ => None,
            },
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_web_export_wraps_its_call_with_its_doc_comment() {
        let calls = Calls::parse(
            "/// Sets it.\n/// Twice.\npub fn set_it_now(at: u32, name: &str) -> u32 { 0 }\nfn helper() {}",
        );
        assert_eq!(
            calls.web(),
            "/// Sets it.\n/// Twice.\n#[wasm_bindgen(js_name = setItNow)]\n\
             pub fn set_it_now(at: u32, name: &str) -> u32 {\n    null3d_engine::set_it_now(at, name)\n}\n"
        );
    }

    #[test]
    #[should_panic(expected = "grow: no binding carries the argument size")]
    fn an_argument_of_another_type_stops_the_build() {
        Calls::parse("pub fn grow(size: usize) {}");
    }

    #[test]
    #[should_panic(expected = "list: no binding carries the result")]
    fn a_result_of_another_type_stops_the_build() {
        Calls::parse("pub fn list() -> Vec<u32> { Vec::new() }");
    }

    #[test]
    #[should_panic(expected = "only_here: every build has every call")]
    fn a_call_of_one_build_stops_the_build() {
        Calls::parse("#[cfg(unix)]\npub fn only_here() {}");
    }
}
