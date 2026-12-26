use std::env;
use std::fs;
use std::path::PathBuf;

fn generate_embedded_mods() {
    println!("cargo:rustc-check-cfg=cfg(workspace_mods)");
    let mobile = matches!(
        env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("android" | "ios")
    );
    if !mobile && tauri_build::is_dev() && env::var("PROFILE").as_deref() == Ok("debug") {
        // HMR reads the workspace directly. Don't restart Tauri on each change.
        println!("cargo:rustc-cfg=workspace_mods");
        return;
    }
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("../../../mods");
    println!("cargo:rerun-if-changed={}", root.display());
    let packages = lore_mods::OfficialMods::from_workspace(&root)
        .expect("请先运行 pnpm build:mods 并检查官方 Mod 产物");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(
        out.join("official-mods.json"),
        serde_json::to_vec(&packages).unwrap(),
    )
    .unwrap();
}

fn main() {
    println!("cargo:rustc-check-cfg=cfg(saf_spike)");
    println!("cargo:rerun-if-env-changed=LORE_SAF_SPIKE");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android")
        && env::var("PROFILE").as_deref() == Ok("debug")
        && env::var("LORE_SAF_SPIKE").as_deref() == Ok("1")
    {
        println!("cargo:rustc-cfg=saf_spike");
    }
    generate_embedded_mods();
    tauri_build::build();
}
