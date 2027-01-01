//! Pure comparison. File identity and endpoint revisions are preconditions,
//! not evidence that the contents have changed. A failed enumeration can
//! never be projected into an absent path.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Note,
    Attachment,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Content {
    pub kind: Kind,
    pub bytes: u64,
    pub sha256: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Checkpoint {
    Absent,
    Present(Content),
}
impl Checkpoint {
    pub fn content(&self) -> Option<&Content> {
        match self {
            Self::Absent => None,
            Self::Present(content) => Some(content),
        }
    }
}
pub type Baseline = BTreeMap<String, Checkpoint>;

/// A backend must finish enumeration and validate paths before handing off
/// its observations. Failed pages or unknown entries invalidate the whole set.
pub struct Inventory<'a>(BTreeMap<&'a str, &'a Content>);

impl<'a> Inventory<'a> {
    pub fn complete(
        rows: impl IntoIterator<Item = Result<(&'a str, &'a Content)>>,
    ) -> Result<Self> {
        let mut files = BTreeMap::new();
        for row in rows {
            let (path, content) = row?;
            if files.insert(path, content).is_some() {
                return Err("duplicate");
            }
        }
        Ok(Self(files))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Upload,
    Download,
    Align,
    Conflict,
    DeleteLocal,
    DeleteRemote,
}

// Content preconditions are part of the pure result. The caller separately
// pins directory/file identities and the endpoint version in the preview.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Expected {
    pub base: Option<Checkpoint>,
    pub local: Option<Content>,
    pub remote: Option<Content>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Step {
    pub expected: Expected,
    pub path: String,
    pub action: Action,
    pub reason: &'static str,
}
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Plan {
    pub steps: Vec<Step>,
    pub transfer_bytes: u64,
}

// None in the baseline means never observed; Absent is a verified tombstone.
// For a current side, Ok(None) is permitted only after complete enumeration.
type Observation<'a> = Result<Option<&'a Content>>;
fn decide(
    base: Option<&Checkpoint>,
    local: Observation<'_>,
    remote: Observation<'_>,
) -> Result<Option<(Action, &'static str)>> {
    use Action::*;
    let (l, r) = (local?, remote?);
    let common = base.and_then(Checkpoint::content);
    if l == r {
        return Ok(if base.is_some() && common == l {
            None
        } else if l.is_none() {
            Some((Align, "both_absent"))
        } else {
            Some((Align, "same_content"))
        });
    }
    let decision = match (common, l, r) {
        (None, Some(_), None) => (Upload, "added_local"),
        (None, None, Some(_)) => (Download, "added_remote"),
        (None, Some(_), Some(_)) => (Conflict, "concurrent_add"),
        (Some(c), Some(a), Some(_)) if c == a => (Download, "modified_remote"),
        (Some(c), Some(_), Some(b)) if c == b => (Upload, "modified_local"),
        (Some(_), Some(_), Some(_)) => (Conflict, "concurrent_edit"),
        (Some(c), None, Some(b)) if c == b => (DeleteRemote, "removed_local"),
        (Some(c), Some(a), None) if c == a => (DeleteLocal, "removed_remote"),
        (Some(_), None, Some(_)) => (Conflict, "removed_local_modified_remote"),
        (Some(_), Some(_), None) => (Conflict, "modified_local_removed_remote"),
        (_, None, None) => unreachable!("both absent handled above"),
    };
    Ok(Some(decision))
}

pub fn plan(
    base: &Baseline,
    local: Result<Inventory<'_>>,
    remote: Result<Inventory<'_>>,
) -> Result<Plan> {
    use Action::*;
    let local = local?.0;
    let remote = remote?.0;
    let paths = base
        .keys()
        .map(String::as_str)
        .chain(local.keys().copied())
        .chain(remote.keys().copied())
        .collect::<BTreeSet<_>>();
    let mut steps = Vec::new();
    let mut transfer_bytes = 0u64;
    for path in paths {
        let l = local.get(path).copied();
        let r = remote.get(path).copied();
        let Some((action, reason)) = decide(base.get(path), Ok(l), Ok(r))? else {
            continue;
        };
        let source = match action {
            Upload => l,
            Download => r,
            _ => None,
        };
        let order = match source {
            Some(content) => {
                transfer_bytes = transfer_bytes.checked_add(content.bytes).ok_or("size")?;
                if content.kind == Kind::Attachment {
                    0
                } else {
                    1
                }
            }
            None if matches!(action, DeleteLocal | DeleteRemote) => 3,
            None => 2,
        };
        steps.push((
            order,
            Step {
                expected: Expected {
                    base: base.get(path).cloned(),
                    local: l.cloned(),
                    remote: r.cloned(),
                },
                path: path.to_owned(),
                action,
                reason,
            },
        ));
    }
    // BTreeSet provides a deterministic path tie-breaker for the stable sort.
    steps.sort_by_key(|(order, _)| *order);
    Ok(Plan {
        steps: steps.into_iter().map(|(_, op)| op).collect(),
        transfer_bytes,
    })
}

impl Plan {
    pub fn items(&self) -> BTreeMap<&str, Action> {
        self.steps
            .iter()
            .map(|s| (s.path.as_str(), s.action))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;
    fn value(s: &str) -> Content {
        Content {
            kind: Kind::Note,
            bytes: 6,
            sha256: s.repeat(64),
        }
    }
    fn code(result: Option<(Action, &str)>) -> char {
        match result.map(|p| p.0) {
            None => '-',
            Some(Upload) => 'U',
            Some(Download) => 'D',
            Some(Align) => '=',
            Some(Conflict) => '!',
            Some(DeleteRemote) => 'R',
            Some(DeleteLocal) => 'L',
        }
    }
    #[test]
    fn independent_matrix_and_symmetry() {
        // Rows = local, columns = remote: absent, original, A, B.
        // U/D copy, L/R confirm removal on that side, = align, ! conflict.
        let cases = [
            (None, ["=DDD", "U=!!", "U!=!", "U!!="]),
            (Some(Checkpoint::Absent), ["-DDD", "U=!!", "U!=!", "U!!="]),
            (
                Some(Checkpoint::Present(value("0"))),
                ["=R!!", "L-DD", "!U=!", "!U!="],
            ),
        ];
        let values = [None, Some(value("0")), Some(value("a")), Some(value("b"))];
        let mut count = 0;
        for (base, table) in cases {
            for (i, l) in values.iter().enumerate() {
                for (j, r) in values.iter().enumerate() {
                    let result = decide(base.as_ref(), Ok(l.as_ref()), Ok(r.as_ref())).unwrap();
                    let actual = code(result);
                    assert_eq!(actual, table[i].as_bytes()[j] as char, "{base:?} {i} {j}");
                    let reverse = decide(base.as_ref(), Ok(r.as_ref()), Ok(l.as_ref())).unwrap();
                    assert_eq!(
                        code(reverse),
                        match actual {
                            'D' => 'U',
                            'U' => 'D',
                            'L' => 'R',
                            'R' => 'L',
                            v => v,
                        }
                    );
                    count += 1;
                }
                assert_eq!(
                    decide(base.as_ref(), Err("unknown"), Ok(l.as_ref())),
                    Err("unknown")
                );
                assert_eq!(
                    decide(base.as_ref(), Ok(l.as_ref()), Err("unknown")),
                    Err("unknown")
                );
            }
            assert_eq!(
                decide(base.as_ref(), Err("unknown"), Err("unknown")),
                Err("unknown")
            );
        }
        assert_eq!(count, 48);
    }
    #[test]
    fn kind_and_length_are_part_of_identity() {
        let old = value("a");
        let base = Checkpoint::Present(old.clone());
        for other in [
            Content {
                kind: Kind::Attachment,
                ..old.clone()
            },
            Content {
                bytes: 9,
                ..old.clone()
            },
        ] {
            assert_eq!(
                decide(Some(&base), Ok(Some(&other)), Ok(Some(&old))),
                Ok(Some((Upload, "modified_local")))
            );
        }
    }
}
