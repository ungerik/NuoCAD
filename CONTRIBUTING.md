# Contributing to NuoCAD

Thank you for wanting to help. Bug reports, recorded sessions that reproduce a problem, and pull
requests are welcome.

## Before your first pull request: the CLA

Every contributor agrees to the [Contributor License Agreement](CLA.md) (CLA) once, before their
first pull request is merged. Put this sentence in the pull request description, or in a comment
on it:

> I have read the NuoCAD Contributor License Agreement (CLA.md, version 1.1) and agree to it for
> this and all my future contributions to NuoCAD.

Each human contributor, including each human co-author, posts their own acceptance once. Before merging,
the maintainer checks the record for each contributor and saves new acceptances as described in
[section 7](CLA.md#7-how-to-agree). For material first submitted elsewhere, identify that earlier
submission in your acceptance. Reporting a bug alone requires no CLA.

### Why there is a CLA

The [Business Source License 1.1](LICENSE) allows personal use, internal use (including internal
tools and making designs) and non-production use (evaluation, testing and development) for free.
Offering NuoCAD to third parties outside your organization as part of a product or service — free
or paid — requires a commercial licence. Each version converts to Apache License 2.0 four years
after its first public distribution under the BSL.

The geometry kernel (`kernel/`, `src/kernel/client/`, `src/kernel/generated/`) is under the MIT licence or the Apache
License 2.0 instead ([LICENSE](LICENSE) says exactly what), and so are contributions to it.

The CLA lets the maintainer include your work in both the public and commercial versions of
NuoCAD. Third-party material remains subject to its own terms.

### What the CLA does and does not do

- **You keep your copyright.** The CLA is a licence, not a transfer of ownership. You may use your
  own code anywhere else, under any terms.
- **The maintainer may license your contribution under any terms**: the BSL, the Apache License 2.0
  when a version changes over, other open source licences, and paid commercial licences.
- **The patent grant** covers the claims you can license described in [section 3](CLA.md#3-patent-licence).
- **You must have authority to grant these rights.** Identify third-party sources, licences and notices.
  The maintainer checks compatibility before merging. Review AI-assisted work and verify your rights.
  If your employer has rights in the work, get permission. Ask at
  [erik@erikunger.com](mailto:erik@erikunger.com) or [unger.software](https://unger.software/) for a corporate agreement.
- **You agree once.** The sentence covers all your future pull requests.

## Working on the code

[AGENTS.md](AGENTS.md) holds the project rules that people and coding agents both follow. The most
important ones:

- Run `bun install --frozen-lockfile`, `scripts/kernel/sketch-file.sh`, and `scripts/kernel/fetch.sh`
  (or `scripts/kernel/dev.sh release` with Docker where no module of the checkout's sources is
  published) once and after any change to the kernel or solver sources, then `scripts/test.sh --all`:
  type check, unit tests, app and desktop builds, doc checks and script fixtures. All must pass. While
  working, `scripts/test.sh --affected` runs only the tests a change can affect; it does not replace
  `--all`.
- A change lands with its test, and a new or changed command lands with a recorded session that
  uses it ([tests/sessions/README.md](tests/sessions/README.md)).
- Before planning a feature, read [docs/plans/README.md](docs/plans/README.md). The idea is often
  the next part of an existing plan.
- Code adapted from SolidCraft or any other project gets a row in [ATTRIBUTION.md](ATTRIBUTION.md)
  and the header comment described in the porting guide's
  [Legal section](docs/solidcraft-porting-guide.md#2-legal). Never copy assets from commercial CAD
  products.
