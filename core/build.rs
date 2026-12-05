fn main() {
    println!("cargo:rerun-if-changed=core-source");
    println!("cargo:rerun-if-changed=../template");
    println!("cargo:rerun-if-changed=../.git/HEAD");
    println!("cargo:rerun-if-changed=../.git/refs/heads");
    let commit = std::process::Command::new("git").args(["rev-parse", "HEAD"]).output().ok();
    let commit = commit.filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    println!("cargo:rustc-env=SWITCHBOARD_COMMIT={}", commit.unwrap_or_default());
}
