use sha2::{Digest, Sha256};

fn main() {
    // Bind installed shortcuts to this build's ICO without embedding a second copy.
    let icon = std::fs::read("icons/icon.ico").expect("run npm run icons");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!(
        "cargo:rustc-env=VAULT_ICON_SHA256={:x}",
        Sha256::digest(icon)
    );
    tauri_build::build()
}
