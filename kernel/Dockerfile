# The kernel's toolchain: the Emscripten of emscripten-version and the Rust of rust-toolchain.toml, both pinned.
# Built by scripts/kernel/container.sh from the folder kernel/; it holds no source of NuoCAD or of OCCT.
FROM emscripten/emsdk:7.0.0@sha256:6bd7aef93408b10bf7b36642cb7c91119b302f720b9ec2d20439f73cf07fe894

RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends ninja-build brotli \
 && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
ENV PATH="/opt/cargo/bin:${PATH}"
COPY rust-toolchain.toml /opt/toolchain/rust-toolchain.toml
RUN set -eu; \
    case "$(uname -m)" in \
      x86_64)  triple=x86_64-unknown-linux-gnu ;; \
      aarch64) triple=aarch64-unknown-linux-gnu ;; \
      *) echo "no rustup for $(uname -m)" >&2; exit 1 ;; \
    esac; \
    base="https://static.rust-lang.org/rustup/archive/1.29.4/$triple"; \
    cd /tmp; curl -fsSLO "$base/rustup-init"; curl -fsSLO "$base/rustup-init.sha256"; \
    sha256sum -c rustup-init.sha256; chmod +x rustup-init; \
    ./rustup-init -y --no-modify-path --default-toolchain none; rm rustup-init*; \
    cd /opt/toolchain && rustup toolchain install && rustc --version

# Emscripten builds its system libraries on first use. Making those the module links here keeps a build offline.
RUN set -eu; cd /tmp; echo 'int main(){try{throw 1;}catch(int){}}' > t.cpp; \
    for m in mimalloc emmalloc; do \
      em++ -O3 -fwasm-exceptions -msimd128 -sMALLOC=$m -sALLOW_MEMORY_GROWTH=1 -sFILESYSTEM=0 t.cpp -o t.mjs; \
      em++ -O3 -fwasm-exceptions -msimd128 -sMALLOC=$m -sALLOW_MEMORY_GROWTH=1 t.cpp -o t.mjs; \
    done; rm t.*; \
    chmod -R a+rwX /opt/cargo /emsdk/upstream/emscripten/cache
