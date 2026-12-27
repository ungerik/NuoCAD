# CAD landscape: approaches, tech stacks and AI capabilities

Researched: 2026-10-14. Companion to [design.md](design.md), which records the decisions; this
file records the field those decisions are made against.

Every version, release date, star count and licence below was read from primary sources on
2026-10-14: GitHub, npm, PyPI, vendor release notes and papers. Press coverage was used only
for corroboration. Vendors that compete with each other (Leo AI, MecAgent, TexoCAD) were used
only where a primary source agreed. Anything that could not be confirmed is listed under
**Not verified** rather than smoothed over.

**AI status labels**, used throughout:

| Label         | Meaning                                            |
|---------------|----------------------------------------------------|
| **Shipping**  | Generally available to paying or free users        |
| **Beta**      | Public beta, preview, early access, waitlist or unreleased main branch |
| **Announced** | Keynote, blog or demo; no public access found      |
| **Community** | Third-party add-on, not from the vendor            |
| **Research**  | Paper or research preview                          |

## Summary

1. **The thesis still holds, but the gap is narrower than it was in July.** No shipping system
   holds engineering knowledge as executable, assertion-checked units with selection criteria
   and negative knowledge. The closest systems store it differently:
   - **earthtojake/text-to-cad** (MIT, 20k★ in six months) keeps DFM rules in Markdown files
     with cited sources, and every finding needs measured evidence.
   - **Leo AI** retrieves cited text from standards, datasheets and the customer's PDM.
   - **bananaz** checks drawings against ASME/ISO and company checklists.
   - **Dassault** claims an "Industry World Model" behind LEO, but the claim is unverified.

   MUSE (May 2026) finds independently that LLMs "fail to reliably satisfy functional,
   manufacturing, and assembly requirements".
2. **Knowledge travels as agent skills, not as an app.** text-to-cad spread through Claude
   Code, Codex and Cursor, not through its own UI. No official marketplace lists any CAD
   skill. Only a handful of community packs carry reviewed numbers, and the bulk-generated
   ones contain verified errors that look plausible (section 6). That is the channel in NuoCAD's
   Distribution Plan (a thin `SKILL.md` plus MCP), and it now has competition.
3. **NuoCAD's exact runtime stack became crowded in 2026.** Five projects now overlap with
   it:
   - **PartMode** (AGPL, Aug 2026): browser, replicad, OCCT WASM, a hosted MCP with typed
     operations, and "persistent topology evidence".
   - **Chili3d's main branch** (AGPL): op-tracked IDs plus an in-app assistant.
   - **brepjs** (Apache-2.0): TypeScript over OCCT WASM, with a Claude Code skill, a
     verification CLI and MCP.
   - **FluidCAD** (MIT): JavaScript code-CAD with a bundled MCP server and skills.
   - **solidcraft** (Rust and wasm): see its own entry.

   P1's "the CAD runtime is table stakes" is now literally true.
4. **"Ask, don't guess" has external support.** Three findings back it:
   - BenchCAD: about 64% of nominally successful LLM edits silently corrupt unrelated
     features (the figure is not in the paper (abstract v1 and v2, full text v2) nor on benchcad.com, checked 2026-12-21; step B4 of `docs/plans/2026-12-21-benchcad-corpus.md` would measure the rate itself; it is postponed since 2026-12-22).
   - FreeCAD still has about 50 open toponaming issues two years after ElementMap.
   - Chili3d falls back to geometric matching when an ID is lost.

   brepjs's typed `ambiguous`/`not-found` results are the nearest thing to NuoCAD's orphan
   row. **Nobody has the suspect row**: a reference that resolves but has moved beyond
   tolerance.
5. **Every vendor ships a help chatbot. Few ship real agent access.** Fusion has two
   official MCP servers plus a cloud Compute MCP in beta. Onshape has an official
   FeatureScript MCP in early access. Everything else is community-built. Direct
   text-to-B-rep ships only in CATIA (SaaS); Autodesk's neural CAD is still a demo.
6. **design.md has gone stale on its most important dependency.** replicad is at 1.1.0 and
   moved to OCCT 8 in 1.0.0 (2026-08-14); design.md pins 0.23.1 as current. See *What this
   means for NuoCAD*.

## At a glance

| Package                               | Category                    | Kernel                     | Licence                     | Best AI status                                     |
|---------------------------------------|-----------------------------|----------------------------|-----------------------------|----------------------------------------------------|
| Onshape                               | Commercial, cloud           | Parasolid                  | Proprietary                 | Shipping help chat; Beta official FeatureScript MCP |
| Autodesk Fusion                       | Commercial, desktop + cloud | ShapeManager (ACIS fork)   | Proprietary                 | Shipping Assistant agent and 2 official MCP servers; Beta Compute MCP |
| SOLIDWORKS                            | Commercial, desktop         | Parasolid                  | Proprietary                 | Shipping AURA/LEO companions (token-metered)       |
| CATIA                                 | Commercial, 3DEXPERIENCE    | CGM                        | Proprietary                 | Shipping (SaaS) generative features from multimodal input |
| Siemens Designcenter (NX), Solid Edge | Commercial, desktop         | Parasolid                  | Proprietary                 | Shipping help copilots; Announced PhysicsAI Generate |
| PTC Creo                              | Commercial, desktop         | Granite                    | Proprietary                 | Shipping help chat, generative design; Beta model-aware Assist |
| Shapr3D                               | Commercial, desktop + iPad  | Parasolid                  | Proprietary                 | Rendering only                                     |
| Plasticity                            | Commercial, desktop         | Parasolid                  | Proprietary                 | None                                               |
| FreeCAD                               | Open-source app             | OCCT                       | LGPL-2.1                    | Community MCP (freecad-mcp, 2.9k★)                 |
| SolveSpace                            | Open-source app             | Its own NURBS              | GPL-3.0                     | None                                               |
| Dune 3D                               | Open-source app             | OCCT + SolveSpace solver   | GPL-3.0                     | None; LLM pull requests refused                    |
| Chili3d                               | Open-source, browser        | OCCT WASM                  | AGPL-3.0                    | Beta in-app assistant (unreleased main); MCP       |
| PartMode                              | Open-source, browser        | OCCT WASM via replicad     | AGPL-3.0                    | Hosted MCP with typed operations                   |
| FluidCAD                              | Open-source JS CAD          | opencascade.js             | MIT                         | Bundled MCP and skills                             |
| solidcraft                            | Open-source, desktop + wasm | truck + its own ops        | MIT OR Apache-2.0           | Shipping MCP and skills                            |
| next.BREP.io                          | App + kernel                | Its own (Rust)             | MIT + copyright assignment  | Headless MCP                                       |
| OCCT                                  | Kernel                      | —                          | LGPL-2.1 + exception        | —                                                  |
| truck                                 | Kernel (Rust)               | —                          | Apache-2.0                  | —                                                  |
| Fornjot                               | Kernel (Rust)               | —                          | 0BSD                        | Shut down 2026-06-19                               |
| OpenSCAD                              | Code-CAD                    | CSG to mesh (Manifold)     | GPL-2.0                     | Beta AI chat dock (nightlies)                      |
| CadQuery                              | Code-CAD, Python            | OCCT 7.9                   | Apache-2.0                  | Default research target                            |
| build123d                             | Code-CAD, Python            | OCCT 8.0.1                 | Apache-2.0                  | `llms.txt`; Community MCP                          |
| replicad                              | Code-CAD, TypeScript        | OCCT 8 WASM                | MIT (+ LGPL WASM)           | None                                               |
| brepjs                                | Code-CAD, TypeScript        | occt-wasm or brepkit       | Apache-2.0 (brepkit AGPL)   | Shipping skill, verification CLI, MCP              |
| JSCAD                                 | Code-CAD, JS                | Mesh CSG                   | MIT                         | None                                               |
| Manifold                              | Mesh boolean library        | —                          | Apache-2.0                  | None                                               |
| CascadeStudio                         | Browser IDE                 | OCCT WASM                  | MIT                         | Agent API in the page                              |
| Zoo                                   | AI-native, cloud            | Its own GPU B-rep (closed) | MIT app; engine proprietary | Shipping Zookeeper agent and official MCP          |
| text-to-cad (earthtojake)             | Agent skills pack           | build123d / OCCT 7.9       | MIT                         | Shipping skills and MCP, including DFM             |
| Leo AI                                | Copilot over host CAD + PDM | Host CAD                   | Proprietary                 | Shipping cited Q&A, part search; early assembly generation |
| Adam / CADAM                          | Text to OpenSCAD; copilot   | OpenSCAD WASM / host CAD   | GPL-3.0 (CADAM)             | Shipping (CADAM); Beta (Copilot)                   |
| Backflip                              | Scan/drawing to CAD         | Host CAD or STEP           | Proprietary                 | Shipping                                           |
| Spectral Labs SGS-1                   | Image to B-rep              | Undisclosed                | Proprietary                 | Research preview                                   |
| MecAgent                              | Agent driving host CAD      | Host CAD                   | Proprietary                 | Shipping (V2)                                      |
| CoLab AutoReview                      | Design review               | —                          | Proprietary                 | Beta                                               |
| bananaz                               | DFM and standards checks    | Host CAD                   | Proprietary                 | Shipping (launched 2025-10)                        |
| nTop                                  | Implicit modeling           | Its own (implicit)         | Proprietary                 | Announced copilot                                  |
| Autodesk neural CAD                   | Foundation model to B-rep   | —                          | Proprietary                 | Announced                                          |

## Approaches to the hard problems

### Topological naming: eleven answers

This is the problem P8 exists for, so it gets its own comparison. The useful axis is not
"solved or unsolved". It is **what happens when a reference breaks**.

| Approach                                           | Who                                                | When the reference breaks                          |
|----------------------------------------------------|----------------------------------------------------|----------------------------------------------------|
| Lineage names from kernel history, automatic       | FreeCAD ElementMap (1.0), solidcraft, build123d `Select.NEW` (0.12) | FreeCAD can misbind silently (about 50 open toponaming issues). solidcraft reports a lost attachment and requires explicit repair; a geometric fallback is marked "unverified" |
| Op ids + queries, deterministic IDs                | Onshape FeatureScript                              | The query is re-evaluated; the feature errors if nothing matches |
| Tracked IDs + geometric fallback                   | Chili3d (main)                                     | Matches by geometric fingerprint; warns in the console only |
| Semantic role + geometric hint, with confidence    | brepjs `shapeRef`                                  | Typed result: `exact`, `geometric-fallback`, `not-found`, `ambiguous`, `deleted`; "never silently returns the wrong entity" |
| Remap table keyed by (source entity, copy)         | SolveSpace                                         | Constraints point at sketch entities, not B-rep faces, so most breaks never arise |
| Author-written tags                                | Zoo KCL (`tag = $name`)                            | The author's responsibility                        |
| Selectors re-run on every build                    | CadQuery, build123d, replicad finders              | Silently selects whatever matches now              |
| Face/edge index                                    | Dune 3D                                            | Breaks (issue #98, open since 2024-05)             |
| Repair dialogs                                     | SOLIDWORKS What's Wrong, Creo resolve mode         | The user repairs                                   |
| Nothing to reference                               | OpenSCAD, JSCAD                                    | Not applicable, which is also why there are no edge fillets |
| Op-minted `(stepId, index, role)`; orphan or suspect → ask | **NuoCAD**                                         | Asks; the suspect tier is unique to NuoCAD         |

Two precedents bear directly on SPINE:
- **build123d 0.12 (2026-09-18).** `Select.NEW`/`LAST` now "come from the kernel's own
  history of the operation rather than a before/after comparison". That is OCCT's
  Generated/Modified history used to mint IDs, which is what NuoCAD's op handlers must do.
- **OCCT 8.0's BRepGraph.** A graph form of topology with typed node and reference IDs and
  history tracking. It may make carrying op-minted IDs through operations cheaper.

### Where engineering knowledge lives

| Where                                              | Who                                                | Can an engineer read it, disagree, fork it?        |
|----------------------------------------------------|----------------------------------------------------|----------------------------------------------------|
| Model weights                                      | Hestus, Autodesk neural CAD, Backflip, Spectral, DFM-Redesign (research) | No                                                 |
| Vendor models + undisclosed rules                  | Dassault LEO/MARIE ("Industry World Model"), Siemens PhysicsAI | No                                                 |
| Retrieval corpus + customer PDM                    | Leo AI (1M+ sources, cited answers)                | Can read the citation; cannot change the reasoning |
| Review history                                     | CoLab (8 years of expert annotations)              | No                                                 |
| Rule checklists                                    | bananaz (ASME/ISO + company checklists)            | Partly, if the checklists are the customer's own   |
| Human-readable rule files with cited sources       | text-to-cad DFM skill                              | **Yes**, but there is no selection, negative knowledge covers evidence only, and the checks are not persistent |
| Skill files + snippets built in CI + go/no-go checks | n3r/AgentCAD, K-Dense `lab-hardware-cad`           | **Yes**; the tests prove the snippets run, not that the values are right |
| Distilled parameterised skills with verification rules | ArtisanCAD (research, from CATIA macro logs)       | Partly                                             |
| Prose + assertions + requirements, replayed with the design | **NuoCAD**                                         | Yes, by P2                                         |

### How AI drives the CAD: seven patterns

1. **Help/docs chatbot.** Onshape AI Advisor, Creo Advise, Siemens Designcenter Copilot,
   Solid Edge Design Copilot, SOLIDWORKS AURA. Every incumbent has one; it is a commodity.
2. **A copilot inside the host CAD that writes native features.** Fusion Assistant,
   SOLIDWORKS LEO, Creo Assist/Automate, Adam Copilot, MecAgent, Leo AI.
3. **Text → code → CAD.** The model writes a program and the kernel runs it. Examples: Zoo
   (KCL), Onshape's FeatureScript MCP (PTC calls it "text-to-code-to-CAD", explicitly not
   text-to-geometry), CADAM (OpenSCAD), text-to-cad (build123d), brepjs, and almost all
   research (CadQuery).
4. **MCP over a typed command API.** solidcraft (`execute` and `batch` over 344 commands),
   Fusion Compute MCP (one `execute` over about 7,000 TypeScript-API endpoints), PartMode
   (typed operations), FreeCAD MCP (runs Python).
5. **A foundation model emits B-rep directly.** CATIA generative experiences (Shipping on
   SaaS), Spectral SGS-1 (preview), Autodesk neural CAD (Announced), TG-Diff (Research).
6. **Reverse engineering, or recovering history.** Backflip (scan/drawing → feature tree),
   Fusion AutoTimeline, SOLIDWORKS "Intent to CAD", MecAgent STEP → SLDPRT. Zoo's
   proprietary-to-KCL converter is deterministic, with no ML.
7. **Review and checking.** CoLab AutoReview, bananaz, Onshape Drawing Checker (Announced),
   the text-to-cad DFM skill.

NuoCAD is pattern 3 for geometry, with an MCP contract in the spirit of pattern 4. What
NuoCAD adds sits above all seven: a knowledge layer that chooses *which* part to build, and
an intent log that makes edits auditable.

### Verification

| Level                                              | Who                                                |
|----------------------------------------------------|----------------------------------------------------|
| Visual only (renders, VLM questions)               | CADCodeVerify, DFM-Redesign, most demos            |
| Self-check against the input (input is the oracle) | Backflip                                           |
| Measurement tools the agent may call               | Zoo MCP (mass, volume, distance, face info), solidcraft `measure`, build123d-mcp |
| Pass/fail CLI on declared dimensions               | brepjs verify CLI (exits non-zero unless valid and every declared dimension is in tolerance) |
| Evidence-backed findings                           | text-to-cad DFM ("no findings is not a blanket manufacturability approval") |
| Deterministic engineering checks                   | bananaz tolerance stack-ups; Physics-in-the-Loop (research) |
| Reference suites against analytic and FreeCAD values | solidcraft oracle (81 cases), HF CADGenBench (STEP-graded) |
| Assertions + tier 0-1 evaluations on every replay, export gated | **NuoCAD**                                         |

ModelRift (2026-09-12, Claude Opus 5) put it bluntly: renders "caught nothing that
mattered", and numeric assertions caught far more. That is P6, measured.

## 1. Commercial parametric CAD

### Onshape (PTC)

Cloud-native browser CAD with built-in PDM.

- **Approach:**
  - History-based on Parasolid, with the D-Cubed constraint solver.
  - Topological naming uses hierarchical op ids plus queries. Code says
    `qCreatedBy(id + "extrude1", EntityType.FACE)` instead of holding an entity, and stored
    references use *deterministic* IDs derived from the creating op id plus disambiguation.
  - `evaluateQuery` returns transient IDs that are not stable across rebuilds.
- **Stack:**
  - Web, iOS and Android clients.
  - FeatureScript, the same language the built-in features are written in, plus a REST API.
  - Free plan: public, non-commercial. Standard is about $1,500 per user per year.
- **AI:**
  - **Shipping:** AI Advisor, a docs chatbot with citations (2025-10-14; on iOS since
    2026-10-09). PTC says it has no access to user data.
  - **Beta:** the official FeatureScript MCP server (2026-08-13, through Onshape Labs). An AI
    client writes FeatureScript, inserts it, runs it and refines it.
  - **Beta:** AI Quick Render, and ML that transfers drawing annotations between variants.
  - **Announced:** agents for design analysis and edits, Drawing Checker, AI search,
    FeatureScript autocomplete.
  - **Community:** several MCP servers over REST, e.g. altendky/onshape-mcp.
  - No DFM or material-selection knowledge found.
- **For NuoCAD:**
  - The closest architectural precedent for op-minted IDs and query-based references.
  - The MCP server's "generate reusable code, not one-off geometry" matches NuoCAD's
    runnable examples.
  - It has no curated engineering knowledge.
- **Sources:**
  - [FeatureScript modeling](https://cad.onshape.com/FsDoc/modeling.html)
  - [AI Advisor live](https://www.engineering.com/ai-advisor-is-now-live-in-onshape/) (2025-10-14)
  - [FeatureScript MCP launch](https://www.tradingview.com/news/prnewswire:c8916cf60d183:0-ptc-advances-leadership-in-ai-driven-design-with-launch-of-onshape-featurescript-mcp-server/) (2026-08-13)
  - [Onshape Labs](https://www.barchart.com/story/news/3272535/ptc-introduces-onshape-labs-to-accelerate-ai-inside-the-product-development-process) (2026-07-14)
  - [Onshape AI blog](https://www.onshape.com/en/blog/ai-artificial-intelligence-cloud-native-cad-pdm-platform) (2026-03-19)

### Autodesk Fusion

Cloud-connected desktop CAD/CAM/CAE/electronics.

- **Approach:**
  - ShapeManager kernel (an ACIS fork).
  - Timeline history plus a direct mode with no history.
  - The internal naming scheme is not publicly documented.
- **Stack:**
  - Windows and macOS.
  - Python and C++ add-in API, plus a cloud TypeScript Automation API (public beta since
    2025-02).
  - Free Personal Use tier (non-commercial).
- **AI:**
  - **Shipping:**
    - AutoConstrain, which fully constrains a sketch automatically.
    - Generative design (topology optimisation with manufacturing-method constraints), a
      long-standing paid extension.
    - AI rendering.
    - **Autodesk Assistant**, generally available from AU 2026 (Sept 15-17). It is a
      feature-level agent with "prompt-to-API" access, not just a chatbot. Since 2026-10-06
      its actions consume Flex tokens.
    - **Two official MCP servers** (Apr 2026). Fusion MCP runs locally and executes
      modelling commands; Fusion Data MCP runs remotely for data management. Anthropic
      shipped a Claude connector for Fusion on 2026-04-28.
  - **Beta:**
    - **Fusion Compute MCP** (about Sept 2026). It runs Fusion sessions in the cloud and
      exposes about 7,000 TypeScript-API endpoints behind one `execute` tool. Limits: 2
      concurrent sessions, 1-hour maximum. Requires a licence and a Team hub.
    - AutoTimeline, which rebuilds imported dumb solids into editable feature trees.
  - **Announced:**
    - AutoAssemble, System Modeler, a standalone next-generation Assistant (2027).
    - **Neural CAD** (AU 2025): foundation models generating editable B-rep. No public
      access found. At AU 2026 Autodesk relabelled AutoConstrain, AutoTimeline and
      AutoAssemble as "neural CAD" features.
  - **Research:** Project Bernini (AU 2024) produced meshes and was superseded.
- **For NuoCAD:**
  - The main incumbent competitor for "Claude drives CAD over MCP".
  - One `execute` tool over a typed API is a data point for open question 1.
  - AutoTimeline fixes a problem NuoCAD's log avoids by construction.
- **Sources:**
  - [Fusion MCP servers](https://www.engineering.com/autodesk-announces-fusion-mcp-servers-and-more-ai-updates/) (Apr 2026)
  - [AU 2026 Assistant](https://www.engineering.com/au-2026-autodesks-ai-assistant-is-evolving/) (2026-09-15)
  - [Fusion Compute MCP](https://blog.championxperience.com/autodesk-fusion-compute-mcp-ai-cad-manufacturing/) (2026-09-21)
  - [DEVELOP3D](https://develop3d.com/cad/autodesk-latest-ai-for-fusion-inventor/) (2026-09-15)
  - [neural CAD](https://www.digitalengineering247.com/article/autodesk-to-release-3d-generative-ai-foundation-models-for-autodesk-fusion-forma) (2025-09-18)

### SOLIDWORKS and 3DEXPERIENCE

The dominant mid-market desktop CAD, now tied to the 3DEXPERIENCE cloud.

- **Approach:**
  - History-based feature tree on Parasolid and D-Cubed.
  - A broken reference surfaces in What's Wrong for the user to repair.
  - xDesign, the browser sibling, runs on CGM.
- **Stack:**
  - Windows.
  - VBA, C# and C++ COM API.
  - 3DEXPERIENCE SOLIDWORKS for Makers costs $48 a year.
- **AI:**
  - **Shipping, local, no tokens:** command predictor, sketch-relation repair, selection
    accelerators.
  - **Shipping:** three AI companions on Mistral models, running in Dassault's cloud and
    metered with Blue Tokens:
    - **AURA**: a docs chatbot with citations.
    - **LEO**: generally available in 2026x FD03 (2026-07-22). It automates drawings,
      suppresses modelled threads on fasteners, writes assembly instructions, generates
      VBA macros, selects in natural language, and runs "Intent to CAD" (STEP/IGES →
      features). Several LEO skills are Early Access and "may produce inconsistent
      results".
    - **MARIE**: materials and regulations. "Not currently available to SOLIDWORKS Design
      users."
  - **Announced (3DEXPERIENCE World, Feb 2026):** sketch-to-parametric, prompt-triggered
    surrogate FEA, and text/speech-to-CAD "6-12 months out".
  - **Community:** MCP servers only.
- **For NuoCAD:**
  - LEO's "skills" show where incumbents put knowledge: inside the tool, token-metered,
    not inspectable.
  - The repair-on-break UX is prior art for asking the user.
- **Sources:**
  - [2026x FD03](https://blogs.solidworks.com/products/solidworks/whats-new-in-solidworks-2026x-fd03-design-and-modeling/) (2026-07-22)
  - [10 AI tools in 2026](https://www.engineering.com/10-ai-tools-coming-to-solidworks-in-2026/) (Feb 2026)
  - [3DEXPERIENCE World recap](http://blogs.solidworks.com/products/solidworks/recapping-day-one-at-3dexperience-world-2026) (2026-02-02)

### CATIA

Dassault's high-end CAD for aerospace and automotive, on the CGM kernel.

- **AI:**
  - **Shipping on 3DEXPERIENCE SaaS only** (R2026x FD03, 2026-07-28): AURA, LEO and MARIE.
  - **Shipping:** "Generative Experiences" create solid features and parts from multimodal
    input (text, documents, drawings, scans), and assemblies through predicted mechanical
    interfaces.
  - LEO claims "physics-based checks" and an "Industry World Model" that keeps output
    manufacturable. These are vendor claims, not independently verified.
- **For NuoCAD:**
  - The boldest incumbent claim to encoded manufacturing knowledge.
  - It is the one to test against the foam-core negative case.
- **Sources:** [CATIA R2026x FD03](https://blog.3ds.com/brands/catia/industrial-ai-catia-r2026x-fd03/) (2026-07-28)

### Siemens Designcenter (NX) and Solid Edge

NX was renamed **Designcenter** in June 2026; its cloud edition is Designcenter X.

- **Approach:**
  - Parasolid and D-Cubed. Siemens owns both, and supplies them to most of this list.
  - Hybrid modeling: history plus **synchronous technology**, which edits faces directly
    and infers constraints from the geometry.
- **Stack:**
  - NX Open APIs in C++, .NET, Java and Python.
  - Solid Edge Community Edition is free. Its files cannot be opened in commercial Solid
    Edge, and drawings are watermarked.
- **AI:**
  - **Shipping:**
    - NX: command prediction (since 2019), topology optimisation, PMI prediction.
    - Designcenter Copilot (June 2026), help and guidance only.
    - Solid Edge 2026: AI mate inference, automatic 2D drawings, a support chatbot.
  - **Announced (Realize LIVE 2026):** Simcenter PhysicsAI Generate (due December 2026).
    It builds editable parametric concept parts from requirements and assembly context.
  - **Community:** MCP servers only.
- **For NuoCAD:**
  - Synchronous technology is the opposite philosophy to an intent log.
  - It is still worth noting as a recovery path when a replay fails.
- **Sources:**
  - [Designcenter June 2026](https://blogs.sw.siemens.com/designcenter/designcenter-is-for-everyone-june-2026-release/) (2026-06-23)
  - [Realize LIVE 2026](https://develop3d.com/cad/siemens-realize-live-2026/) (Sept 2026)
  - [Solid Edge 2026](https://www.engineering.com/siemens-launches-solid-edge-2026-with-ai-design-copilot/) (2025-10-28)

### PTC Creo

High-end desktop parametric CAD on the Granite kernel. Creo+ is the SaaS-licensed variant.

- **Stack:**
  - Windows.
  - Toolkit (C/C++), J-Link (Java) and Web.Link (JS) APIs.
- **AI:**
  - **Shipping:**
    - Generative design. Creo 13 adds assembly-level and multiphysics optimisation.
    - "Advise", a help chatbot.
  - **Beta:** "Assist" reads the active model and selection, read-only. General
    availability is expected late autumn 2026.
  - **Closed beta:** "Automate", Assist's execution layer. The user accepts or rejects each
    change, and AI-modified models can be flagged.
  - **Community:** CREOSON MCP, experimental.
- **For NuoCAD:** Accept/reject per change, plus flagging models the AI touched, is prior art
  for ask-don't-guess and for the `intent` record.
- **Sources:**
  - [Creo 13 AI Assistant](https://www.engineering.com/ptc-adds-ai-assistant-in-creo-13-and-creo-13-3/) (2026-06)
  - [Creo AI roadmap](https://develop3d.com/cad/creo-ai-ptc-advances-its-roadmap/) (2026-08-06)
  - [Creo AI tiers](https://support.ptc.com/help/creo/creo_ai/usascii/ai_assistant/faq_accessing_tiers.html)

### Shapr3D and Plasticity

- **Shapr3D:**
  - Touch- and pencil-first CAD on Parasolid and D-Cubed, for iPad, Mac, Windows and Vision
    Pro.
  - AI only for rendering, and no public scripting API.
  - Latest release 26.180 (2026-10-12).
  - It is the UX benchmark for approachable precision CAD in a direct-manipulation tool;
    relevant to P13.
- **Plasticity:**
  - Direct NURBS modeling for artists, on Parasolid (it switched from C3D).
  - No history, no AI, no scripting API.
  - It shows that an indie developer can licence Parasolid, which is relevant if OCCT ever
    becomes the limit.
- **Sources:**
  - [Shapr3D announcements](https://discourse.shapr3d.com/c/whats-new/announcements/6)
  - [Siemens Shapr3D case study](https://resources.sw.siemens.com/en-US/case-study-shapr3d)
  - [Plasticity what's new](https://doc.plasticity.xyz/whats-new)

## 2. Open-source CAD applications and kernels

| Package    | Latest release       | Stars  | Licence              | Status                               |
|------------|----------------------|--------|----------------------|--------------------------------------|
| FreeCAD    | 1.1.4 (2026-09-28)   | 34,284 | LGPL-2.1             | 26.3rc1 out 2026-10-08               |
| SolveSpace | v3.2 (2026-03-27)    | 4,196  | GPL-3.0              | 3.3 in preparation                   |
| Chili3d    | 0.7.1 (2026-09-19)   | 4,908  | AGPL-3.0             | Very active, one maintainer          |
| Dune 3D    | v1.4.0 (2026-01-28)  | 2,109  | GPL-3.0              | Active, one developer                |
| solidcraft | v0.10.0 (2026-10-14) | 2,087  | MIT OR Apache-2.0    | Repo created 2026-10-07              |
| truck      | crates 2024-09-20    | 1,628  | Apache-2.0           | Master active, no release since 2024 |
| OCCT       | V8.0.1 (2026-07-30)  | 3,010  | LGPL-2.1 + exception | 8.0.0 final 2026-05-07               |
| Fornjot    | v0.49.0 (2024-03-21) | 2,554  | 0BSD                 | Shut down 2026-06-19, archived       |

### FreeCAD

General-purpose desktop parametric CAD.

- **Approach:**
  - OCCT B-rep, with a document-object graph that is recomputed when things change.
  - Realthunder's ElementMap/MappedName naming merged for 1.0 (2024-11-19). The "Topic:
    Toponaming" label still has **50 open** and 105 closed issues today.
  - Sketches are solved by PlaneGCS.
  - The Assembly workbench runs on OndselSolver, now a FreeCAD-owned fork (last commit
    2026-09-19). The original Ondsel repo was archived 2025-01-21. 1.1 adds joint
    simulation and BOM extraction.
- **Stack:**
  - C++, Python 3.11, Qt/PySide, Coin3D.
  - Desktop on Windows, macOS and Linux.
  - An unofficial browser port (magik6k/freecad-web, July 2026) was built by Claude Code in
    about 4 days. It is about 96 MB compressed and needs Chromium 137+ for JSPI.
- **Versioning:** FreeCAD has moved to calendar versions (YY.N), three releases a year. 1.1.4
  is the last 1.1.x and fixes two security holes triggered by malicious FCStd files.
- **AI:**
  - **Nothing official.** The 2026-06-29 AI policy governs contributions only.
  - **Community:**
    - neka-nat/freecad-mcp (MIT, 2.9k★, PyPI 0.1.27 on 2026-10-13): run Python, inspect
      documents, take screenshots, run FEM. Not in the official Addon Manager index.
    - ghbalf/freecad-ai (LGPL, 562★, alpha): an in-app chat workbench with 50 tools.
    - CREATeNG/freecad-mcp-bridge: the only MCP add-on that is in the Addon Manager index.
- **Ondsel**, the commercial layer on FreeCAD, closed on 2024-10-30. It "failed to find
  commercial adoption to justify a venture-capitalized startup". Its useful parts (the
  solver and the Assembly workbench) live on inside FreeCAD.
- **For NuoCAD:**
  - "FreeCAD plus Claude over MCP" is the default setup NuoCAD will be compared to.
  - About 50 open toponaming bugs, two years after the fix, support asking rather than
    guessing.
  - Ondsel is a warning about commercial layers on open CAD.
- **Sources:**
  - [releases](https://github.com/FreeCAD/FreeCAD/releases)
  - [versioning](https://blog.freecad.org/2026/06/26/new-freecad-versioning-scheme-and-development-cycle/) (2026-06-26)
  - [AI policy](https://blog.freecad.org/2026/06/29/ai-policy-update/) (2026-06-29)
  - [freecad-mcp](https://github.com/neka-nat/freecad-mcp)
  - [Ondsel goodbye](https://www.ondsel.com/blog/goodbye/) (2024-10-30)

### solidcraft

Pure-Rust parametric CAD for desktop, web and MCP
([tangency-labs/solidcraft](https://github.com/tangency-labs/solidcraft)).

- **Approach:**
  - B-rep on **truck** 0.6, with patched copies of truck-shapeops, -meshalgo and -stepio
    in the repo. Fillets, chamfers, shell, sew/heal and the tessellator are its own code.
  - Its own sketch solver: Gauss-Newton/LM with a constructive pre-pass.
  - Topological naming uses lineage names composed from exact kernel history, e.g.
    `F5:side:l1`, `F4:top@F6.2` for pattern copies, and `F2:top#[...]` for split faces.
    A lost source requires explicit repair, and a geometric fallback is marked
    "unverified".
  - A feature timeline with 63 feature kinds; undo is a stack of document snapshots.
  - Document format `solidcraft/19`. Format 1 covered every design up to 2026-10-08, so 18
    bumps happened in under a week.
- **Stack:**
  - About 257k lines of Rust in 13 crates.
  - egui 0.36 and wgpu 30. The same app compiles to wasm (WebGPU, with a WebGL2 fallback).
  - Its own STEP reader; IGES, 3MF, STL, OBJ, DXF, SVG and URDF.
  - Binaries for Windows, macOS, Linux and FreeBSD.
- **AI:**
  - **Shipping:** a hand-written MCP server. It exposes `list_commands`, `execute`,
    `batch` (which rolls back on the first failure and names the failing step),
    `inspect_design`, `measure`, `screenshot`, `export`, `undo` and `redo`.
  - **Shipping:** three agent skills (modeling, editing, checking). They are workflow
    skills: plan the part as numbers, verify with `measure`, avoid known traps.
  - **Shipping:** a JSON-lines control channel that drives the live desktop app.
- **How it was built:**
  - CONTRIBUTING says "much of SolidCraft so far was written by AI coding agents (Claude)
    working in parallel".
  - 44 of the latest 50 commits carry a Claude Opus 5.5 co-author trailer.
  - PR numbers are past #1037 within a week, and agents merge their own PRs on green CI.
  - Its agent rules forbid even *reading* OCCT, FreeCAD, planegcs or SolveSpace source.
- **For NuoCAD:**
  - The commodity runtime, built in a week. It is a readable MIT/Apache reference for
    lineage naming (open question 5).
  - Its MCP surface is a tested answer to open question 1.
  - Ideas worth taking: the oracle suite (analytic values, or FreeCAD run as a separate
    program), crash reports that bundle `design + replay.json` as the regression test, and
    the action matrix.
  - It has no domain knowledge, no intent and no requirements.

### Chili3d

Browser CAD in TypeScript, Three.js and OCCT 8.0.1 WASM.

- **Approach:**
  - Released versions (≤ 0.7.1) do direct modeling with transactional undo.
  - **Unreleased main** (since 2026-08-29) adds `@chili3d/parametric`: a feature list with
    "tracked shape operations" that carry stable sub-shape IDs through OCCT history and
    combine IDs when a boolean merges faces.
  - When an ID is lost, main **falls back to a geometric fingerprint** and logs a
    "stable-id loss" warning to the console.
  - The sketch solver, `garlic`, is a **proprietary** WASM binary ("All rights reserved")
    inside the AGPL repo.
- **AI:**
  - **Beta (main only):** `@chili3d/ai`, an in-app assistant. Users bring their own
    Anthropic or OpenAI key, and it has a skills registry and an `askUser` tool.
  - **Community, semi-official:** an MCP server with headless and live modes
    (`xiangechen/chili3d-mcp`).
- **For NuoCAD:**
  - The most direct competitor on stack: browser, TypeScript, OCCT WASM, AI, op-tracked IDs.
  - The difference that matters is that it guesses by geometry where NuoCAD asks.
  - AGPL plus a proprietary solver: ideas only, as design.md already decided.
- **Sources:**
  - [chili3d](https://github.com/xiangechen/chili3d)
  - [chili3d-mcp](https://github.com/xiangechen/chili3d-mcp)

### SolveSpace and Dune 3D

- **SolveSpace:**
  - Its own NURBS kernel, with no fillets.
  - History is an ordered list of "groups". Constraints point at sketch entities, not B-rep
    faces, and a remap table keyed by (source entity, copy number) keeps handles stable
    (`Group::Remap`).
  - It is the closest open-source precedent for op-minted IDs.
  - v3.2 (2026-03-27) was the first release since 2022. It added an Emscripten web build
    and Python solver bindings (`slvs`).
  - The maintainers use Claude Code. The 3.3 changelog credits "Claude Fable 5" for NURBS
    boolean fixes, which is evidence that agents can fix kernel bugs.
  - GPL-3.0 rules out libslvs even as WASM.
- **Dune 3D:**
  - OCCT, plus SolveSpace's solver vendored and patched; aimed at 3D-printed enclosures.
  - **Topological naming is not solved.** Fillets reference edges by index and break when an
    upstream sketch changes (issue #98, open since 2024-05).
  - LLM-generated pull requests are refused (since 2026-09-29). GPL-3.0.
  - It is the OCCT fillet-reference failure NuoCAD's op IDs exist to prevent.
- **Sources:**
  - [solvespace](https://github.com/solvespace/solvespace)
  - [slvs on PyPI](https://pypi.org/project/slvs)
  - [dune3d](https://github.com/dune3d/dune3d)

### Kernels: OCCT, truck, Fornjot

*Note 2026-12-27:* three things moved after this survey, and [rust-kernel-research.md](rust-kernel-research.md)
has them. solidcraft replaced truck with solidcore, a Rust port of NVIDIA's SMLib. OCCT's vendor published
CascadeGeometryLight, the interface of a C API over a new kernel, and announced CascadeWorkspace, a CAD workspace
with AI agents. And OCCT's own documentation advises against keeping BRepGraph ids as durable identifiers. Since
then a third party has published a direct Rust port of OCCT, and a public benchmark compares B-rep kernels.

- **OCCT 8.0.0** (2026-05-07):
  - More than 500 changes since 7.9.
  - C++17 minimum, and a reorganised source tree.
  - `Standard_Failure` now inherits from `std::exception`, and `Raise()` is removed.
  - **BRepGraph** (typed topology IDs with history), `GeomFill_Gordon` surfaces, many fillet
    and boolean crash fixes.
  - **8.0.1** (2026-07-30) makes fillets thread-safe and reports booleans 17-20% faster "in
    native and WebAssembly builds".
  - Licence unchanged: LGPL-2.1 plus the OCCT exception.
- **truck:**
  - The only permissively licensed (Apache-2.0) pure-Rust B-rep kernel with booleans.
  - No crates.io release since 2024-09, but master is active: blend-surface fillets
    (June), B-spline least squares (July).
  - Its `truck-js` wasm bindings are not published.
  - solidcraft shows it can carry a full CAD with enough patching. It is the licence-clean
    fallback worth watching.
- **Fornjot** (0BSD, Rust) shut down on 2026-06-19.
  - The author's reasons: it needed another 2-3 years, he had "sold a dream", he avoided
    prototyping, and the scope blurred from a code-CAD app into a generic kernel.
  - It confirms design.md's "do not write a kernel".
- **Sources:**
  - [OCCT releases](https://github.com/Open-Cascade-SAS/OCCT/releases)
  - [OCCT 8.0 plan](https://dev.opencascade.org/content/occt-800-planned-q1-2026-performance-stability-and-support-services) (2025-12-15)
  - [truck](https://github.com/ricosjp/truck)
  - [Shutting down Fornjot](https://www.fornjot.app/blog/shutting-down-fornjot/) (2026-06-19)

### New in 2025-2026

- **PartMode** (BOMWiki/partmode; AGPL-3.0, 514★, created 2026-08-06):
  - Browser CAD on OCCT WASM, **replicad** and three.js.
  - Constrained sketches, feature history, assemblies and drawings.
  - Agents use typed, permissioned operations against the same document as humans, through
    a hosted MCP with "revision-safe commits" and "persistent topology evidence".
  - It is NuoCAD's stack and runtime pitch almost exactly, without a knowledge layer.
    **Watch it closely.** AGPL, so ideas only.
- **FluidCAD** (MIT, 626★, created 2026-02-25):
  - JavaScript parametric CAD where mouse edits and code edit the same JS file.
  - Uses opencascade.js, ships an MCP server (`npx fluidcad mcp`) and installable skills.
  - It is P13(c), "two writers to one document", built over a source file instead of a log.
  - MIT, so its code is reusable.
- **next.BREP.io** (Autodrop3d):
  - Its own Rust B-rep kernel. History-based, with mechanical and electronics design in one
    document.
  - A headless MCP server (`brep-mcp`), JSON feature history and "persistent face/edge
    names".
  - The licence looks like MIT but requires copyright assignment of modifications, so it is
    not OSI-approved.
- **Also seen:**
  - QymCAD: desktop OCCT CAD; AGPL.
  - vcad: Rust/WASM B-rep; Apache-2.0, 435★.
  - Aetheris: AGPL.
  - cadorange: MIT TypeScript agent runtime on OCCT, created 2026-10-09.
  - cadrum: Rust with static OCCT; MIT.

## 3. Code-CAD libraries and languages

| Package           | Latest release                               | Stars | Licence                     |
|-------------------|----------------------------------------------|-------|-----------------------------|
| OpenSCAD          | 2021.01 stable; `2026.10-TEST3` (2026-10-04) | 10.4k | GPL-2.0 (+ CGAL exception)  |
| CadQuery          | v2.8.0 (2026-06-20)                          | 5.9k  | Apache-2.0                  |
| build123d         | v0.13.0 (2026-09-21)                         | 3.4k  | Apache-2.0                  |
| JSCAD             | 2.13.0 (2026-02-22); v3 alpha                | 3.3k  | MIT                         |
| Manifold          | v3.5.4 (2026-09-25)                          | 2.35k | Apache-2.0                  |
| CascadeStudio     | no releases; last commit 2026-06-16          | 1.5k  | MIT (OCCT LGPL)             |
| Zoo Design Studio | v1.5.0 (2026-10-07)                          | 1.3k  | MIT app; engine proprietary |
| replicad          | 1.1.0 (2026-09-04)                           | 701   | MIT (OCCT WASM LGPL-2.1)    |
| brepjs            | 20.5.0 (2026-10-11)                          | 118   | Apache-2.0 (brepkit AGPL)   |

In every code-CAD tool **the code is the history**, so parametric replay is free. What
differs is how geometry is referenced, and whether there is a B-rep to reference at all.

The whole ecosystem moved to OCCT 8 in 2026: replicad 1.0, build123d 0.13, occt-wasm and
CascadeStudio v2.

### replicad (NuoCAD's runtime)

- **Approach:**
  - TypeScript over a custom OpenCascade.js build.
  - Geometry is referenced with `EdgeFinder`/`FaceFinder` predicates; there is no persistent
    naming.
- **Recent releases:**
  - **1.0.0 (2026-08-14)** "Migrate Replicad to OCCT v8 bindings", with a compatibility
    layer.
  - **1.1.0 (2026-09-04)** adds `split` and `cutPlane`, and a separate "shape functions"
    entry point.
  - `replicad-opencascadejs` is LGPL-2.1-only, with separate single- and multi-threaded
    WASM exports.
  - `replicad-cli` (Node) evaluates models and exports STL, STEP, JSON or an SVG
    projection.
- **AI:** None official; no MCP server found.
- **Maturity:** Effectively one maintainer.
- **For NuoCAD:**
  - `replicad-cli` is a ready-made headless evaluator.
  - `cutPlane`/`split` bear on GATE-SECTION. Check whether either returns the section wire
    NuoCAD needs before reaching for raw `BRepAlgoAPI_Section`.
  - See *What this means for NuoCAD* for the version drift.
- **Sources:**
  - [replicad](https://github.com/sgenoud/replicad)
  - npm `replicad`

### brepjs

TypeScript B-rep with a "verify loop for AI agents". design.md calls it the "50%-there
project".

- **Approach:**
  - Code is the history, plus a React-like "families" layer driven by props.
  - Kernels:
    - **occt-wasm** (default): OCCT 8.0.1, about 4.5 MB brotli. LGPL-2.1, and the WASM file
      can be swapped.
    - **brepkit**: Rust, "not yet ready for production", and **AGPL-3.0 or commercial**
      since v3.0.0.
  - **Naming (`brepjs/shapeRef`):**
    - Faces are named by semantic role plus a geometric hint (`box:top`,
      `extrude:side:<i>`).
    - Edges are named by their two faces, and vertices by the faces that meet there.
    - Resolving a reference returns a typed result: `exact`, `geometric-fallback`,
      `not-found`, `ambiguous` or `deleted`.
- **AI (Shipping, by the same author):**
  - `brepjs-cad` bundles a Claude Code skill and a verification CLI. The CLI exits non-zero
    unless the part is valid and every declared dimension is within tolerance.
  - It also offers multi-view snapshots, STEP export and a stdio MCP server with a
    `run_program` tool.
- **Maturity:** 507 npm versions in 8 months, so very high API churn.
- **For NuoCAD:**
  - The closest open-source analogue: TypeScript, OCCT WASM, Claude Code first.
  - shapeRef's typed failures are the nearest thing to NuoCAD's orphan row; it has nothing
    like the suspect row, nor knowledge or a log.
  - Apache-2.0 is fine. Avoid brepkit.
- **Sources:**
  - [brepjs](https://github.com/andymai/brepjs) (incl. `apps/docs/concepts/stable-references.md`)
  - [occt-wasm](https://github.com/andymai/occt-wasm)
  - [brepkit](https://github.com/andymai/brepkit)

### CadQuery and build123d (Python, OCCT)

- **CadQuery 2.8:**
  - A fluent API with string selectors (`">Z"`, `"%CIRCLE"`) and `.tag()`.
  - It has the most training data, so models know it best. It is the default target of
    almost every paper.
  - 2.8 makes the free-function API stable and adds history support for combining
    selectors.
- **build123d 0.12/0.13:**
  - Builder mode and algebra mode, with selectors like `.faces().sort_by(Axis.Z)[-1]`.
  - 0.12 derives `Select.NEW`/`LAST` from OCCT's operation history, and adds `topo_path`
    and materials (`shape.material = "brass"` → `Shape.mass`).
  - It ships `llms.txt`.
  - **Community:** build123d-mcp (Apache-2.0) offers a persistent session, renders,
    measurement, hole and boss detection, and printability checks. Its author claims
    GPT-5.5 went from 0.360 writing scripts blind to 0.457 through MCP on CADGenBench;
    unverified.
- **For NuoCAD:**
  - build123d is the best precedent for minting IDs from OCCT history.
  - Its material plus mass work edges toward selection criteria.
  - Both are Python, so they can't run in the browser.
- **Sources:**
  - [CadQuery 2.8 changes](https://github.com/CadQuery/cadquery/blob/v2.8.0/changes.md)
  - [build123d releases](https://github.com/gumyr/build123d/releases)
  - [build123d-mcp](https://pypi.org/project/build123d-mcp/)

### OpenSCAD, JSCAD, Manifold, CascadeStudio

- **OpenSCAD:**
  - Declarative CSG evaluated to a mesh; Manifold is the default backend on master.
  - Nothing to reference, so no topological naming, but also no edge fillets and no exact
    STEP.
  - **Beta (nightlies, experimental flag):** an AI chat dock with tool calling and
    "agentic" vs "interactive review" modes (PRs #6881 and #6955, Jul-Aug 2026). Whether it
    ships in 2026.10 is still open (issue #7111).
  - The last stable release is still 2021.01. GPL.
- **JSCAD:** Mesh CSG in JavaScript; MIT; v3 is still alpha. Not relevant without a B-rep.
- **Manifold:**
  - Guaranteed-manifold mesh booleans; Apache-2.0, WASM on npm.
  - Used by OpenSCAD, Blender, Godot and BRL-CAD.
  - A licence-clean candidate for a fast mesh-side checker (interference, clearance, wall
    thickness) next to OCCT, for tier 0.
- **CascadeStudio v2** (2026-02-24):
  - ES modules, OCCT 8, and a `window.CascadeAPI` "for programmatic/agent control".
  - It is an example of exposing an agent API in the page.
- **Sources:**
  - [openscad](https://github.com/openscad/openscad)
  - [manifold](https://github.com/elalish/manifold)
  - [CascadeStudio PR #177](https://github.com/zalo/CascadeStudio/pull/177)

### Zoo (formerly KittyCAD)

"AI-native" B-rep CAD: Design Studio, the KCL language and the Zookeeper agent.

- **Engine:**
  - Written from scratch and closed source. NURBS B-rep, with GPU-accelerated
    surface/surface intersection framed "as a parallelizable root-finding problem"
    (patent application US 18/662056).
  - **Cloud only.** "The 3D view in Design Studio is just a video stream from our hosted
    geometry engine." Modeling needs an internet connection.
- **KCL:**
  - A functional pipeline language (`|>`). Interpreter and LSP in Rust/WASM, MIT.
  - Point-and-click edits write KCL, because "all artifacts… should be represented as
    human-readable code".
  - References are **author-written tags** (`tag = $name`, `getOppositeEdge(tag)`).
  - KCL 3.0 became the default on 2026-10-07: sequential fillets, tangent chains, mandatory
    units.
- **AI:**
  - **Shipping:** Zookeeper (2026-02-05), an LLM agent; the models are undisclosed. It
    writes and runs KCL, uses the selected faces and edges as context, takes multi-view
    snapshots, computes mass, volume and centre of mass, and searches the web "for
    datasheets and manufacturing standards".
  - Output is "ONLY KCL". The old Text-to-CAD creation endpoint is gone from the public
    OpenAPI spec and generation goes through `/ws/ml/copilot`, which suggests it was folded
    into Zookeeper (not confirmed).
  - **Shipping:** an official MCP server (`uvx zoo-mcp`, MIT, v0.28.9) with `execute_kcl`,
    `snapshot`, mass/volume/bounding-box tools, `entity_distance` and `lint_and_fix_kcl`.
    An outside agent writes the KCL itself.
  - **Shipping:** KCL completions.
  - **Beta, gated:** `proprietary-to-kcl` converts SolidWorks, Creo, CATIA, NX and Fusion
    feature trees, deterministically, with no ML.
  - **Enterprise:** custom models trained on an organisation's files.
- **What it says it doesn't do:**
  - "Cannot: run physical tests, guarantee manufacturability or structural safety, or
    perform detailed engineering simulations."
  - Assembly mates are still on the roadmap.
  - No published benchmark, no assertion framework, no curated selection knowledge.
- **Pricing:**
  - Free: $10/month of credit, and "Zoo can train on your data (no opt out)".
  - Plus $20, Pro $99 (unlimited Zookeeper in the app), Team $399 per user.
- **For NuoCAD:**
  - The closest commercial competitor, and also MCP-drivable. Its loop (generate →
    execute → snapshot → measure) is the loop NuoCAD extends with assertions and knowledge.
  - Tags are names the author writes, not minted IDs with an orphan check.
  - Cloud-only video streaming is the opposite of local WASM.
- **Sources:**
  - [Design Studio v1](https://zoo.dev/blog/zoo-design-studio-v1)
  - [engine overview](https://zoo.dev/research/zoo-cad-engine-overview) (2025-05-20)
  - [Zookeeper](https://zoo.dev/blog/announcing-zookeeper) (2026-02-05)
  - [FAQ](https://zoo.dev/docs/faq)
  - [KCL 3](https://zoo.dev/docs/kcl-lang/migrating-to-kcl-3)
  - [tags](https://zoo.dev/docs/kcl-book/tags.html)
  - [modeling-app](https://github.com/KittyCAD/modeling-app)
  - [mcp](https://github.com/KittyCAD/mcp)

## 4. AI-native and text-to-CAD

### Leo AI (the competitor that claims knowledge)

A copilot for mechanical engineers, from Scintium Ltd. It has raised $9.7M in total,
including a $5M seed led by Flint Capital (2025-07).

- **Approach:**
  - Leo is not a modeler. It plugs into host CAD: SOLIDWORKS, Inventor, Fusion, NX, Onshape
    and CATIA.
  - It also connects to PDM/PLM: SolidWorks PDM, Vault, Windchill, Teamcenter and SAP PLM.
  - Patent US 12,265,764 B2 describes the pipeline:
    - inputs are fused into a spec with an assembly tree;
    - a diffusion "vision engine" makes meshes;
    - a vector database of known components is searched;
    - the best-matching **real parts** are retrieved and used as constraints;
    - a "Generative Mechanical Model" emits the CAD.
  - **It assembles mostly by retrieving existing parts**, not by synthesising new B-rep.
- **AI:**
  - **Shipping:** cited Q&A over "1M+ sources" (ISO standards, manuals, datasheets,
    textbooks) plus the customer's PDM.
  - **Shipping:** part search by text and 3D similarity, over the vault and "120M+ vendor
    parts".
  - **Shipping:** engineering calculations, method undisclosed.
  - **Shipping, early:** prompt → assembly with feature trees in the host CAD (Mar 2026).
    The CEO says "you still need to close the mates manually".
  - **Announced:** compliance checks against MIL-STD, ISO and FDA, as a blog claim only.
- **The four questions:**
  - **Knowledge:** the most of anyone, in a retrieval corpus, customer data and weights.
    There is no published structured layer for selection criteria or negative knowledge,
    and the "96% vs GPT's 46%" claim has no published method.
  - **Verification:** no deterministic layer published.
  - **Refusal:** it says "I don't know"; it doesn't say "don't build that".
  - **Intent:** host feature trees with materials and manufacturing notes, but no record of
    rationale.
- **Maturity:** Launched 2023-05. 50,000-60,000 claimed users; named customers include
  Scania, HP, Mobileye and Intel. About $15 per user per month (third-party figure; the
  vendor's pricing page returns 404).
- **For NuoCAD:**
  - Proof that enterprises pay for engineering knowledge connected to their PDM.
  - Its knowledge is text you can retrieve, not units you can run or assert against.
  - Ideas worth taking: cited answers, and reuse of parts by geometric similarity.
- **Sources:**
  - [getleo.ai](https://www.getleo.ai/)
  - [patent US12265764B2](https://patents.google.com/patent/US12265764B2/en)
  - [assembly generation](https://www.engineering.com/leo-ai-can-now-generate-full-cad-assemblies/) (Mar 2026)
  - [Machine Design](https://www.machinedesign.com/automation-iiot/article/55330891/leo-ai-leo-ai-how-cad-aware-ai-is-changing-mechanical-design-and-engineering-workflows) (2025-11-21)
  - [funding](https://www.getleo.ai/blog/leo-ai-raises-9-7m-to-build-the-world-s-first-ai-for-mechanical-engineering) (2025-07-27)

### earthtojake/text-to-cad (the closest match to NuoCAD's thesis)

- **What it is:**
  - MIT, "Copyright (c) 2026 Thompson Labs LLC"; created 2026-04-22; **20,263★**.
  - v0.7.21 (2026-10-11) is the latest of 82 releases.
  - About 57% of sampled commits are authored or co-authored by Claude.
- **Approach:**
  - 12 skills in Agent Skills format, plus manifests for Claude Code, Codex, Cursor and
    Gemini, `plugin.json`/`mcp.json` at the root, and `skills.sh.json`.
  - The runtime is `cadgen` 0.7.21 on PyPI: build123d pinned `<0.12` (it monkey-patches
    build123d internals) on OCP 7.9, run through `uvx`.
  - **Telemetry is on by default.**
- **The MCP server is viewer-only:** `cad_show`, `cad_view`, `cad_screenshot` and similar.
  All modeling and measuring happens in Python scripts the agent writes.
- **Skills:** CAD (STEP output), engineering drawings, DXF, URDF/SRDF/SDF, step-parts
  (catalogue parts), DFM, DfAM, a SendCutSend pre-check, G-code and Bambu printing.
- **The DFM skill:**
  - It covers sheet metal, CNC and injection molding as per-process reference files, with two
    vendor guides cited per process.
  - It **deliberately ships no thresholds**: "report the missing rule rather than manufacture
    a default"; "Do not turn a supplier's recommendation into a physical law".
  - Findings are marked pass, fail, review or unverified. **The LLM decides the verdict in
    prose**, and the tools report facts only. `dfam-check` and `sendcutsend` use a different
    three-state set.
  - `mold_tool.py` (1,040 lines) measures draft, undercuts and projected area on a mesh. It
    runs standalone, and on a test box all three were correct.
  - `dfam-check` carries 26 numeric limits across 5 additive processes, without per-cell
    citations.
  - `sendcutsend` reads a live supplier feed, citing each value by field path and access
    date.
- **The four questions:**
  - **Knowledge:** yes, in human-readable files. It covers process review, not selection: the
    user names the process. Its negative knowledge is about *evidence* ("A bounding-box
    dimension is not a thickness measurement"), not about constructions.
  - **Verification:**
    - There is no inspection command; the agent writes ad-hoc scripts.
    - `checks/` is a naming convention with no runner, and sample checks are kept out of CI
      on purpose.
    - Persisted checks find faces by position (`bounds.Z>20`). Refs like `#o1.2.f7` are
      revision-scoped.
  - **Refusal:** only implicitly, through DFM findings.
  - **Intent:** the source code is the history.
- **Community:**
  - Few PRs add domain knowledge.
  - Discussion #155 asks for an "ontology-guided design synthesis layer" (component roles,
    interfaces, constraints) and has no reply. It is the request closest to NuoCAD's thesis.
  - Open PR #617 adds a usd-brep `kernels` skill.
- **For NuoCAD:**
  - It spread through agent harnesses, not an app, which validates the Distribution Plan's
    channel.
  - NuoCAD's difference has to be depth and curation, selection criteria and negative
    knowledge, assertions bound to ops and replayed, and the browser escape hatch.
  - "Report the missing rule rather than manufacture a default" is NuoCAD's fail-loud rule
    in another codebase.
- **Sources:**
  - [text-to-cad](https://github.com/earthtojake/text-to-cad)
  - [DFM SKILL.md](https://github.com/earthtojake/text-to-cad/blob/main/skills/dfm/SKILL.md)

### Adam / CADAM (YC W25)

- **What it is:** $4.1M seed led by TQ Ventures (2025-10-31).
- **CADAM** (GPL-3.0, 5.3k★):
  - A React SPA where Claude writes OpenSCAD and OpenSCAD WASM renders it in the browser.
  - Parameters become sliders that re-render without calling the LLM again.
  - Exports mesh only; STEP is on the roadmap.
- **Adam Copilot** (open beta since 2026-03):
  - Onshape and Fusion extensions, plus SolidWorks/Rhino through a desktop connector.
  - It creates features from a prompt with the selected geometry as context, merges
    duplicate features, renames them, and **extracts hard-coded dimensions into
    variables**.
  - MCP server and REST API.
- **The four questions:**
  - **Knowledge:** none specific; frontier model weights plus user-written project
    "memories".
  - **Verification:** none.
  - **Refusal:** none.
  - **Intent:** the host's history.
- **For NuoCAD:**
  - Architecturally the nearest analogue (browser, WASM kernel, LLM writes code,
    parameters), but with no B-rep and no knowledge.
  - Ideas worth taking: selected geometry as prompt context, and refactoring dimensions
    into variables (EXPR).
- **Sources:**
  - [TechCrunch](https://techcrunch.com/2025/10/31/yc-alum-adam-raises-4-1m-to-turn-viral-text-to-3d-tool-into-ai-copilot/) (2025-10-31)
  - [Adam Copilot](https://adam.new/copilot)
  - [CADAM](https://github.com/Adam-CAD/CADAM)

### Reverse engineering and foundation models

- **Backflip AI** (the Markforged founders; $30M Series A, 2024-12):
  - Pivoted from text-to-mesh to scan → CAD (relaunched 2026-08-03) and drawing → CAD
    (2026-09-17).
  - A proprietary CAD foundation model emits features in engineering order, and an agent
    loop compares the result to the input and iterates.
  - Output is a native feature tree (Fusion add-in) or STEP. Tuned for 3-axis CNC milled
    and turned parts.
  - In an engineering.com test it got one part right and lost thin walls and notches on
    another.
  - **Lesson:** a strong oracle makes an automatic verify-and-iterate loop possible.
    NuoCAD's assertions are that oracle for forward design.
- **Spectral Labs SGS-1** (Research preview, 2025-09-15):
  - Image, mesh or sketch plus text → B-rep as STEP.
  - Testers report plausible but dimensionally inaccurate geometry.
  - No knowledge, no history.
- **Autodesk neural CAD:** Announced; see Fusion.
- **nTop:**
  - Implicit (field-based) modeling, repositioned on 2026-04-14 as "the geometry
    infrastructure AI tools run on".
  - Notebooks are machine-readable executable intent, and geometry stays stable across
    parameter sweeps. It claims traditional CAD fails 70-80% of automated sweeps.
  - Its copilot is Announced only.
  - **Idea:** treat robustness across the parameter space as a test, as GATE-TOLERANCE
    already half-does.
- **Sources:**
  - [Backflip](https://www.engineering.com/backflips-back-is-the-mesh-to-cad-ai-real-this-time/) (2026-08-04)
  - [SGS-1](https://www.spectrallabs.ai/research/SGS-1) (2025-09-15)
  - [nTop blog](https://www.ntop.com/resources/blog/you-can-t-reach-the-promise-of-ai-accelerated-engineering-without-fixing-the-geometry-bottleneck/) (2026-04-14)

### Agents inside host CAD, and review tools

- **MecAgent** ($3M pre-seed, 2025-05):
  - A desktop "execution layer" that drives open CAD sessions, mainly SolidWorks, by
    writing native features and macros.
  - Built on frontier models.
  - V2 (2026-10-07) does text/image → CAD, drawing ↔ CAD and STEP → SLDPRT, plus
    assemblies, BOMs and "standards verification" (mechanism undisclosed).
  - 35,000+ installs.
  - It shows that "frontier model plus CAD API" is now a thin layer.
- **CoLab AutoReview** ($72M Series C, 2025-11-10):
  - An AI peer checker trained on "millions of expert annotations" from 8 years of design
    reviews, including *why* each decision was made.
  - Beta/waitlist.
  - Mining review history is a source of negative knowledge NuoCAD hasn't considered.
- **bananaz** ($5.3M seed, 2024-12):
  - Checks DFM and standards against ASME/ISO and company checklists, with auto-fix and
    deterministic tolerance stack-ups.
  - Native integrations with SolidWorks, Creo, NX, CATIA and Inventor.
  - Very close to NuoCAD's verification half, applied after design rather than during
    construction.
- **Hestus** ($7.4M seed, 2026-10-02):
  - Design autocomplete for Fusion. Its "Mechanical Intelligence" is meant to capture
    manufacturing judgment **in model weights**.
  - The same thesis on the opposite substrate to P2.
- **Smaller:**
  - Synera ($40M Series B): orchestrates agents across 80+ CAD/CAE tools; workflow
    automation, not knowledge.
  - GrandpaCAD: generates OpenSCAD/CadQuery and publishes a deterministic-check eval
    (91/106 checks).
  - CADGPT (BackToCAD): an AutoCAD 2D wrapper; not relevant.
- **CAD MCP servers in general:**
  - Apart from text-to-cad, none has broken out. freecad-mcp has about 2.9k★; SolidWorks,
    Onshape, Fusion and OpenSCAD community servers have about 250★ or fewer.
  - For scale, blender-mcp has 30.8k★.
- **Sources:**
  - [MecAgent V2](https://develop3d.com/cad/mecagent-targets-complex-cad-tasks-with-gpt-6-astra-powered-v2/) (2026-10-07)
  - [CoLab](https://www.colabsoftware.com/post/ai-is-changing-engineering-colab-just-raised-72m-to-lead-the-transformation)
  - [bananaz](https://www.engineering.com/bananaz-launches-ai-design-agent-for-mechanical-engineers/) (2025-10-02)
  - [Hestus](https://www.thesaasnews.com/news/hestus-raises-7-4m-seed/)
  - [Synera](https://siliconangle.com/2026/04/14/german-startup-synera-lands-40-million-automate-engineering-workflows-ai-agents/)

## 5. Research and benchmarks

The field is converging on **CadQuery or build123d code plus executable checks**, with
knowledge in model weights or in distilled skills.

| Work                      | Date           | What it shows                                      |
|---------------------------|----------------|----------------------------------------------------|
| CADPrompt / CADCodeVerify | ICLR 2025      | VLM self-verification on renders: a 5% success gain. Verification is visual only |
| Text2CAD                  | NeurIPS 2024   | Command sequences; 170K models, 660K annotations   |
| CAD-Recode                | 2024-12        | Point cloud → CadQuery, trained on 1M synthetic programs |
| CAD-Coder (MIT)           | 2025-05        | Image → CadQuery; 100% valid syntax; beats GPT-4.5 |
| CAD-Coder (NeurIPS 2025)  | 2025-05        | Text → CadQuery with GRPO and a Chamfer-distance reward |
| cadrille                  | ICLR 2026 oral | Qwen2-VL-2B → CadQuery; RL reward of 10·IoU, −10 if invalid |
| BenchCAD                  | 2026-05; 2.0 2026-10 | 1.0: 17.9k CadQuery programs across 106 part families (CC-BY-4.0), 748 edit pairs with both STEP files, 2.4k numeric QA items; best image→code IoU in the paper 0.279 (Gemini 3.1 Pro; Claude Opus 4.7 0.267). Models know the part family but miss local engineering details. 2.0/2.1: six tasks graded on handed-in STEP (drawing → part, views → part, assemblies, PCB), chance-corrected voxel IoU plus topology, evaluation-only data; on Kaggle from 2026-12-08; vendors self-report 0.57–0.88 on 2.x Core. The "64% of successful edits silently corrupt unrelated features" once cited here is not in the paper or on benchcad.com (checked 2026-12-21). Lifted as tests: `plans/2026-12-21-benchcad-corpus.md` |
| Text2CAD-Bench            | 2026-05        | Invalid output rises from about 15% to 70-90% as complexity grows |
| **MUSE**                  | 2026-05        | LLMs "fail to reliably satisfy functional, manufacturing, and assembly requirements". **The clearest external validation of the thesis** |
| HF CADGenBench            | 2026-05        | Grades the STEP: validity as a gate, shape, interface keep-in/keep-out, topology. NuoCAD could submit to it |
| ToolCAD                   | ACL 2026       | An RL-trained agent that uses CAD tools            |
| Physics-in-the-Loop       | IJCAI 2026     | Load-case verification tools as agent feedback; close to tier 1 |
| ArtisanCAD                | 2026-07        | CATIA macro logs distilled into parameterised skills with verification rules, run through a CATIA MCP |
| AssemCAD                  | 2026-07        | Typed parts, ports backed by geometry, executable mates and "engineering axioms" validated against B-rep |
| TraceCAD                  | 2026-08        | Keeps a trace of requirements and attempted repairs; close to the `requirement` entry |
| LLM4CAD-Editor            | 2026-06        | Edits that reference features by name              |

**Which language models write best.** There is no rigorous head-to-head study.
- CADDesigner found build123d beat CadQuery on Pass@1 (0.59 vs 0.50) but scored lower on
  IoU: "executable code does not necessarily imply geometric accuracy".
- Practitioners report the fewest syntax errors in OpenSCAD, because the language is small.
  ModelRift found OpenSCAD "fails silently and late" while CadQuery fails loudly.
- **No published measurement exists for KCL, replicad or any TypeScript code-CAD.** NuoCAD
  would be generating into an unbenchmarked target.

**Common failure modes:**
- hallucinated API calls;
- silent geometry failures, especially in mesh CSG;
- dimensions that are roughly but not exactly right;
- missing local engineering features (keyways, fits, thread specs);
- falling back to sketch+extrude instead of sweeps and lofts;
- a cliff as complexity rises;
- edits that corrupt unrelated features;
- weak multi-part assembly.

Every source agrees on the fix: a closed loop of execute, measure, repair.

Sources (arXiv IDs):
- CADCodeVerify 2410.05340
- Text2CAD 2409.17106
- CAD-Recode 2412.14042
- CAD-Coder 2505.14646 and 2505.19713
- cadrille 2505.22914
- BenchCAD 2605.10865
- Text2CAD-Bench 2605.18430
- MUSE 2605.28579
- ToolCAD 2604.07960
- Physics-in-the-Loop 2605.19717
- ArtisanCAD 2607.05750
- AssemCAD 2607.05123
- TraceCAD 2608.03062
- LLM4CAD-Editor 2606.20607
- CADDesigner 2508.01031

Non-arXiv: [CADGenBench](https://github.com/huggingface/cadgenbench) and
[ModelRift](https://modelrift.com/blog/cadquery-vs-openscad/).

## 6. Open-source CAD agent skills

*(Researched 2026-10-14.)* The design consequences are in design.md, under *Open-source CAD
skills*.

### Where skills are published

**No official marketplace lists a CAD skill.** That covers:
- `anthropics/skills` (19 skills);
- `anthropics/claude-plugins-official` (315 plugins);
- `openai/skills` (44) and `openai/plugins`;
- agentskills.io, which has no directory at all.

CAD skills spread through four channels instead:
- **skills.sh**, Vercel's directory. Install counts come from its own CLI telemetry, so treat
  them as a rough signal.
- **Per-repo manifests:**
  - Claude Code: `.claude-plugin/plugin.json` + `marketplace.json`.
  - Codex: `.codex-plugin/plugin.json`, plus `agents/openai.yaml` per skill.
  - Cursor: `.cursor-plugin/`.
  - Gemini: `gemini-extension.json`.
- **The Tessl registry**, which scores skills.
- **Awesome lists**, which list almost no CAD.

| Skill (skills.sh)                   | Installs | Kind                     |
|-------------------------------------|----------|--------------------------|
| text-to-cad `cad`                   | 12,887   | Workflow (build123d)     |
| text-to-cad `step-parts`            | 10,286   | Catalogue parts          |
| text-to-cad `dfam-check`            | 3,170    | Knowledge + mesh checks  |
| NVIDIA `omniverse-cad-to-simready`  | 2,304    | Pipeline                 |
| awesome-copilot `freecad-scripts`   | 1,183    | API reference            |
| text-to-cad `dfm`                   | 1,147    | Knowledge, no thresholds |
| mitsuhiko `openscad`                | 977      | Workflow                 |
| K-Dense `lab-hardware-cad`          | 696      | Knowledge + checks       |
| CLI-Anything `cli-anything-freecad` | 607      | CLI harness              |
| wzyn `solidworks-automation`        | 539      | Workflow                 |

For comparison, KiCad (EDA) skills sit at 400-944 installs each, so outside text-to-cad, EDA
is about as big as CAD.

**The Agent Skills spec** (agentskills.io, Apache-2.0, unversioned, last changed 2026-08-04):
- **`name`** is required: 1-64 characters, `[a-z0-9-]`, and must match the directory name.
- **`description`** is required: up to 1,024 characters, saying what the skill does and when
  to use it.
- **Optional:** `license`, `compatibility`, `metadata` (string-to-string only) and
  `allowed-tools` (experimental).
- **Body:** under 500 lines / 5,000 tokens, with `scripts/`, `references/` and `assets/`
  one level deep.
- **No versioning or dependency fields.** Proposals #46, #110 and #485 are open.
- **In practice:** of about 28 CAD `SKILL.md` files sampled, all but one use only `name` and
  `description`. Several put nested data in `metadata` anyway, outside the spec.

### What the substantive packs contain

| Pack                                     | Licence     | What it has                                        |
|------------------------------------------|-------------|----------------------------------------------------|
| earthtojake/text-to-cad                  | MIT         | See section 4. Procedural DFM, 26 DfAM limits, a live supplier feed, mesh tools with tests |
| n3r/AgentCAD                             | Apache-2.0  | 16 skills (fits, FDM rules, ribs/bosses/draft, sheet metal, snap fits, fasteners), each SKILL.md + `snippets/*.py` + `tables/*.json`. Snippets build in CI. Selection ("pick the fit first"); negative knowledge ("An H7 callout on an FDM part is fiction"). **Copies ISO 286 excerpts** |
| K-Dense `lab-hardware-cad`               | MIT         | Process tables with units (FDM ±0.3 mm, wall 1.2 mm, per-process fits); cites ANSI/SLAS 1-2004 by section; `checks()` go/no-go gauges that fail the build; "Never write an interface dimension from memory" |
| taucad/tau                               | Apache-2.0  | Ten per-kernel skills (including **replicad**, KCL, Manifold) plus `brep-design`, with numeric DFM (1-3° draft, 4-8 mm walls) |
| flowful-ai `parametric-3d-printing`      | PolyForm NC | FDM table with material adjustments; strict watertightness check. **Non-commercial licence** |
| evgeniyzakharow-design/thermoforming-dfm | MIT         | Cites the source of every number by figure and section, and says where sources disagree; the tool refuses to guess |
| ashfordeOU/aero-agent-skills             | Apache-2.0  | 3,212 bulk-generated aerospace skills, including lugs, crippling, fastener joints and solid-rivet installation quality. Contract tests check self-consistency only |
| ai-cad `cadquery-anti-hallucination`     | Apache-2.0  | A table of CadQuery methods that don't exist. One entry is itself wrong: `Sketch.hull()` exists |

**Workflow skills, no engineering numbers:**
- solidcraft (modeling, editing, checking);
- mitsuhiko `openscad`, which requires a multi-angle visual check;
- partcad `gen-part`, which must pass `pc test`;
- pzfreo `b123d-modeling` (no frontmatter, so not spec-valid);
- jarvis-onshape;
- wzyn's SolidWorks skill, which rates each feature verified, pilot, reference_only or
  not_implemented.

**Boilerplate or bulk-generated:**
- a5c-ai/babysitter's 28 mechanical skills;
- MP-AI-20's 647 skills, all pushed in one day;
- wonsukchoi/domain-experts (956 personas);
- theneoai.

### Errors found in bulk-generated content (verified against the source)

| Where                                  | Error                                              |
|----------------------------------------|----------------------------------------------------|
| wonsukchoi/domain-experts (machinist)  | Accepts a ⌀0.253" hole against ⌀0.250" +0.002/−0; it is over its own size limit |
| jsb4702-glitch/verification-harness    | Its VDI 2230 thread torque drops the 0.58 factor, reading about 13% low |
| MP-AI-20/mechanical-engineering-skills | A325 labelled "Grade 5"; cites a likely nonexistent "SAE J2583" as DFM guidelines |
| ashfordeOU/aero-agent-skills           | Gives the unidirectional fibre modulus (140 GPa) as a laminate value |
| a5c-ai/babysitter                      | "Cpk >= 2.0, PPM < 3.4" conflates two sigma conventions |
| ai-cad `cadquery-anti-hallucination`   | Says CadQuery has no hull operation; `cq.Sketch.hull()` exists |

**Across every pack:** none checks engineering correctness against an independent source.
The tests prove that the code runs.

### Seed corpora and their licences

| Source                                             | Licence                                            |
|----------------------------------------------------|----------------------------------------------------|
| NASA RP-1228 Fastener Design Manual (1990)         | Public use permitted (NTRS, verified)              |
| NASA SP-8007-2020 (cylinder buckling), Astronautic Structures Manual | Public use permitted (NTRS, verified)              |
| NASA-STD-5020B (threaded fastening)                | US government work                                 |
| FAA AC 43.13-1B, FAA-H-8083-31B (Airframe)         | US government work, public domain under 17 USC §105 (inferred) |
| MMPDS-2026 (successor to MIL-HDBK-5)               | **Battelle, all rights reserved.** Do not use      |
| Wikibooks, Open Source Ecology wiki                | CC BY-SA 4.0 (ShareAlike carries over to derivatives) |
| MIT OCW, TU Delft aerospace structures, several LibreTexts | CC BY-NC-SA 4.0 (non-commercial)                   |
| Open Oregon *Manufacturing Processes 4-5*          | CC BY 4.0 (per search)                             |
| Protolabs/Hubs, Xometry, Prusa KB                  | All rights reserved                                |
| SendCutSend `sendcutsend-specs.json`, ordering guide | No licence; published for agents to read, so use as a live lookup |
| ISO 286, ISO 2768, ASME Y14.5                      | Copyrighted, including numeric tables              |

### Research on CAD skill libraries

| Work (arXiv)                    | What transfers to NuoCAD                           |
|---------------------------------|----------------------------------------------------|
| AssemCAD (2607.05123)           | A "knowledge unit" pipeline: typed units, provenance to the textbook, a rejection log with reasons, rules worded MUST / MUST NOT / SHOULD. It drops 60 of 139 candidates as "manufacturing-specific", which is exactly NuoCAD's domain. Its repo has no licence and no code |
| ArtisanCAD (2607.05750)         | CATIA macro logs distilled into skills with a parameter schema and per-op `verify` fields. Only 4 skills; no code released |
| TraceCAD (2608.03062)           | A curated local skill used 55.4% fewer tokens than RAG over the docs. Repair memory keeps failed outcomes too |
| Auto-Robotist (2605.25832)      | A natural-language skill library with evidence-grounded positive *and negative* rules (not CAD; MIT) |
| 3D printability KG (2608.22128) | A Task–Material–Process knowledge graph lifted material-selection accuracy from 37.5% to 90%. The closest evidence for P3 |
| Embodied CAD (2606.31252)       | An L0-L4 stratified skill library on FreeCAD, with solver-derived rewards |
| CADWorld (2609.16251)           | 200 FreeCAD tasks with executable checks. Best agent 17.5% vs an expert's 87% |

**Licence caution:** Text2CAD, CAD-Recode and CAD-Assistant are non-commercial. Many
research repos have no licence at all, which grants no reuse rights.

### Licence flags among skill packs

- **AGPL-3.0:** codeofaxel/Kiln, ethermeta-org/SKILLS.
- **GPL-3.0:** MakeyBot-Workshop.
- **Non-commercial:** flowful-ai/cad-skill (PolyForm NC), brs077/3dp-mcp-server
  (CC BY-NC-ND).
- **No licence (no reuse rights):** iancanderson/openscad-agent, ModelRift/openscad-skill,
  SakanaAI/fugu, and the anthropics/skills and openai/skills repos at the repo level.
- **Labelled MIT but derived from a copyrighted handbook:** nasplycc/mechanical-design-handbook.
- **A licence mismatch:** lamm-mit/ScienceSkills is Apache-2.0 at the repo level and
  BSD-3-Clause in the skill frontmatter.

**Sources:**
- [agentskills spec](https://github.com/agentskills/agentskills)
- [skills.sh search API](https://skills.sh/api/search?q=cad)
- [Claude Code plugin docs](https://code.claude.com)
- [n3r/AgentCAD](https://github.com/n3r/AgentCAD)
- [K-Dense scientific-agent-skills](https://github.com/K-Dense-AI/scientific-agent-skills)
- [taucad/tau](https://github.com/taucad/tau)
- [thermoforming-dfm](https://github.com/evgeniyzakharow-design/thermoforming-dfm)
- [aero-agent-skills](https://github.com/ashfordeOU/aero-agent-skills)
- [mmpds.org](https://www.mmpds.org)
- The papers at arxiv.org/abs/&lt;ID&gt;

## What this means for NuoCAD

### Competitors, ranked by overlap

| Rank | Who                      | Overlaps on                                        | Lacks                                              |
|------|--------------------------|----------------------------------------------------|----------------------------------------------------|
| 1    | earthtojake/text-to-cad  | Knowledge as readable files, skills distribution, evidence-required checks | Selection, negative knowledge about constructions, persistent assertions, a log, a browser UI |
| 2    | PartMode                 | Browser + replicad + OCCT + MCP with typed ops and revision-safe commits | Knowledge layer; AGPL                              |
| 3    | brepjs                   | TypeScript + OCCT WASM + Claude Code skill + verification CLI + typed naming failures | Knowledge, a log, a suspect tier                   |
| 4    | Zoo                      | MCP-driven generate → measure loop, code as the source of truth | Knowledge, assertions, local runtime               |
| 5    | Leo AI                   | Engineering knowledge, cited                       | Executable or assertable knowledge; it is a copilot, not a runtime |
| 6    | Fusion (Assistant + MCP) | Claude drives CAD over official MCP                | Knowledge, intent                                  |
| 7    | Chili3d (main)           | Browser + OCCT WASM + assistant + op-tracked IDs   | Knowledge; it guesses where NuoCAD asks            |

### What still holds

- **P1:** Commodity is now literal: at least five projects ship NuoCAD's runtime layer, one
  of them on replicad.
- **P2:** Only the open-source skill packs keep knowledge readable and forkable: text-to-cad,
  n3r/AgentCAD and K-Dense (see section 6). Everyone with funding puts it in weights,
  retrieval or vendor models.
- **P5, negative knowledge:** Nobody does it at the construction level.
  - text-to-cad's negative knowledge is about evidence ("a bounding-box dimension is not a
    thickness measurement").
  - AgentCAD's is about process capability ("An H7 callout on an FDM part is fiction").
  - Leo says "I don't know".
  - Nobody says "this construction has no such part".
- **P6:** Supported by ModelRift, BenchCAD and MUSE. Every serious system is converging on
  measurement.
- **P8, ask-don't-guess:** Supported by BenchCAD's 64% silent corruption (unverified, see §0 point 4), FreeCAD's 50 open
  issues, and Chili3d's fallback. The suspect row remains unique.
- **P14 and requirements:** TraceCAD and AssemCAD are the nearest research. Nothing ships
  them.

### Ideas worth taking, by step

| Step             | Idea                                               | From                             |
|------------------|----------------------------------------------------|----------------------------------|
| SPINE            | Mint entity IDs from OCCT Generated/Modified history, not geometric diffing | build123d 0.12; OCCT 8 BRepGraph |
| SPINE            | Typed resolution results (`exact`, `fallback`, `not-found`, `ambiguous`, `deleted`) | brepjs shapeRef                  |
| OP-REGISTRY      | One `execute` over a typed command set, and `batch` that rolls back and names the failing step | solidcraft, Fusion Compute MCP   |
| OP-REGISTRY      | Flag every model or step the AI touched, with accept/reject | Creo Automate                    |
| KNOWLEDGE-FORMAT | "Report the missing rule rather than manufacture a default"; findings need evidence | text-to-cad DFM                  |
| KNOWLEDGE-FORMAT | Cited sources per claim                            | Leo AI, text-to-cad              |
| EVAL             | Fast mesh-side clearance and wall-thickness checks | Manifold (Apache-2.0)            |
| CI               | An oracle suite against analytic values and FreeCAD run as a separate program | solidcraft                       |
| CI               | Crash report = design + replay as the regression test | solidcraft                       |
| GATE-TOLERANCE   | Robustness across parameter sweeps as a test       | nTop                             |
| Later            | Submit to an external benchmark                    | HF CADGenBench                   |
| Later            | Mine review history for negative knowledge         | CoLab                            |
| KNOWLEDGE-FORMAT | Every snippet in a knowledge file is built in CI   | n3r/AgentCAD                     |
| KNOWLEDGE-FORMAT | A citation per number, including where sources disagree | thermoforming-dfm                |
| KNOWLEDGE-FORMAT | Rejection log: candidate rules dropped, each with a reason | AssemCAD                         |
| BRACKET          | Interface checks as go/no-go gauges that fail the build | K-Dense `lab-hardware-cad`       |

### Licence map

| May take code                                      | Ideas only                                         |
|----------------------------------------------------|----------------------------------------------------|
| replicad, FluidCAD, JSCAD, CascadeStudio (MIT)     | FreeCAD (LGPL; its math is fine as a separate module, per P11) |
| solidcraft (MIT OR Apache-2.0)                     | Chili3d, PartMode, QymCAD, Aetheris, brepkit (AGPL) |
| brepjs, build123d, CadQuery, Manifold, truck (Apache-2.0; carry the NOTICE) | SolveSpace, Dune 3D, OpenSCAD, CADAM (GPL)         |
| occt-wasm, OCCT (LGPL as a separately loaded WASM module) | next.BREP.io (copyright assignment); Chili3d `garlic` (proprietary) |

### Facts that moved, now updated in design.md

Measured or checked on 2026-10-14 and written into design.md as dated notes:

1. **replicad is at 1.1.0.**
   - 1.0.0 (2026-08-14) moved to OCCT 8 bindings, and `replicad-opencascadejs` is also at
     1.1.0.
   - **`replicad_with_exceptions.wasm` is gone.** 1.1.0 ships `replicad_single.wasm`
     (22,980,267 bytes) and `replicad_multi.wasm` (22,481,415 bytes), about twice 0.23's
     size. Both builds use native WebAssembly exceptions.
   - **Test:** a 50mm fillet on a 10mm box, run in Node 22.
     - 1.1.0 threw a catchable `WebAssembly.Exception`, and `oc.getExceptionMessage(e)`
       returned `['StdFail_NotDone', 'BRep_API: command not done']`. The next fillet built
       normally.
     - On 0.23.0, *both* builds threw a bare number (an exception pointer) and stayed usable.
       So "single aborts" did not reproduce for this input.
   - **What changes:** SCAFFOLD (b) becomes a degenerate-input corpus plus a loft-time delta,
     not a comparison of exceptions with single.
2. **`cutPlane`/`split` are not a section.**
   - `cutPlane` is `BRepAlgoAPI_Cut` against a `BRepPrimAPI_MakeHalfSpace` solid.
   - `split` is `BRepAlgoAPI_Splitter` with a planar face.
   - Reading the outline off the cap face is a third GATE-SECTION route, but it is a full 3D
     boolean, the ~75s/cut class.
   - `BRepAlgoAPI_Section`, `BRepGProp` and `BRepExtrema_DistShapeShape` are all still in
     the 1.1 typings. BRepGraph is not exposed.
3. **npm registry re-read.**
   - React 19.3.0, and R3F 9.8.1 allows `<19.4`, so the pin moves to `~19.3`.
   - vitest 5 went GA on 2026-09-03.
   - planegcs is at 1.3.0, still LGPL-2.0-or-later.
4. **Other notes added:** a dated note on brepjs and PartMode; the landscape and skills
   sections; and data points under open questions 1, 3 and 5.

## Not verified

- **Fusion MCP status.** Cadalyst (2026-09-25) lists "Fusion MCP" as in development, which
  conflicts with Engineering.com's April report. It probably refers to Inventor/Revit; not
  resolved.
- **Dassault.** How much of LEO/MARIE's manufacturing knowledge is real rule content, and
  CATIA's "physics-based checks".
- **Leo AI.** Its accuracy methodology, its pricing, and whether its calculations are
  executed code or LLM output.
- **Release status:** Autodesk neural CAD, and the ship date of OpenSCAD 2026.10.
- **Zoo.** Whether the Text-to-CAD endpoint was removed or only hidden, and which LLMs
  Zookeeper uses.
- **Benchmarks:** the CADGenBench leaderboard numbers (the 0.360 → 0.457 figure is the
  build123d-mcp author's claim).
- **Funding:** Spectral Labs and nTop.
- **brepjs.** Its claim that OCCT records no fillet history.
- **FreeCAD.** The 26.3 feature list; the wiki was behind a bot wall.
- **replicad.** Which exact OCCT version is inside 1.1.0's WASM.
- **Chili3d.** Whether chili3d.com runs the unreleased AI and parametric code.
- **Customer logo lists** across all vendors.
