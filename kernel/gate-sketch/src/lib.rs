//! The sketch solver gate's module (docs/plans/2026-12-27-occt-kernel-module.md, step KS0): upstream solidcraft's sketch
//! solver as a WebAssembly file, for tests only. One call takes a request as JSON and answers in JSON; the sketch in a
//! request is upstream's own saved form of a sketch. scripts/kernel/sketch/rust-solver.ts is the other side.
//!
//! What this file adds to upstream's solver is what the gate has to try: a solve that ends when its work budget is spent,
//! after a number of polls, or when the caller says so while it runs; and a panic on request.

use serde::{Deserialize, Serialize};
use solidcraft_sketch::cancel::{CancelToken, within};
use solidcraft_sketch::{Analysis, Budget, Constraint, ConstraintKind, CurveKind, Hold, SPoint, Sketch, SolveReport};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Request {
    /// Solves the sketch.
    Solve(Solve),
    /// Solves it with points and radii drawn toward places, as a drag does.
    Toward(Toward),
    /// Which coordinates of the listed points, and which of the listed curves' radii, are free.
    Freedoms { sketch: Sketch, points: Vec<usize>, radii: Vec<usize> },
    /// Panics.
    Panic,
}

#[derive(Deserialize)]
struct Solve {
    sketch: Sketch,
    #[serde(default)]
    hold: Vec<usize>,
    #[serde(default)]
    hold_radii: Vec<usize>,
    #[serde(default)]
    analysis: Level,
    /// The driving values the sketch was last solved for, by constraint id: a solve after an edit.
    #[serde(default)]
    old: Option<BTreeMap<String, f64>>,
    #[serde(flatten)]
    stop: Stop,
}

/// What may end a solve early.
#[derive(Deserialize)]
struct Stop {
    /// The work the construction before the iteration may do, in upstream's units.
    #[serde(default)]
    work: Option<usize>,
    /// The work counted for the numerical solves.
    #[serde(default)]
    numeric: Option<usize>,
    /// The token cancels at this poll.
    #[serde(default)]
    after_polls: Option<u64>,
    /// The caller is asked, while the solve runs, whether to stop (`stop_requested`).
    #[serde(default)]
    ask: bool,
}

#[derive(Deserialize)]
struct Toward {
    sketch: Sketch,
    #[serde(default)]
    hold: Vec<usize>,
    #[serde(default)]
    hold_radii: Vec<usize>,
    points: Vec<(usize, [f64; 2])>,
    radii: Vec<(usize, f64)>,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Level {
    #[default]
    Full,
    Freedom,
    Status,
}

impl From<Level> for Analysis {
    fn from(level: Level) -> Analysis {
        match level {
            Level::Full => Analysis::Full,
            Level::Freedom => Analysis::Freedom,
            Level::Status => Analysis::StatusOnly,
        }
    }
}

#[derive(Serialize)]
struct Answer {
    #[serde(flatten)]
    report: SolveReport,
    points: Vec<[f64; 2]>,
    /// Each circle's and ellipse's radius, null for other curves.
    radii: Vec<Option<f64>>,
    /// The work charged to the budget, and whether it ran out.
    spent: usize,
    exhausted: bool,
    /// How `toward` was met: exactly, or by walking as near as the constraints let it.
    #[serde(skip_serializing_if = "Option::is_none")]
    met: Option<bool>,
}

fn answer(sketch: &Sketch, report: SolveReport, budget: &Budget) -> Answer {
    Answer {
        report,
        points: sketch.points.iter().map(|p| [p.pos.x, p.pos.y]).collect(),
        radii: sketch
            .curves
            .iter()
            .map(|c| match c.kind {
                CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } => Some(r),
                _ => None,
            })
            .collect(),
        spent: budget.spent(),
        exhausted: budget.exhausted(),
        met: None,
    }
}

/// The copies' points an offset holds in place are constants of a solve; those of an offset the solve reads are not.
fn pin_offsets(sketch: &mut Sketch) {
    if sketch.offsets.is_empty() {
        return;
    }
    let mut pinned = vec![false; sketch.points.len()];
    sketch.mark_offset_pinned_points(&mut pinned);
    let outputs: Vec<usize> = sketch
        .curves
        .iter()
        .filter(|c| sketch.offsets.iter().any(|o| o.owns_output(&c.id)))
        .flat_map(|c| match c.kind {
            CurveKind::Line { a, b } | CurveKind::Arc { a, b, .. } => vec![a, b],
            _ => Vec::new(),
        })
        .collect();
    for p in outputs {
        sketch.points[p].fixed = pinned[p];
    }
}

fn solve(mut request: Solve) -> Answer {
    pin_offsets(&mut request.sketch);
    let sketch = &mut request.sketch;
    let hold = Hold { points: request.hold, radii: request.hold_radii };
    let mut budget = request.stop.work.map_or_else(Budget::full, Budget::new);
    if let Some(work) = request.stop.numeric {
        budget = budget.with_numeric(work);
    }
    let token = request.stop.after_polls.map_or_else(CancelToken::new, CancelToken::after_polls);
    let report = {
        let _asking = request.stop.ask.then(|| asking::Armed::new(&token));
        within(&token, || match &request.old {
            Some(old) => solidcraft_sketch::solve_after_edit_with_analysis(sketch, old, None, request.analysis.into()),
            None => solidcraft_sketch::solve_with(sketch, &hold, None, request.analysis.into(), Some(&mut budget)),
        })
    };
    answer(sketch, report, &budget)
}

fn apart(a: [f64; 2], b: [f64; 2]) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

/// Upstream's drag: what is dragged is put where it goes and held there while the rest solves; where that has no solution,
/// a point or a line walks as near as the constraints let it. The freedoms are those beside what the request holds.
fn toward(mut request: Toward) -> Answer {
    pin_offsets(&mut request.sketch);
    let sketch = &mut request.sketch;
    let before: Vec<_> = sketch.points.iter().map(|p| p.pos).collect();
    let fixed: Vec<usize> = sketch.constraints.iter().filter_map(|c| if let ConstraintKind::Fix { p } = c.kind { Some(p) } else { None }).collect();
    let mut trial = sketch.clone();
    let mut hold = Hold { points: request.hold.clone(), radii: request.hold_radii.clone() };
    // Upstream's Fix holds a point where it is, so a fixed point is not put anywhere, and neither is a held one.
    let stuck = |p: usize| fixed.contains(&p) || request.hold.contains(&p);
    for (p, at) in &request.points {
        if !trial.points[*p].fixed && !stuck(*p) {
            trial.points[*p].pos = (*at).into();
        }
        hold.points.push(*p);
    }
    for (c, radius) in &request.radii {
        // A linked curve's radius is its source's.
        if trial.curves[*c].link.is_none()
            && !request.hold_radii.contains(c)
            && let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = &mut trial.curves[*c].kind {
            *r = *radius;
        }
        hold.radii.push(*c);
    }
    let held = solidcraft_sketch::solve_with(&mut trial, &hold, Some(&before), Analysis::StatusOnly, None);
    let mut met = held.ok();
    if met {
        *sketch = trial;
    } else if request.radii.is_empty() {
        // Upstream's walk takes no Hold: what is held is fixed while it walks.
        let kept: Vec<_> = sketch.points.iter().map(|p| p.fixed).collect();
        let constraints = sketch.constraints.len();
        for &p in &request.hold {
            sketch.points[p].fixed = true;
        }
        for &c in &request.hold_radii {
            if let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = sketch.curves[c].kind {
                sketch.constraints.extend(probe(ConstraintKind::Radius { c, value: r }));
            }
        }
        // Of a line with one end held, the other end alone goes toward its place.
        let loose: Vec<_> = request.points.iter().copied().filter(|(p, _)| !request.hold.contains(p)).collect();
        let walked = match loose[..] {
            [(p, at)] => {
                let step = apart([before[p].x, before[p].y], at);
                solidcraft_sketch::move_point_towards(sketch, p, at.into(), step, None, |_, _| true)
            }
            [(p, to_p), (q, to_q)] => sketch
                .curves
                .iter()
                .position(|c| matches!(c.kind, CurveKind::Line { a, b } if (a, b) == (p, q)))
                .is_some_and(|line| {
                    let to = [(to_p[0] + to_q[0]) / 2.0, (to_p[1] + to_q[1]) / 2.0];
                    let from = [(before[p].x + before[q].x) / 2.0, (before[p].y + before[q].y) / 2.0];
                    solidcraft_sketch::move_line_towards(sketch, line, [0.5, 0.0].into(), to.into(), apart(from, to), None, |_, _| true)
                }),
            _ => false,
        };
        sketch.constraints.truncate(constraints);
        for (p, fixed) in sketch.points.iter_mut().zip(kept) {
            p.fixed = fixed;
        }
        if !walked {
            return Answer { met: Some(false), ..answer(sketch, held, &Budget::full()) };
        }
    } else {
        met = false;
        return Answer { met: Some(met), ..answer(sketch, held, &Budget::full()) };
    }
    let hold = Hold { points: request.hold, radii: request.hold_radii };
    let report = solidcraft_sketch::solve_with(sketch, &hold, None, Analysis::Full, None);
    Answer { met: Some(met), ..answer(sketch, report, &Budget::full()) }
}

#[derive(Serialize)]
struct Free {
    /// The degrees of freedom here, null where the sketch does not solve.
    dof: Option<usize>,
    points: Vec<[bool; 2]>,
    radii: Vec<bool>,
}

/// A constraint of the gate's own.
fn probe(kind: ConstraintKind) -> Option<Constraint> {
    let mut constraint = serde_json::Map::from_iter([("id".to_owned(), "#probe.k".into())]);
    if let Ok(serde_json::Value::Object(kind)) = serde_json::to_value(kind) {
        constraint.extend(kind);
    }
    serde_json::from_value(constraint.into()).ok()
}

/// A coordinate is free when holding it takes a degree of freedom away. This reads the sketch as it stands; the caller asks
/// again a short step along its freedoms, because at a turning point a freedom reads as held.
fn freedoms(mut sketch: Sketch, points: &[usize], radii: &[usize]) -> Free {
    pin_offsets(&mut sketch);
    let dof = |sketch: &Sketch| {
        let mut probe = sketch.clone();
        let report = solidcraft_sketch::solve_with(&mut probe, &Hold::default(), None, Analysis::Freedom, None);
        report.ok().then_some(report.dof)
    };
    let base = dof(&sketch);
    let constrained = |kind: ConstraintKind, at: Option<[f64; 2]>| {
        let mut probe = sketch.clone();
        if let Some(at) = at {
            probe.points.push(SPoint { id: "#probe".into(), pos: at.into(), fixed: true, link: None, exprs: None, construction: false });
        }
        let Some(k) = self::probe(kind) else { return false };
        probe.constraints.push(k);
        dof(&probe).zip(base).is_some_and(|(with, base)| with < base)
    };
    let probe = sketch.points.len();
    Free {
        dof: base,
        points: points
            .iter()
            .map(|&p| {
                let at = [sketch.points[p].pos.x, sketch.points[p].pos.y];
                [
                    constrained(ConstraintKind::VerticalPoints { p: probe, q: p }, Some(at)),
                    constrained(ConstraintKind::HorizontalPoints { p: probe, q: p }, Some(at)),
                ]
            })
            .collect(),
        radii: radii
            .iter()
            .map(|&c| match sketch.curves[c].kind {
                CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } => constrained(ConstraintKind::Radius { c, value: r }, None),
                _ => false,
            })
            .collect(),
    }
}

/// Answers a request; a request that is not one is an answer with `error`.
pub fn respond(request: &[u8]) -> Vec<u8> {
    let answered = match serde_json::from_slice(request) {
        Ok(Request::Solve(r)) => serde_json::to_vec(&solve(r)),
        Ok(Request::Toward(r)) => serde_json::to_vec(&toward(r)),
        Ok(Request::Freedoms { sketch, points, radii }) => serde_json::to_vec(&freedoms(sketch, &points, &radii)),
        Ok(Request::Panic) => panic!("a panic on request"),
        Err(e) => serde_json::to_vec(&serde_json::json!({ "error": e.to_string() })),
    };
    answered.unwrap_or_else(|e| format!("{{\"error\":{:?}}}", e.to_string()).into_bytes())
}

/// Asking the caller, from inside a running solve, whether to stop. Upstream's solver polls its token at every iteration and
/// pivot but the token is a flag, with no place for a clock; and it calls nothing of this module's while it iterates. It
/// allocates, though: every `EVERY`th allocation of a solve that may be stopped asks, and a yes cancels the token.
mod asking {
    use super::CancelToken;
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::sync::atomic::{AtomicPtr, AtomicU32, Ordering::Relaxed};

    const EVERY: u32 = 64;
    static TOKEN: AtomicPtr<CancelToken> = AtomicPtr::new(std::ptr::null_mut());
    static COUNT: AtomicU32 = AtomicU32::new(0);

    #[cfg(target_arch = "wasm32")]
    #[link(wasm_import_module = "gate")]
    unsafe extern "C" {
        safe fn stop_requested() -> u32;
    }
    #[cfg(not(target_arch = "wasm32"))]
    fn stop_requested() -> u32 {
        0
    }

    /// While it lives, allocations ask.
    pub struct Armed(*mut CancelToken);

    impl Armed {
        pub fn new(token: &CancelToken) -> Armed {
            let own = Box::into_raw(Box::new(token.clone()));
            TOKEN.store(own, Relaxed);
            Armed(own)
        }
    }

    impl Drop for Armed {
        fn drop(&mut self) {
            TOKEN.store(std::ptr::null_mut(), Relaxed);
            // SAFETY: from `Box::into_raw` in `new`, and nothing reads it once `TOKEN` is cleared.
            drop(unsafe { Box::from_raw(self.0) });
        }
    }

    pub struct Asking;

    // SAFETY: every call goes to the system's allocator as it came.
    unsafe impl GlobalAlloc for Asking {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            let token = TOKEN.load(Relaxed);
            if !token.is_null() && COUNT.fetch_add(1, Relaxed) % EVERY == 0 && stop_requested() != 0 {
                TOKEN.store(std::ptr::null_mut(), Relaxed);
                // SAFETY: `Armed` keeps the token until it has cleared `TOKEN`; cancelling sets a flag.
                unsafe { (*token).cancel() };
            }
            // SAFETY: the caller's.
            unsafe { System.alloc(layout) }
        }
        unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
            // SAFETY: the caller's.
            unsafe { System.dealloc(at, layout) }
        }
    }

    #[global_allocator]
    static ALLOCATOR: Asking = Asking;
}

/// The module's plain exports: memory for a request, the call, and what the last panic said.
#[cfg(target_arch = "wasm32")]
mod exports {
    use std::sync::Mutex;

    static ANSWER: Mutex<Vec<u8>> = Mutex::new(Vec::new());
    static PANIC: Mutex<String> = Mutex::new(String::new());

    #[unsafe(no_mangle)]
    pub extern "C" fn start() {
        std::panic::set_hook(Box::new(|info| {
            if let Ok(mut said) = PANIC.lock() {
                *said = info.to_string();
            }
        }));
    }

    /// `len` bytes for a request; the call that reads it frees it.
    #[unsafe(no_mangle)]
    pub extern "C" fn room(len: usize) -> *mut u8 {
        Box::leak(vec![0_u8; len].into_boxed_slice()).as_mut_ptr()
    }

    /// Answers the request of `len` bytes at `at` (from `room`); the answer's length, its bytes at `answer`.
    ///
    /// # Safety
    /// `at` and `len` are what `room` gave and took.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn call(at: *mut u8, len: usize) -> usize {
        // SAFETY: the caller's promise.
        let request = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, len)) };
        let said = super::respond(&request);
        let len = said.len();
        if let Ok(mut answer) = ANSWER.lock() {
            *answer = said;
        }
        len
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn answer() -> *const u8 {
        ANSWER.lock().map_or(std::ptr::null(), |a| a.as_ptr())
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn panicked() -> *const u8 {
        PANIC.lock().map_or(std::ptr::null(), |p| p.as_ptr())
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn panicked_len() -> usize {
        PANIC.lock().map_or(0, |p| p.len())
    }
}
