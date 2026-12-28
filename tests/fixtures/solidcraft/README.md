# solidcraft design files

`bracket.sc` is a design file written by solidcraft itself (its command-line program at commit
`0b976da3bc2406ccde5b057f049805e1a13a8ab6`) from `bracket.script.json`, a command script of NuoCAD's own; nothing in it
comes from solidcraft's repository. `tests/solidcraft-import.test.ts` opens it and compares the bodies with the volumes
solidcraft measures (`--json-out`): Bracket 22994.690350851266 mm³, Block 495 mm³.

To write it again: `solidcraft-cli run bracket.script.json --save bracket.sc --json-out bracket.json`.
