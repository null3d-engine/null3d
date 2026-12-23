//! The check of the builders' tables of GPU object ids: each kind of object has a table of its own,
//! and no two objects of one kind may share an id.

/// Objects of one kind that take ids in a row: what they are, the first id and their count.
pub(crate) type Run = (&'static str, u32, u32);

/// Fails when two of the runs of one kind of object share an id.
pub(crate) fn assert_apart(kind: &str, runs: &[Run]) {
    let mut runs = runs.to_vec();
    runs.sort_unstable_by_key(|&(_, first, _)| first);
    for pair in runs.windows(2) {
        let [(what, first, count), (next, next_first, _)] = pair else {
            unreachable!("a window holds two runs");
        };
        assert!(
            first + count <= *next_first,
            "two {kind}s share the id {next_first}: {what} from {first} for {count}, and {next}"
        );
    }
}
