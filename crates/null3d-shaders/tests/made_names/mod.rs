//! A check of the names that the WebGL2 build numbers from the start of each function: `param`,
//! `local`, `loop_init` and `should_continue`, alone or with `_` and a number, and `_e` with a
//! number. The build gives each of them a new number, so two variables of one function could end up
//! with one name, or a variable could hide a name of the whole shader. Such a shader can still
//! compile and draw wrong, so this check reads the finished text.

use std::collections::HashSet;

/// The words that stand before a name without declaring it.
const NOT_TYPES: [&str; 3] = ["return", "else", "case"];

/// True for a name that the build numbers again.
fn is_made(name: &str) -> bool {
    let number = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    name.strip_prefix("_e").is_some_and(number)
        || ["param", "local", "loop_init", "should_continue"]
            .iter()
            .filter_map(|base| name.strip_prefix(base))
            .any(|rest| rest.is_empty() || rest.strip_prefix('_').is_some_and(number))
}

/// A name in GLSL text.
struct Word<'a> {
    text: &'a str,
    /// The type stands right before the name, so the name is declared here.
    declared: bool,
    /// A `.` stands right before the name, so it names a member.
    member: bool,
}

/// The names of `text`, in order. Numbers stay out.
fn words(text: &str) -> Vec<Word<'_>> {
    let is_word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    let bytes = text.as_bytes();
    let mut found: Vec<Word> = Vec::new();
    let mut end = 0;
    let mut at = 0;
    while at < bytes.len() {
        if !is_word(bytes[at]) {
            at += 1;
            continue;
        }
        let start = at;
        while at < bytes.len() && is_word(bytes[at]) {
            at += 1;
        }
        if bytes[start].is_ascii_digit() {
            continue;
        }
        let gap = &text[end..start];
        let after_word = !gap.is_empty() && gap.bytes().all(|byte| byte == b' ');
        found.push(Word {
            text: &text[start..at],
            declared: after_word
                && found
                    .last()
                    .is_some_and(|word| !NOT_TYPES.contains(&word.text)),
            member: start > 0 && bytes[start - 1] == b'.',
        });
        end = at;
    }
    found
}

/// The faults of the made names in one finished GLSL shader, as messages: a made name that a
/// function declares twice, one that hides a name of the whole shader, and one that a function
/// reads before any declaration of it.
pub fn made_name_clashes(source: &str) -> Vec<String> {
    // The shader writer starts each function at the start of a line and ends it with a `}` there.
    let mut functions: Vec<(&str, String)> = Vec::new();
    let mut outside: HashSet<&str> = HashSet::new();
    let mut in_struct = false;
    let mut in_function = false;
    for line in source.lines() {
        if in_function {
            let (_, text) = functions.last_mut().expect("the function under way");
            text.push_str(line);
            text.push('\n');
            in_function = line != "}";
        } else if in_struct {
            in_struct = !line.starts_with('}');
        } else if line.ends_with(") {") && !line.starts_with(' ') {
            let name = line[..line.find('(').expect("a parameter list")]
                .split(' ')
                .next_back()
                .expect("a function's name");
            outside.insert(name);
            functions.push((name, format!("{line}\n")));
            in_function = true;
        } else {
            in_struct = line.starts_with("struct ") && !line.contains('}');
            outside.extend(words(line).iter().map(|word| word.text));
        }
    }
    let mut clashes = Vec::new();
    for (function, text) in &functions {
        let mut declared: HashSet<&str> = HashSet::new();
        for word in words(text) {
            let name = word.text;
            if word.member || !is_made(name) {
                continue;
            }
            if word.declared {
                if outside.contains(name) {
                    clashes.push(format!("`{function}` hides the shader's own `{name}`"));
                }
                if !declared.insert(name) {
                    clashes.push(format!("`{function}` declares `{name}` twice"));
                }
            } else if !declared.contains(name) && !outside.contains(name) {
                clashes.push(format!(
                    "`{function}` reads `{name}`, which nothing declares"
                ));
            }
        }
    }
    clashes
}
