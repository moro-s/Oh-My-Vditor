//! Interoperability with Joplin's Native V1 methods. All password derivation
//! and authenticated encryption use ring. No fallback to legacy methods.
use super::*;
use base64::prelude::*;
use ring::{
    aead, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use std::{fmt::Write, num::NonZeroU32};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Block {
    salt: String,
    iv: String,
    ct: String,
}

fn derive(password: &str, salt: &[u8], master: bool) -> R<aead::LessSafeKey> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA512,
        NonZeroU32::new(if master { 220000 } else { 3 }).unwrap(),
        salt,
        password.as_bytes(),
        bytes.as_mut(),
    );
    let key = aead::UnboundKey::new(&aead::AES_256_GCM, bytes.as_ref()).map_err(|_| BAD)?;
    Ok(aead::LessSafeKey::new(key))
}
fn open(password: &str, input: &str, master: bool) -> R<Zeroizing<Vec<u8>>> {
    let b: Block = serde_json::from_str(input).map_err(|_| BAD)?;
    let decode = |v| BASE64_STANDARD.decode(v).map_err(|_| BAD);
    let salt = decode(b.salt)?;
    let nonce = decode(b.iv)?;
    if salt.len() != 32 || nonce.len() != 12 {
        return Err(BAD);
    }
    let mut data = Zeroizing::new(decode(b.ct)?);
    let n = derive(password, &salt, master)?
        .open_in_place(
            aead::Nonce::try_assume_unique_for_key(&nonce).map_err(|_| BAD)?,
            aead::Aad::empty(),
            &mut data,
        )
        .map_err(|_| {
            if master {
                "主密码不正确或主密钥损坏"
            } else {
                BAD
            }
        })?
        .len();
    data.truncate(n);
    Ok(data)
}

pub(super) fn unlock(password: &str, content: &str) -> R<Zeroizing<String>> {
    let bytes = open(password, content, true)?;
    if bytes.len() != 256 {
        return Err(BAD);
    }
    let mut text = Zeroizing::new(String::with_capacity(512));
    for byte in bytes.iter() {
        write!(text, "{byte:02x}").unwrap();
    }
    Ok(text)
}

fn header(file: bool) -> &'static str {
    if file {
        "JED0100002209"
    } else {
        "JED010000220a"
    }
}
pub(super) fn decrypt(input: &[u8], file: bool, keys: &Keys) -> R<Zeroizing<Vec<u8>>> {
    let data = std::str::from_utf8(input).map_err(|_| BAD)?;
    let rest = data
        .strip_prefix(header(file))
        .ok_or("不支持此 Joplin 加密版本或方法")?;
    let key = keys
        .get(rest.get(..32).ok_or(BAD)?)
        .ok_or("缺少对象所需的主密钥")?;
    let mut cursor = &rest[32..];
    let mut out = Zeroizing::new(Vec::new());
    let mut blocks = 0;
    while !cursor.is_empty() {
        let n = usize::from_str_radix(cursor.get(..6).ok_or(BAD)?, 16).map_err(|_| BAD)?;
        blocks += 1;
        if !(1..=512 * 1024).contains(&n) || blocks > 4096 {
            return Err(BAD);
        }
        let plain = open(key, cursor.get(6..6 + n).ok_or(BAD)?, false)?;
        out.extend_from_slice(&plain);
        cursor = &cursor[6 + n..];
    }
    Ok(out)
}
pub(super) fn text(input: &str, keys: &Keys) -> R<String> {
    let data = decrypt(input.as_bytes(), false, keys)?;
    if data.len() % 2 != 0 {
        return Err(BAD);
    }
    let words = Zeroizing::new(
        data.as_chunks::<2>()
            .0
            .iter()
            .map(|p| u16::from_le_bytes([p[0], p[1]]))
            .collect::<Vec<_>>(),
    );
    String::from_utf16(&words).map_err(|_| BAD)
}
pub(super) fn encrypt(bytes: &[u8], file: bool, id: &str, key: &str) -> R<Vec<u8>> {
    let mut out = format!("{}{id}", header(file));
    let rng = SystemRandom::new();
    // Full non-final file chunks must be a multiple of three bytes for the
    // official client's base64 file writer.
    for part in bytes.chunks(if file { 98304 } else { 131072 }) {
        let mut salt = [0; 32];
        let mut iv = [0; 12];
        rng.fill(&mut salt).map_err(|_| BAD)?;
        rng.fill(&mut iv).map_err(|_| BAD)?;
        let mut data = Zeroizing::new(part.to_vec());
        derive(key, &salt, false)?
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(iv),
                aead::Aad::empty(),
                &mut *data,
            )
            .map_err(|_| BAD)?;
        let block = serde_json::to_string(&Block {
            salt: BASE64_STANDARD.encode(salt),
            iv: BASE64_STANDARD.encode(iv),
            ct: BASE64_STANDARD.encode(&*data),
        })
        .map_err(|_| BAD)?;
        write!(out, "{:06x}{block}", block.len()).unwrap();
    }
    Ok(out.into_bytes())
}
