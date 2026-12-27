//! Keep the app commands and vault backend behind the same build switch.
use std::env;

pub fn configure() {
    println!("cargo:rustc-check-cfg=cfg(saf_spike)");
    println!("cargo:rerun-if-env-changed=LORE_SAF_SPIKE");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android")
        && env::var("PROFILE").as_deref() == Ok("debug")
        && env::var("LORE_SAF_SPIKE").as_deref() == Ok("1")
    {
        println!("cargo:rustc-cfg=saf_spike");
    }
}
