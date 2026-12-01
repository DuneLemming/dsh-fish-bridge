use fish_core::{ClientError, Result};

/// Adapter boundary for platform encryption. Production uses Windows DPAPI only.
/// Test doubles belong in tests, never in a release fallback.
pub trait Cipher: Send + Sync {
    fn protect(&self, plaintext: &[u8]) -> Result<Vec<u8>>;
    fn unprotect(&self, ciphertext: &[u8]) -> Result<Vec<u8>>;
}

#[derive(Default)]
pub struct Dpapi;

#[cfg(not(windows))]
impl Cipher for Dpapi {
    fn protect(&self, _: &[u8]) -> Result<Vec<u8>> {
        Err(ClientError::new("ENCRYPTION_UNAVAILABLE"))
    }
    fn unprotect(&self, _: &[u8]) -> Result<Vec<u8>> {
        Err(ClientError::new("ENCRYPTION_UNAVAILABLE"))
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    use zeroize::Zeroize;

    // The OS allocates this buffer. Wipe it (especially unprotected master keys)
    // before LocalFree, including on early returns/unwinding.
    struct Output(CRYPT_INTEGER_BLOB);
    impl Drop for Output {
        fn drop(&mut self) {
            if !self.0.pbData.is_null() {
                unsafe {
                    std::slice::from_raw_parts_mut(self.0.pbData, self.0.cbData as usize).zeroize();
                    LocalFree(self.0.pbData.cast());
                }
            }
        }
    }

    fn transform(input: &[u8], protect: bool) -> Result<Vec<u8>> {
        let code = if protect {
            "ENCRYPTION_FAILED"
        } else {
            "DECRYPTION_FAILED"
        };
        let length = u32::try_from(input.len()).map_err(|_| ClientError::new(code))?;
        if length == 0 {
            return Err(ClientError::new(code));
        }
        let blob = CRYPT_INTEGER_BLOB {
            cbData: length,
            pbData: input.as_ptr() as *mut u8,
        };
        let mut output = Output(CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: null_mut(),
        });
        // No LOCAL_MACHINE flag: the Windows logon user owns this secret.
        // No entropy: also needed to open Electron's DPAPI-wrapped master key.
        let ok = unsafe {
            if protect {
                CryptProtectData(
                    &blob,
                    null(),
                    null(),
                    null(),
                    null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output.0,
                )
            } else {
                CryptUnprotectData(
                    &blob,
                    null_mut(),
                    null(),
                    null(),
                    null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output.0,
                )
            }
        };
        if ok == 0 || output.0.pbData.is_null() || output.0.cbData == 0 {
            return Err(ClientError::new(code));
        }
        Ok(
            unsafe { std::slice::from_raw_parts(output.0.pbData, output.0.cbData as usize) }
                .to_vec(),
        )
    }

    impl Cipher for Dpapi {
        fn protect(&self, plaintext: &[u8]) -> Result<Vec<u8>> {
            transform(plaintext, true)
        }
        fn unprotect(&self, ciphertext: &[u8]) -> Result<Vec<u8>> {
            transform(ciphertext, false)
        }
    }
}
