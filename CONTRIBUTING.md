# Contributing to NuoCAD

Thank you for wanting to help. Bug reports, recorded sessions that reproduce a problem, and pull
requests are welcome.

## Before your first pull request: the CLA

Every contributor agrees to the [Contributor License Agreement](CLA.md) (CLA) once, before their
first pull request is merged. Put this sentence in the pull request description, or in a comment
on it:

> I have read the NuoCAD Contributor License Agreement (CLA.md, version 1.0) and agree to it for
> this and all my future contributions to NuoCAD.

A pull request without it is not merged.

### Why there is a CLA

NuoCAD is published under the [Business Source License 1.1](LICENSE): free for internal use and for
making designs, with a paid commercial licence for building NuoCAD into a product or service that
is sold. Each version becomes open source under the Apache License 2.0 four years after it is
published.

The commercial licence only works if the maintainer can license all of NuoCAD's code, including
yours. Without an agreement you would keep sole rights in your code. It could then only be used
under the BSL, and a company that pays for a commercial licence would still not be allowed to use
your part.

### What the CLA does and does not do

- **You keep your copyright.** The CLA is a licence, not a transfer of ownership. You may use your
  own code anywhere else, under any terms.
- **The maintainer may license your contribution under any terms**: the BSL, the Apache License 2.0
  when a version changes over, other open source licences, and paid commercial licences.
- **It covers patents** your contribution would otherwise infringe, so users are protected.
- **You confirm the code is yours to give**: your own work, or material whose source and licence you
  name. If you write code as part of your job, your employer must allow the contribution. Ask at
  [erik@erikunger.com](mailto:erik@erikunger.com) for a corporate agreement.
- **You agree once.** The sentence covers all your future pull requests.

## Working on the code

[AGENTS.md](AGENTS.md) holds the project rules that people and coding agents both follow. The most
important ones:

- Run `bun install --frozen-lockfile` once, then `scripts/test.sh --all`: type check, unit tests,
  app build, doc checks and script fixtures. All must pass.
- A change lands with its test, and a new or changed command lands with a recorded session that
  uses it ([tests/sessions/README.md](tests/sessions/README.md)).
- Before planning a feature, read [docs/plans/README.md](docs/plans/README.md). The idea is often
  the next part of an existing plan.
- Code adapted from SolidCraft or any other project gets a row in [ATTRIBUTION.md](ATTRIBUTION.md)
  and the header comment described in the porting guide's
  [Legal section](docs/solidcraft-porting-guide.md#2-legal). Never copy assets from commercial CAD
  products.
