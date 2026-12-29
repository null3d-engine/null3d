//! A vertex stage marks the material value of a mesh whose transform mirrors it, in the value's top
//! bit (`instance_material` in `lib/mesh.wgsl`). A function that indexes the material table with
//! the marked value reads two billion rows past the table's end: WebGPU then gives it some other
//! row, WebGL2 zeros, and only mirrored objects show it. So every function that reads a row takes
//! the row's index from `material_id`, and every fragment shader that asks for the mesh's side gets
//! a marked value. These tests read the rules out of the WGSL.

use std::path::Path;

/// Every WGSL file of the crate's shaders: its path and its text without comments.
fn shader_files() -> Vec<(String, String)> {
    let mut folders = vec![Path::new(env!("CARGO_MANIFEST_DIR")).join("wgsl")];
    let mut files = Vec::new();
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(&folder).expect("the shader folder") {
            let path = entry.expect("an entry").path();
            if path.is_dir() {
                folders.push(path);
            } else if path.extension().is_some_and(|e| e == "wgsl") {
                let text = std::fs::read_to_string(&path).expect("a shader file");
                let code = text.lines().map(|line| line.split("//").next().unwrap());
                let code = code.collect::<Vec<_>>().join("\n");
                files.push((path.display().to_string(), code));
            }
        }
    }
    files
}

/// The functions of a file, each from its name to the start of the next one.
fn functions(code: &str) -> impl Iterator<Item = &str> {
    code.split("\nfn ").skip(1)
}

/// The row that each read of the material table in `body` indexes: the text between the brackets
/// of `materials[..]`, or the last coordinate of a texel's place, whose name a `let` may give.
fn rows_read(body: &str) -> Vec<String> {
    let words = body.replace(char::is_whitespace, "");
    let mut rows: Vec<String> = words
        .split("materials[")
        .skip(1)
        .map(|rest| rest.split(']').next().unwrap().to_owned())
        .collect();
    for rest in words.split("textureLoad(materials,").skip(1) {
        let mut place = rest;
        if !rest.starts_with("vec2u(") {
            let name = rest.split([',', '+', ')']).next().unwrap();
            let named = format!("let{name}=");
            place = &words[words.find(&named).expect("the place's own let") + named.len()..];
        }
        // The place's second coordinate, up to the parenthesis that closes it.
        let mut depth = 0;
        let mut row = String::new();
        let mut second = false;
        for c in place["vec2u(".len()..].chars() {
            match c {
                '(' => depth += 1,
                ')' if depth == 0 => break,
                ')' => depth -= 1,
                ',' if depth == 0 => {
                    second = true;
                    continue;
                }
                _ => {}
            }
            if second {
                row.push(c);
            }
        }
        rows.push(row);
    }
    rows
}

#[test]
fn every_reader_of_a_material_row_takes_the_mark_off_first() {
    let mut readers = 0;
    let mut faults = Vec::new();
    for (path, code) in shader_files() {
        for function in functions(&code) {
            let name = function.split('(').next().unwrap();
            let words = function.replace(char::is_whitespace, "");
            // The table of the BRDF's integral sits past the rows' own texels, from row 0 on.
            let rows = rows_read(function)
                .into_iter()
                .filter(|row| row != "0u")
                .collect::<Vec<_>>();
            if rows.is_empty() {
                continue;
            }
            readers += 1;
            let masked = words.contains("letid=material_id(");
            // A custom material's values lie in rows of their own, after every material's row.
            let known = |row: &String| row == "id" || row == "textureDimensions(materials).y/2u+id";
            if !masked || !rows.iter().all(known) {
                faults.push(format!("{path}: {name} reads row {rows:?}"));
            }
        }
    }
    assert!(faults.is_empty(), "{faults:#?}");
    assert!(readers > 15, "the scan found only {readers} readers");
}

#[test]
fn a_shader_that_asks_for_the_meshs_side_carries_the_mark() {
    let mut carriers = 0;
    for (path, code) in shader_files() {
        if path.ends_with("lib/mesh.wgsl") || !code.contains("mesh_outside(") {
            continue;
        }
        let written: Vec<&str> = code
            .split("out.material = ")
            .skip(1)
            .map(|rest| rest.split(';').next().unwrap())
            .collect();
        assert!(!written.is_empty(), "{path}");
        for value in written {
            assert_eq!(value, "instance_material(found)", "{path}");
            carriers += 1;
        }
    }
    assert!(
        carriers >= 4,
        "the scan found only {carriers} vertex stages"
    );
}
