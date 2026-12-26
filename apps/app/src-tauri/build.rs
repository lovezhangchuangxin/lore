use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_files(root, &path, out);
        } else if path.is_file()
            && let Ok(rel) = path.strip_prefix(root)
        {
            let rel = rel
                .components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push((rel, path));
        }
    }
}

/// Embed bundled official Mods into the binary so mobile shells can sync them
/// into app data without a filesystem resource directory (ADR-0011).
fn generate_embedded_mods() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let root = manifest_dir.join("bundled-mods");
    println!("cargo:rerun-if-changed={}", root.display());

    let mut files = Vec::new();
    collect_files(&root, &root, &mut files);
    files.sort_by(|left, right| left.0.cmp(&right.0));

    let mut packages: Vec<(String, Vec<(String, PathBuf)>)> = Vec::new();
    for (rel, abs) in files {
        let Some((package, inside)) = rel.split_once('/') else {
            continue;
        };
        match packages.iter_mut().find(|(name, _)| name == package) {
            Some((_, entries)) => entries.push((inside.to_string(), abs)),
            None => packages.push((package.to_string(), vec![(inside.to_string(), abs)])),
        }
    }

    let mut generated = String::from(
        "pub const EMBEDDED_BUNDLED_MODS: &[lore_mods::EmbeddedModPackage<'static>] = &[\n",
    );
    for (package, entries) in packages {
        generated.push_str(&format!("    ({package:?}, &[\n"));
        for (inside, abs) in entries {
            println!("cargo:rerun-if-changed={}", abs.display());
            generated.push_str(&format!(
                "        ({inside:?}, include_bytes!({:?})),\n",
                abs.to_string_lossy()
            ));
        }
        generated.push_str("    ]),\n");
    }
    generated.push_str("];\n");

    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    fs::write(out_dir.join("embedded_mods.rs"), generated).unwrap();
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
