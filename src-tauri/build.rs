fn main() {
    // Dock icon on macOS dev is embedded at compile time. Cargo does not watch
    // these files unless the build script says so.
    let mut stamp = String::new();
    for name in [
        "icons/icon.png",
        "icons/icon.icns",
        "icons/icon.ico",
        "icons/32x32.png",
        "icons/128x128.png",
        "icons/128x128@2x.png",
    ] {
        println!("cargo:rerun-if-changed={name}");
        let bytes = std::fs::read(name).unwrap_or_default();
        stamp.push_str(&format!("{name}:{}:{:x};", bytes.len(), fnv1a(&bytes)));
    }
    println!("cargo:rustc-env=ICODER_ICON_STAMP={stamp}");
    tauri_build::build()
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}
