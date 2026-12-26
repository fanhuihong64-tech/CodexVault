use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use std::path::Path;

const DPAPI_PREFIX: &[u8] = b"DPAPI";
const V10_PREFIX: &[u8] = b"v10";

pub const ERR_UNAVAILABLE: &str = "系统安全存储当前不可用，无法加密保存凭证。";
pub const ERR_DECRYPT: &str = "无法解密本机凭证。系统密钥环境可能已变化，请重新添加该账户。";

#[cfg(windows)]
fn crypt_unprotect(blob: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: blob.len() as u32,
        pbData: blob.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &mut input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut output,
        )
    };
    if ok == 0 {
        return Err("DPAPI unprotect failed".into());
    }
    let out = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        LocalFree(output.pbData as *mut core::ffi::c_void);
    }
    Ok(out)
}

#[cfg(windows)]
fn crypt_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &mut input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut output,
        )
    };
    if ok == 0 {
        return Err("DPAPI protect failed".into());
    }
    let out = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        LocalFree(output.pbData as *mut core::ffi::c_void);
    }
    Ok(out)
}

#[cfg(not(windows))]
fn crypt_unprotect(_blob: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI is only available on Windows".into())
}

#[cfg(not(windows))]
fn crypt_protect(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI is only available on Windows".into())
}

/// Reads the Electron `Local State` os_crypt key:
/// base64("DPAPI" + DPAPI blob) -> CryptUnprotectData -> 32 byte AES key.
pub fn load_local_state_key(local_state_path: &Path) -> Result<[u8; 32], String> {
    let raw = std::fs::read_to_string(local_state_path).map_err(|_| ERR_UNAVAILABLE.to_string())?;
    let json: serde_json::Value = serde_json::from_str(&raw).map_err(|_| ERR_UNAVAILABLE.to_string())?;
    let encoded = json
        .get("os_crypt")
        .and_then(|v| v.get("encrypted_key"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| ERR_UNAVAILABLE.to_string())?;
    let decoded = B64.decode(encoded.trim()).map_err(|_| ERR_UNAVAILABLE.to_string())?;
    if !decoded.starts_with(DPAPI_PREFIX) || decoded.len() <= DPAPI_PREFIX.len() {
        return Err(ERR_UNAVAILABLE.to_string());
    }
    let plain = crypt_unprotect(&decoded[DPAPI_PREFIX.len()..]).map_err(|_| ERR_UNAVAILABLE.to_string())?;
    if plain.len() != 32 {
        return Err(ERR_UNAVAILABLE.to_string());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&plain);
    Ok(key)
}

pub fn encryption_available(data_dir: &Path) -> bool {
    load_local_state_key(&data_dir.join("Local State")).is_ok()
}

fn encrypt_with_key(key: &[u8; 32], plaintext: &str) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| ERR_UNAVAILABLE.to_string())?;
    let mut nonce = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext.as_bytes())
        .map_err(|_| ERR_UNAVAILABLE.to_string())?;
    let mut out = Vec::with_capacity(3 + 12 + ciphertext.len());
    out.extend_from_slice(V10_PREFIX);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(B64.encode(out))
}

fn decrypt_with_key(key: &[u8; 32], encoded: &str) -> Result<String, String> {
    let raw = B64.decode(encoded.trim()).map_err(|_| ERR_DECRYPT.to_string())?;
    if raw.len() < 3 + 12 + 16 || !raw.starts_with(V10_PREFIX) {
        return Err(ERR_DECRYPT.to_string());
    }
    let nonce = &raw[3..15];
    let body = &raw[15..];
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| ERR_DECRYPT.to_string())?;
    let plain = cipher
        .decrypt(Nonce::from_slice(nonce), body)
        .map_err(|_| ERR_DECRYPT.to_string())?;
    String::from_utf8(plain).map_err(|_| ERR_DECRYPT.to_string())
}

pub fn encrypt_text(data_dir: &Path, plaintext: &str) -> Result<String, String> {
    let key = load_local_state_key(&data_dir.join("Local State"))?;
    encrypt_with_key(&key, plaintext)
}

pub fn decrypt_text(data_dir: &Path, encoded: &str) -> Result<String, String> {
    if encoded.trim().is_empty() {
        return Err("凭证密文为空。".into());
    }
    let key = load_local_state_key(&data_dir.join("Local State"))?;
    decrypt_with_key(&key, encoded)
}

/// Creates a fresh `Local State` os_crypt key protected by Windows DPAPI.
pub fn ensure_local_state_key(data_dir: &Path) -> Result<bool, String> {
    let path = data_dir.join("Local State");
    if path.exists() {
        return Ok(load_local_state_key(&path).is_ok());
    }
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    let blob = crypt_protect(&key)?;
    let mut wrapped = Vec::with_capacity(DPAPI_PREFIX.len() + blob.len());
    wrapped.extend_from_slice(DPAPI_PREFIX);
    wrapped.extend_from_slice(&blob);
    let json = serde_json::json!({
        "os_crypt": { "encrypted_key": B64.encode(wrapped) }
    });
    std::fs::write(&path, serde_json::to_string_pretty(&json).unwrap_or_default()).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_with_raw_key() {
        let key = [7u8; 32];
        let enc = encrypt_with_key(&key, r#"{"accessToken":"abc"}"#).unwrap();
        let dec = decrypt_with_key(&key, &enc).unwrap();
        assert_eq!(dec, r#"{"accessToken":"abc"}"#);
        let wrong = [8u8; 32];
        assert!(decrypt_with_key(&wrong, &enc).is_err());
    }
}
