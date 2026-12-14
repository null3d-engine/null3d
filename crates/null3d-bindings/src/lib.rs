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

/// What each C function's name starts with.
const PREFIX: &str = "null3d_";

/// The line of the header's text that the functions replace.
const PLACE: &str = "@FUNCTIONS@\n";

/// The longest line of the header.
const WIDTH: usize = 100;

/// The modules that the bindings use for support code rather than calls. Each carries
/// `#[doc(hidden)]` in the engine's source, so the generator accepts it.
const SUPPORT_MODULES: [&str; 3] = ["constants", "heap", "host"];

/// Words that C or C++ keeps for itself, which the header gives a final underscore where an argument
/// has one as its name.
const KEPT_WORDS: [&str; 12] = [
    "char", "class", "default", "delete", "double", "float", "int", "long", "new", "register",
    "short", "template",
];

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

    /// The end of a Rust function's signature that returns it.
    fn returned(self) -> String {
        match self {
            Self::Nothing => String::new(),
            kind => format!(" -> {}", kind.rust()),
        }
    }

    /// The C type. Borrowed text and floats have a count beside their pointer.
    fn c(self) -> &'static str {
        match self {
            Self::Nothing => "void",
            Self::U32 => "uint32_t",
            Self::I32 => "int32_t",
            Self::F32 => "float",
            Self::F64 => "double",
            Self::Bool => "bool",
            Self::Str => "const char *",
            Self::Floats => "const float *",
            Self::Text => "Null3dText",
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
                other => {
                    check_hides_no_call(other);
                    None
                }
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
                    call.result.returned(),
                    passed.join(", ")
                ),
            );
        }
        out
    }

    /// The Rust source of the C functions, which `null3d-native` includes: each calls the engine
    /// and has its call's name after a prefix. The crate's `taken` reads an array, and its `given`
    /// keeps a returned text.
    pub fn native(&self) -> String {
        let mut out = String::new();
        for call in &self.0 {
            let mut parameters = Vec::new();
            let mut passed = Vec::new();
            let mut safety = "";
            for (name, kind) in &call.arguments {
                let value = match kind {
                    Kind::Str => "u8",
                    Kind::Floats => "f32",
                    number => {
                        parameters.push(format!("{name}: {}", number.rust()));
                        passed.push(name.clone());
                        continue;
                    }
                };
                safety = "unsafe ";
                parameters.push(format!("{name}: *const {value}, {name}_length: usize"));
                let taken = format!("unsafe {{ crate::taken({name}, {name}_length) }}");
                passed.push(match kind {
                    Kind::Str => format!("&String::from_utf8_lossy({taken})"),
                    _ => taken,
                });
            }
            let body = format!("null3d_engine::{}({})", call.rust, passed.join(", "));
            let (returned, body) = match call.result {
                Kind::Text => (
                    " -> crate::Text".to_owned(),
                    format!("crate::given({body})"),
                ),
                kind => (kind.returned(), body),
            };
            line_of(
                &mut out,
                &format!(
                    "#[unsafe(no_mangle)]\npub {safety}extern \"C\" fn {PREFIX}{}({}){returned} {{\n    \
                     {body}\n}}",
                    call.name,
                    parameters.join(", ")
                ),
            );
        }
        out
    }

    /// The C header: `text`, with the declarations of [`Self::native`]'s functions, and a macro that
    /// lists their names, in place of its line `@FUNCTIONS@`.
    pub fn header(&self, text: &str) -> String {
        let mut functions = String::new();
        for call in &self.0 {
            if !call.docs.is_empty() {
                line_of(&mut functions, "/**");
                for line in &call.docs {
                    let line = line.trim().replace("*/", "* /");
                    line_of(&mut functions, format!(" * {line}").trim_end());
                }
                line_of(&mut functions, " */");
            }
            let mut parameters = Vec::new();
            for (name, kind) in &call.arguments {
                let kept = if KEPT_WORDS.contains(&name.as_str()) {
                    "_"
                } else {
                    ""
                };
                let c = kind.c();
                let space = if c.ends_with('*') { "" } else { " " };
                parameters.push(format!("{c}{space}{name}{kept}"));
                if matches!(kind, Kind::Str | Kind::Floats) {
                    parameters.push(format!("size_t {name}_length"));
                }
            }
            if parameters.is_empty() {
                parameters.push("void".to_owned());
            }
            let start = format!("{} {PREFIX}{}(", call.result.c(), call.name);
            functions.push_str(&declaration(&start, &parameters));
        }
        functions.push_str(
            "/**\n * Every call of the engine, by its name in JavaScript: `X(name)` for each, whose C \
             function is\n * `null3d_` and the name. A binding makes its table from this list.\n \
             */\n#define NULL3D_FUNCTIONS(X)",
        );
        for call in &self.0 {
            functions.push_str(&format!(" \\\n\tX({})", call.name));
        }
        functions.push_str("\n\n");
        assert!(
            text.contains(PLACE),
            "the header's text has no line {PLACE}"
        );
        text.replace(PLACE, &functions)
    }
}

/// A declaration on one line, or with its parameters on lines of their own where it is too long.
fn declaration(start: &str, parameters: &[String]) -> String {
    let line = format!("{start}{});", parameters.join(", "));
    if line.len() <= WIDTH {
        return format!("{line}\n\n");
    }
    let mut out = start.to_owned();
    let mut width = WIDTH;
    for (k, parameter) in parameters.iter().enumerate() {
        let last = k + 1 == parameters.len();
        let piece = format!("{parameter}{}", if last { ");" } else { "," });
        // A tab counts as four columns.
        if width + 1 + piece.len() > WIDTH {
            out.push_str("\n\t");
            width = 4 + piece.len();
        } else {
            out.push(' ');
            width += 1 + piece.len();
        }
        out.push_str(&piece);
    }
    format!("{out}\n\n")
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

/// Stops the build on an item that could hold a public function where [`Calls::parse`] does not
/// look: a module written out in the file, a module in another file, a re-export, or a macro.
/// Only the named support modules, marked `#[doc(hidden)]`, are accepted without inspection.
fn check_hides_no_call(item: &Item) {
    match item {
        Item::Mod(module) => {
            if module.content.is_none() && matches!(module.vis, Visibility::Public(_)) {
                let support = SUPPORT_MODULES.iter().any(|name| module.ident == *name)
                    && is_hidden(&module.attrs);
                if support {
                    return;
                }
                panic!(
                    "{}: a public module in another file could hold a call that no binding has",
                    module.ident
                );
            }
            for item in module.content.iter().flat_map(|(_, items)| items) {
                if let Item::Fn(function) = item {
                    assert!(
                        !matches!(function.vis, Visibility::Public(_)),
                        "{}: a call stands at the top of the file, not in the module {}",
                        function.sig.ident,
                        module.ident
                    );
                }
                check_hides_no_call(item);
            }
        }
        Item::Use(re_export) => assert!(
            !matches!(re_export.vis, Visibility::Public(_)),
            "pub use: a public re-export could make a call that no binding has"
        ),
        Item::Macro(call) => assert!(
            call.mac.path.is_ident("thread_local"),
            "{}!: a macro could make a call that no binding has",
            call.mac
                .path
                .segments
                .last()
                .map_or(String::new(), |name| name.ident.to_string())
        ),
        _ => {}
    }
}

/// True when the item carries `#[doc(hidden)]`, the mark of support code that the bindings use.
fn is_hidden(attributes: &[Attribute]) -> bool {
    attributes.iter().any(|attribute| {
        attribute.path().is_ident("doc")
            && matches!(&attribute.meta, Meta::List(list) if list.tokens.to_string() == "hidden")
    })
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
    fn a_c_function_takes_text_as_a_pointer_and_a_count() {
        let calls = Calls::parse(
            "/// Names it.\npub fn name_it(class: u32, text: &str) -> String { String::new() }",
        );
        assert_eq!(
            calls.native(),
            "#[unsafe(no_mangle)]\npub unsafe extern \"C\" fn null3d_nameIt(class: u32, \
             text: *const u8, text_length: usize) -> crate::Text {\n    \
             crate::given(null3d_engine::name_it(class, \
             &String::from_utf8_lossy(unsafe { crate::taken(text, text_length) })))\n}\n"
        );
        let header = calls.header("@FUNCTIONS@\n");
        assert!(header.starts_with(
            "/**\n * Names it.\n */\nNull3dText null3d_nameIt(uint32_t class_, const char *text, \
             size_t text_length);\n"
        ));
        assert!(header.ends_with("#define NULL3D_FUNCTIONS(X) \\\n\tX(nameIt)\n\n"));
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

    #[test]
    #[should_panic(
        expected = "deep: a call stands at the top of the file, not in the module inner"
    )]
    fn a_public_function_in_a_module_stops_the_build() {
        Calls::parse("pub fn top() {}\nmod outer { mod inner { pub fn deep() {} } }");
    }

    #[test]
    #[should_panic(expected = "make_calls!: a macro could make a call that no binding has")]
    fn a_macro_at_the_top_of_the_file_stops_the_build() {
        Calls::parse("pub fn top() {}\nmake_calls!(1);");
    }

    #[test]
    #[should_panic(expected = "pub use: a public re-export could make a call that no binding has")]
    fn a_public_re_export_stops_the_build() {
        Calls::parse("pub fn top() {}\npub use extra::sneaky;");
    }

    #[test]
    #[should_panic(
        expected = "extra: a public module in another file could hold a call that no binding has"
    )]
    fn a_public_module_in_another_file_stops_the_build() {
        Calls::parse("pub fn top() {}\npub mod extra;");
    }

    #[test]
    fn a_private_re_export_or_module_does_not_stop_the_build() {
        let calls =
            Calls::parse("pub fn top() {}\nuse extra::sneaky;\nmod extra;\npub(crate) mod inner;");
        assert_eq!(calls.0.len(), 1);
        assert_eq!(calls.0[0].name, "top");
    }

    #[test]
    fn a_hidden_support_module_does_not_stop_the_build() {
        let calls = Calls::parse("pub fn top() {}\n#[doc(hidden)]\npub mod heap;");
        assert_eq!(calls.0.len(), 1);
        assert_eq!(calls.0[0].name, "top");
    }

    #[test]
    #[should_panic(
        expected = "support: a public module in another file could hold a call that no binding has"
    )]
    fn a_hidden_module_not_used_by_the_bindings_stops_the_build() {
        Calls::parse("pub fn top() {}\n#[doc(hidden)]\npub mod support;");
    }

    #[test]
    #[should_panic(
        expected = "sneaky: a call stands at the top of the file, not in the module support"
    )]
    fn a_public_function_in_a_hidden_inline_module_stops_the_build() {
        Calls::parse("pub fn top() {}\n#[doc(hidden)]\npub mod support { pub fn sneaky() {} }");
    }
}
