use super::{Result, Secret};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_CANCELLED, ERROR_NOT_FOUND},
    Security::Credentials::*,
};
use zeroize::{Zeroize, Zeroizing};

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

// Only the test command accepts this transient input. Never serialize or debug it.
#[derive(serde::Deserialize)]
#[serde(from = "String")]
pub struct Input(Secret);

impl From<String> for Input {
    fn from(value: String) -> Self {
        Self(Secret::new(value))
    }
}

impl Input {
    pub(super) fn take(self) -> Result<Secret> {
        if self.0.trim().is_empty() || self.0.len() > 1024 || self.0.chars().any(char::is_control) {
            return Err("secret");
        }
        Ok(self.0)
    }
}

#[cfg(test)]
pub(super) fn prompt(owner: isize, account: &str, url: &str) -> Result<Secret> {
    prompt_for(owner, account, url, "Oh-My-Vditor · WebDAV")
}
pub(in crate::library) fn prompt_for(
    owner: isize,
    account: &str,
    url: &str,
    caption: &str,
) -> Result<Secret> {
    let title = wide(caption);
    let message = if caption.ends_with("· Joplin") {
        wide("仅在本机解密所选副本。请输入该副本的 Joplin 主密码，不会保存密码。")
    } else {
        wide(&format!(
            "仅向以下目录测试连接，确认地址后输入应用密码。\n{url}"
        ))
    };
    if message.len() > 1024 {
        return Err("invalid");
    }
    let mut user = wide(account);
    user.resize(514, 0);
    let mut password = Zeroizing::new(vec![0u16; 256]);
    let info = CREDUI_INFOW {
        cbSize: size_of::<CREDUI_INFOW>() as _,
        hwndParent: owner as _,
        pszCaptionText: title.as_ptr(),
        pszMessageText: message.as_ptr(),
        hbmBanner: null_mut(),
    };
    let target = wide(&format!("Oh-My-Vditor/Prompt/{}", uuid::Uuid::new_v4()));
    // Native prompts are used for Joplin. Windows must not persist a prompt.
    let code = unsafe {
        CredUIPromptForCredentialsW(
            &info,
            target.as_ptr(),
            null(),
            0,
            user.as_mut_ptr(),
            user.len() as _,
            password.as_mut_ptr(),
            password.len() as _,
            null_mut(),
            CREDUI_FLAGS_GENERIC_CREDENTIALS
                | CREDUI_FLAGS_KEEP_USERNAME
                | CREDUI_FLAGS_ALWAYS_SHOW_UI
                | CREDUI_FLAGS_DO_NOT_PERSIST,
        )
    };
    if code == ERROR_CANCELLED {
        return Err("cancelled");
    }
    if code != 0 {
        return Err("credentials");
    }
    if !user.starts_with(&wide(account)) {
        return Err("account");
    }
    let end = password.iter().position(|n| *n == 0).ok_or("credentials")?;
    if end == 0 {
        return Err("empty");
    }
    Ok(Zeroizing::new(
        String::from_utf16(&password[..end]).map_err(|_| "credentials")?,
    ))
}

pub(super) trait Store {
    fn write(&self, key: &str, value: &Secret) -> Result<()>;
    fn read(&self, key: &str) -> Result<Secret>;
    fn remove(&self, key: &str) -> Result<()>;
}
pub(super) struct Windows;
impl Store for Windows {
    fn write(&self, key: &str, value: &Secret) -> Result<()> {
        let mut target = wide(key);
        let mut user = wide(if key.starts_with("Oh-My-Vditor/S3/") {
            "S3"
        } else if key.starts_with("Oh-My-Vditor/Git/") {
            "Git"
        } else {
            "WebDAV"
        });
        let cred = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            UserName: user.as_mut_ptr(),
            CredentialBlobSize: value.len() as _,
            CredentialBlob: value.as_ptr().cast_mut(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        if unsafe { CredWriteW(&cred, 0) } == 0 {
            return Err("credentials");
        }
        Ok(())
    }
    fn read(&self, key: &str) -> Result<Secret> {
        let mut entry = null_mut();
        if unsafe { CredReadW(wide(key).as_ptr(), CRED_TYPE_GENERIC, 0, &mut entry) } == 0 {
            return Err("credentials");
        }
        // CredReadW owns both pointers until CredFree. Never expose the buffer in an error.
        unsafe {
            let cred = &*entry;
            let result = if cred.CredentialBlob.is_null() || cred.CredentialBlobSize == 0 {
                Err("credentials")
            } else {
                let bytes = std::slice::from_raw_parts_mut(
                    cred.CredentialBlob,
                    cred.CredentialBlobSize as usize,
                );
                let value = std::str::from_utf8(bytes)
                    .map(|s| Zeroizing::new(s.to_owned()))
                    .map_err(|_| "credentials");
                bytes.zeroize();
                value
            };
            CredFree(entry.cast());
            result
        }
    }
    fn remove(&self, key: &str) -> Result<()> {
        if unsafe { CredDeleteW(wide(key).as_ptr(), CRED_TYPE_GENERIC, 0) } == 0
            && unsafe { GetLastError() } != ERROR_NOT_FOUND
        {
            return Err("credentials");
        }
        Ok(())
    }
}

#[test]
fn inline_sync_credentials() {
    for invalid in ["", " ", "a\nb", "a\0b", "a\rb", &"a".repeat(1025)] {
        assert!(Input::from(invalid.to_owned()).take().is_err());
    }
    let fixture = " test+/=应用密码 ";
    assert!(Input::from(fixture.to_owned()).take().unwrap().as_str() == fixture);
    let status = r#"{"action":"status","secret":"fixture"}"#;
    assert!(serde_json::from_str::<super::Command>(status).is_err());
    assert!(serde_json::from_str::<super::git_settings::Command>(status).is_err());
    assert!(serde_json::from_str::<super::s3::settings::Command>(status).is_err());
}
