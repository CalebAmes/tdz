#!/bin/bash
# Development aid for machines WITHOUT tmux and without a package manager that can install it
# (the build sandbox TDZ is developed in). Builds "tmux-rs", a Rust port of tmux with the same
# command line, from crates.io, and puts it at ~/.local/bin/tmux so TDZ's tmux features can be
# exercised. On a normal machine install the real tmux instead (macOS: brew install tmux).
#
# Needs: cargo, cmake, a C compiler, and the ncurses/tinfo runtime libraries (no headers needed).
set -e
W=${TMPDIR:-/tmp}/tmuxtry
mkdir -p "$W/lib" "$W/ev/src" && cd "$W/ev"
# 1. libevent: the libevent-sys crate carries the sources and builds them with cmake. Its own build
#    script fails afterwards for an unrelated reason; the static library is all we want from it.
cat > Cargo.toml <<'EOF'
[package]
name = "ev"
version = "0.1.0"
edition = "2021"
[dependencies]
libevent-sys = { version = "*", features = ["bundled", "static"], default-features = false }
EOF
echo 'fn main(){}' > src/main.rs
cargo build --release || true
cp "$(find "$W/ev/target" -name libevent_core.a | head -1)" "$W/lib/"
# 2. "-lncurses" without the development package: a linker script naming the runtime libraries.
L=/usr/lib/x86_64-linux-gnu
printf 'INPUT(%s/libncursesw.so.6 %s/libtinfo.so.6)\n' "$L" "$L" > "$W/lib/libncurses.so"
# 3. tmux-rs itself.
RUSTFLAGS="-L native=$W/lib" cargo install tmux-rs --root "$W/cargo-root"
mkdir -p "$HOME/.local/bin"
cp "$W/cargo-root/bin/tmux-rs" "$HOME/.local/bin/tmux-rs"
ln -sf tmux-rs "$HOME/.local/bin/tmux"
"$HOME/.local/bin/tmux" -V
