# Building NuoCAD's kernel module again, with a changed OpenCascade

This archive belongs to one file, `nuocad-kernel.wasm` with its `nuocad-kernel.js`, whose name is the hash in this folder's
name. The file has OpenCascade (OCCT) linked into it, which is licensed under the GNU Lesser General Public License 2.1 with
Open CASCADE's exception (`licenses/`). You may change the library and use the file with your change. Here is all that takes.

| | |
|---|---|
| `occt/` | OCCT's source, as its makers offer it. `licenses/sources.txt` says from where, with its SHA-256 |
| `kernel/occt/patches/` | What NuoCAD changes in it, one file a change |
| `kernel/`, `src/kernel/` | The source of NuoCAD's kernel and of what calls it from JavaScript, under the terms in `kernel/README.md` |
| `vendor/` | The Rust crates of others, each with its licence |
| `scripts/kernel/` | The build scripts |
| `TOOLCHAIN.txt` | The compilers it was built with. `kernel/Dockerfile` fetches the same ones |

You need Docker, and the network once, for the compilers' image. From this folder:

```
scripts/kernel/container.sh cargo run -p xtask -- occt      # compiles OCCT: 5 minutes on a fast machine, 25 on a slow one
scripts/kernel/dev.sh                                       # builds two modules: the one that ships into kernel/build/module
                                                            # and one for tests into kernel/build/module-tests.
                                                            # scripts/kernel/dev.sh release builds only the first.
```

To change OCCT, write the change as a patch against its source, with paths like `a/src/…` and `b/src/…`, and put it into
`kernel/occt/patches/` with a number after the others. They are applied in order, and both commands above then build with
yours. To use another OCCT, give its archive to both commands:
`NUOCAD_KERNEL_OCCT_SOURCE="<sha256> <url>" scripts/kernel/dev.sh`. A patch that does not fit ends the
build and is named; with `NUOCAD_KERNEL_LEAVE_OUT=1` it is left out instead.

The result takes the place of the two files you were given: it has the same functions. Its name is another, as it is made
from other sources; `scripts/kernel/module-id.sh` prints it.
