//! Conditional NTFS backend. A dropped uncommitted transaction rolls back the
//! name change, including a successfully staged replacement or deletion.
use super::*;
type Result<T> = std::result::Result<T, &'static str>;

pub(crate) fn staged_id(file: &File) -> Result<Id> {
    identify(file).map_err(|_| "target")
}

pub(crate) use super::revision;

pub(crate) fn commit(
    path: &Path,
    missing: &[std::path::PathBuf],
    old: Option<(&Id, i64)>,
    delete: bool,
    prepare: impl FnOnce(Option<&mut File>, Option<&mut File>) -> Result<()>,
    before_commit: impl FnOnce() -> Result<()>,
) -> Result<Option<Id>> {
    let batch = Batch::new()?;
    let next = batch.stage(path, missing, old, delete, prepare)?;
    before_commit()?;
    batch.finish()?;
    Ok(next)
}

// Git must publish its index, objects, branch and incoming files together.
pub(crate) struct Batch(OwnedHandle);
impl Batch {
    pub(crate) fn new() -> Result<Self> {
        // SAFETY: optional arguments are null. The handle is owned until commit.
        let raw = unsafe { CreateTransaction(null_mut(), null_mut(), 0, 0, 0, 0, null()) };
        if raw == INVALID_HANDLE_VALUE || raw.is_null() {
            return Err("unsupported");
        }
        let tx = unsafe { OwnedHandle::from_raw_handle(raw) };
        Ok(Self(tx))
    }
    pub(crate) fn finish(self) -> Result<()> {
        if unsafe { CommitTransaction(self.0.as_raw_handle()) } == 0 {
            return Err("commit");
        }
        Ok(())
    }
    pub(crate) fn stage(
        &self,
        path: &Path,
        missing: &[std::path::PathBuf],
        old: Option<(&Id, i64)>,
        delete: bool,
        prepare: impl FnOnce(Option<&mut File>, Option<&mut File>) -> Result<()>,
    ) -> Result<Option<Id>> {
        let tx = &self.0;
        // Create missing ancestors in the same transaction as the leaf. Do not
        // leave empty folders behind on an aborted transfer or adopt a racing one.
        for parent in missing {
            let name = wide(parent);
            // SAFETY: the null template and attributes are optional.
            if unsafe {
                CreateDirectoryTransactedW(null(), name.as_ptr(), null(), tx.as_raw_handle())
            } == 0
            {
                return Err("create-directory");
            }
        }
        let open = |name: &[u16], how| -> Result<File> {
            // SAFETY: NUL-terminated names, valid transaction and no extra buffers.
            let f = unsafe {
                CreateFileTransactedW(
                    name.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_READ,
                    null(),
                    how,
                    FILE_FLAG_OPEN_REPARSE_POINT,
                    null_mut(),
                    tx.as_raw_handle(),
                    null(),
                    null(),
                )
            };
            if f == INVALID_HANDLE_VALUE {
                return Err("locked");
            }
            Ok(unsafe { File::from_raw_handle(f) })
        };
        let dest = wide(path);
        let mut target = if let Some((id, rev)) = old {
            let f = open(&dest, OPEN_EXISTING)?;
            if identify(&f).map_err(|_| "target")? != *id || revision(&f)? != rev {
                return Err("stale");
            }
            Some(f)
        } else {
            if delete {
                return Err("missing-target");
            }
            None
        };
        let temp = wide(&path.with_file_name(format!(".omv-{}.tmp", uuid::Uuid::new_v4())));
        let mut output = if delete {
            None
        } else {
            Some(open(&temp, CREATE_NEW)?)
        };
        let next = output
            .as_ref()
            .map(identify)
            .transpose()
            .map_err(|_| "temp")?;
        prepare(target.as_mut(), output.as_mut())?;
        drop(output);
        drop(target);
        // SAFETY: both buffers and the transaction remain live through the call.
        let ok = unsafe {
            if delete {
                DeleteFileTransactedW(dest.as_ptr(), tx.as_raw_handle())
            } else {
                MoveFileTransactedW(
                    temp.as_ptr(),
                    dest.as_ptr(),
                    None,
                    null(),
                    if old.is_some() {
                        MOVEFILE_REPLACE_EXISTING
                    } else {
                        0
                    },
                    tx.as_raw_handle(),
                )
            }
        };
        if ok == 0 {
            return Err("commit");
        }
        Ok(next)
    }
}
