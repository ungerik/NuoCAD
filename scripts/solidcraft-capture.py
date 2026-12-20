#!/usr/bin/env python3
"""solidcraft-capture.py: screenshots and clips of upstream solidcraft's desktop app, as references
for the features NuoCAD ports from it.

    scripts/solidcraft-capture.py build [--rev R]             # the app at R (default: the ledger pin)
    scripts/solidcraft-capture.py shot SHOT.json [--rev R]    # run a shot: stills and clips
    scripts/solidcraft-capture.py open [--rev R] [--start S]  # start an app to explore; prints its session
    scripts/solidcraft-capture.py ctl SESSION METHOD [PARAMS] # one control request to an open app
    scripts/solidcraft-capture.py close SESSION               # quit an app `open` started

The app is built once per revision from ~/Projects/solidcraft (in place when that checkout is clean
and at the revision, else in a throwaway worktree) into the shared CARGO_TARGET_DIR the extractor
uses, and its binary is kept in ~/.cache/nuocad/solidcraft-app/<rev12>/. Each run starts a fresh
app with its own settings, recovery, crash and control folders (the user's own SolidCraft settings
are never read or written), update checks and telemetry off, and drives it over the control
channel (upstream docs/control-protocol.md). Output goes to
~/.cache/nuocad/solidcraft-captures/<rev12>/<shot name>/ unless --out says otherwise, with
capture.json naming the revision, the app's version and every file written.

A shot file is JSON: {"name", "size": [w, h], "start": "empty"|"sample"|<design path>,
"steps": [...]}, each step one action. The actions are listed in .claude/skills/solidcraft-capture/
SKILL.md. Stills come from `ui.screenshot` (the window) or `ui.render` (the model only); clips are
`ui.screenshot` frames joined by ffmpeg. macOS draws no frame for a covered or minimised window, so
keep the app's window visible while a shot runs.

Exit codes: 0 ok, 1 a step failed, 2 usage, 3 environment (build, launch, missing tool).
"""

import argparse
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LEDGER = ROOT / "docs/solidcraft-port-ledger.json"
CACHE = Path.home() / ".cache/nuocad"
APPS = CACHE / "solidcraft-app"
CAPTURES = CACHE / "solidcraft-captures"
DEFAULT_REPO = Path.home() / "Projects/solidcraft"
DEFAULT_SIZE = (1280, 800)
# The app takes its control channel's token from this variable instead of making one
# (upstream docs/control-protocol.md "Token"); each launch gets a fresh secrets.token_hex(32).
CONTROL_AUTH_VAR = "SOLIDCRAFT_CONTROL_TOKEN"


class StepError(Exception):
    pass


class EnvError(Exception):
    pass


class UsageError(Exception):
    pass


def write_private(path, text):
    """A file only the user can read: session.json holds the app's control token."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(path, 0o600)


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def git(repo, *args, check=True):
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if check and r.returncode != 0:
        raise EnvError(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout.strip()


# -- building ---------------------------------------------------------------------------------


def resolve_rev(repo, rev):
    if not rev:
        rev = json.loads(LEDGER.read_text())["pin"]
    try:
        return git(repo, "rev-parse", "--verify", f"{rev}^{{commit}}")
    except EnvError:
        raise EnvError(f"{rev} is not a commit in {repo}; pull it first (git -C {repo} fetch)")


def build(repo, sha, verbose=False):
    """The app's binary at sha, built once and kept in APPS/<sha12>/."""
    kept = APPS / sha[:12] / "solidcraft"
    stamp = kept.parent / "rev"
    if kept.exists() and stamp.exists() and stamp.read_text().strip() == sha:
        return kept
    if not shutil.which("cargo"):
        raise EnvError("cargo is missing: install rustup from https://rustup.rs")
    target = Path(os.environ.get("CARGO_TARGET_DIR") or CACHE / "solidcraft-target")
    in_place = git(repo, "rev-parse", "HEAD") == sha and not git(repo, "status", "--porcelain", "--untracked-files=no")
    worktree = None
    if in_place:
        src = Path(repo)
    else:
        worktree = Path(tempfile.mkdtemp(prefix="solidcraft-capture-")) / "src"
        git(repo, "worktree", "add", "--detach", str(worktree), sha)
        src = worktree
        log(f"checked out {sha[:12]} into a throwaway worktree")
    try:
        log(f"building the solidcraft app at {sha[:12]} (CARGO_TARGET_DIR={target}); minutes the first time")
        env = dict(os.environ, CARGO_TARGET_DIR=str(target))
        built = target / "debug/solidcraft"
        built.unlink(missing_ok=True)  # never cache what an earlier revision's build left there
        cmd = ["cargo", "build", "--locked", "--offline", "-p", "solidcraft"]
        r = subprocess.run(cmd, cwd=src, env=env, stdout=None if verbose else subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if r.returncode != 0:
            tail = "\n".join((r.stdout or "").splitlines()[-25:])
            hint = f"cd {src} && cargo fetch --locked, then build again" if "offline" in (r.stdout or "") else "read the cargo output above"
            raise EnvError(f"cargo build failed at {sha[:12]}:\n{tail}\nfix: {hint}")
        if not built.exists():
            raise EnvError(f"cargo build succeeded but left no {built}")
        kept.parent.mkdir(parents=True, exist_ok=True)
        stamp.unlink(missing_ok=True)
        tmp = kept.with_name(".solidcraft.partial")
        shutil.copy2(built, tmp)
        os.replace(tmp, kept)
        (kept.parent / ".rev.partial").write_text(sha + "\n")
        os.replace(kept.parent / ".rev.partial", stamp)  # last: a copy cut short is never taken for a build
        return kept
    finally:
        if worktree:
            git(repo, "worktree", "remove", "--force", str(worktree), check=False)
            git(repo, "worktree", "prune", check=False)


# -- the app ----------------------------------------------------------------------------------


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Conn:
    """One authenticated control connection (one JSON line per request and per reply)."""

    def __init__(self, port, token):
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=3700)
        self.token, self.n, self.buf = token, 0, b""

    def call(self, method, params=None):
        self.n += 1
        msg = {"id": self.n, "method": method, "params": params or {}}
        if self.n == 1:
            msg["token"] = self.token
        self.sock.sendall((json.dumps(msg) + "\n").encode())
        while True:
            while b"\n" not in self.buf:
                chunk = self.sock.recv(1 << 16)
                if not chunk:
                    raise EnvError(f"the app closed the control connection during {method}")
                self.buf += chunk
            line, self.buf = self.buf.split(b"\n", 1)
            reply = json.loads(line)
            if reply.get("id") == self.n:  # event lines carry no id
                return reply

    def ok(self, method, params=None):
        r = self.call(method, params)
        if not r.get("ok"):
            raise StepError(f"{method} {json.dumps(params or {})}: {r.get('error')}")
        return r.get("result")

    def close(self):
        self.sock.close()


class App:
    """A fresh app with its own folders under `work`, the control channel on a free port."""

    def __init__(self, exe, work, start="empty", renderer=None):
        self.work = Path(work)
        self.port, self.token = free_port(), secrets.token_hex(32)
        dirs = {k: self.work / k for k in ("settings", "recovery", "crash", "control")}
        for d in dirs.values():
            d.mkdir(parents=True, exist_ok=True)
        env = dict(
            os.environ,
            SOLIDCRAFT_SETTINGS_DIR=str(dirs["settings"]),
            SOLIDCRAFT_RECOVERY_DIR=str(dirs["recovery"]),
            SOLIDCRAFT_CRASH_DIR=str(dirs["crash"]),
            SOLIDCRAFT_CONTROL_DIR=str(dirs["control"]),
            SOLIDCRAFT_UPDATE_CHECK="0",
            SOLIDCRAFT_NO_TELEMETRY="1",
            LANG="en_US.UTF-8",
        )
        env[CONTROL_AUTH_VAR] = self.token  # this launch's random control token (see Conn)
        if renderer:
            env["SOLIDCRAFT_RENDERER"] = renderer
        self.exe = str(exe)
        argv = [self.exe, "--control", str(self.port)]
        if start == "sample":
            argv.append("--sample")
        elif start and start != "empty":
            argv.append(str(Path(start).resolve()))
        self.log_path = self.work / "app.log"
        self.log = open(self.log_path, "w")
        self.p = subprocess.Popen(argv, env=env, stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True)
        self.pid = self.p.pid
        try:
            self.conn = self.wait_ready()
        except BaseException:
            if self.p.poll() is None:  # started but never answered: stop the process this script started
                self.p.kill()
                self.p.wait()
            self.log.close()
            raise

    def wait_ready(self):
        for _ in range(1800):
            if self.p.poll() is not None:
                raise EnvError(f"the app exited ({self.p.returncode}); see {self.log_path}")
            try:
                c = Conn(self.port, self.token)
                r = c.call("ui.inspect")
                if r.get("ok") and r.get("result", {}).get("viewport"):
                    return c
                c.close()
            except (OSError, EnvError):
                pass
            time.sleep(0.1)
        raise EnvError(f"the app did not answer on its control port within 3 minutes; see {self.log_path}")

    def session(self):
        return {"port": self.port, "token": self.token, "pid": self.pid, "exe": self.exe, "work": str(self.work)}

    def close(self):
        try:
            self.conn.call("app.quit", {"force": True, "ask": False})
            self.p.wait(10)
        except Exception:
            self.p.kill()
            self.p.wait()
        self.log.close()


def launch(exe, work, start, renderer):
    """An App in `work`; a launch that fails takes its folders with it."""
    try:
        return App(exe, work, start, renderer)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise


def prepare(c, size, pid):
    """The same starting window for every shot: `size` points, no start page, a settled view."""
    c.ok("ui.resize", {"width": size[0], "height": size[1]})
    for _ in range(100):
        vp = c.ok("ui.inspect").get("viewport") or [0, 0, 0, 0]
        if vp[0] + vp[2] >= size[0] - 10:
            break
        time.sleep(0.1)
    home = c.call("ui.home")
    if home.get("ok") and home.get("result", {}).get("open"):
        c.ok("ui.home", {"open": False})
    raise_window(pid)
    settle(c)


def raise_window(pid):
    """Bring this run's app to the front (macOS draws no frame for a covered window), by its PID:
    another SolidCraft, such as a live demo left open, has the same name. Best effort."""
    if sys.platform == "darwin":
        subprocess.run(
            ["osascript", "-e", f'tell application "System Events" to set frontmost of (first process whose unix id is {int(pid)}) to true'],
            capture_output=True,
        )


def settle(c, limit=120.0):
    """Wait until the camera, the tool, the drawn handles and any geometry preview stop changing."""
    last, still, t0 = None, 0, time.time()
    while time.time() - t0 < limit:
        time.sleep(0.1)
        state = c.ok("ui.inspect")
        current = json.dumps([state.get("camera"), state.get("tool"), state.get("dialog"), c.ok("ui.handles")], sort_keys=True)
        busy = (state.get("preview") or {}).get("busy", False) or state.get("file_busy", False)
        still = still + 1 if current == last and not busy else 0
        last = current
        if still >= 3:
            return
    raise StepError(f"the window did not settle within {limit:.0f} s")


def point(c, target):
    """A screen point: [x, y] as given, a handle name, or a ui.at target ({"world": [x, y, z]}, {"sketch": [x, y]}...)."""
    if isinstance(target, str):
        return handle_point(c, target)
    if isinstance(target, dict):
        p = c.ok("ui.at", target)
        return p[0], p[1]
    return target[0], target[1]


def handle_point(c, name, tries=50):
    """The screen point of a drawn handle (ui.handles), waiting a few frames for it to appear."""
    for _ in range(tries):
        for h in c.ok("ui.handles"):
            if h["name"] == name:
                return h["x"], h["y"]
        time.sleep(0.1)
    near = sorted({h["name"] for h in c.ok("ui.handles") if name.split(":")[0] in h["name"]})[:20]
    raise StepError(f"no handle {name!r} is drawn; similar: {near}")


# -- recording --------------------------------------------------------------------------------


class Recorder:
    """Window frames from ui.screenshot on a connection of its own, at most `fps` a second."""

    def __init__(self, port, token, frames, fps):
        self.conn, self.frames, self.fps = Conn(port, token), Path(frames), fps
        self.frames.mkdir(parents=True, exist_ok=True)
        self.times, self.stop_flag, self.error = [], threading.Event(), None
        self.t = threading.Thread(target=self.run, daemon=True)
        self.t.start()

    def run(self):
        try:
            while not self.stop_flag.is_set():
                t = time.time()
                path = self.frames / f"{len(self.times):06d}.png"
                r = self.conn.call("ui.screenshot", {"path": str(path)})
                if not r.get("ok"):
                    raise StepError(f"ui.screenshot: {r.get('error')} (is the window covered or minimised?)")
                self.times.append(t)
                time.sleep(max(0.0, 1.0 / self.fps - (time.time() - t)))
        except Exception as e:  # reported by stop()
            self.error = e

    def stop(self, out, gif_width=None):
        self.stop_flag.set()
        self.t.join()
        self.conn.close()
        try:
            return self.encode(out, gif_width)
        finally:
            shutil.rmtree(self.frames, ignore_errors=True)

    def encode(self, out, gif_width):
        if self.error:
            raise self.error
        if len(self.times) < 2:
            raise StepError("the clip has fewer than two frames")
        # Each frame lasts until the next one was taken: the clip plays in real time.
        lines = []
        for i, t in enumerate(self.times):
            lines.append(f"file '{self.frames / f'{i:06d}.png'}'")
            lines.append(f"duration {(self.times[i + 1] - t) if i + 1 < len(self.times) else 1.0 / self.fps:.4f}")
        lines.append(f"file '{self.frames / f'{len(self.times) - 1:06d}.png'}'")
        concat = self.frames / "concat.txt"
        concat.write_text("\n".join(lines) + "\n")
        ffmpeg(["-f", "concat", "-safe", "0", "-i", str(concat), "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30",
                "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out)])
        written = [out]
        if gif_width:
            gif = out.with_suffix(".gif")
            ffmpeg(["-i", str(out), "-vf", f"fps=10,scale={gif_width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4", str(gif)])
            written.append(gif)
        return written


def ffmpeg(args):
    if not shutil.which("ffmpeg"):
        raise EnvError("ffmpeg is missing: brew install ffmpeg")
    r = subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise StepError(f"ffmpeg failed: {r.stderr.strip()[-800:]}")


def crop_png(path, crop, scale):
    if not shutil.which("ffmpeg"):
        raise EnvError("ffmpeg is missing (a crop needs it): brew install ffmpeg")
    x, y, w, h = (round(v * scale) for v in crop)
    tmp = path.with_suffix(".full.png")
    path.rename(tmp)
    try:
        ffmpeg(["-i", str(tmp), "-vf", f"crop={w}:{h}:{x}:{y}", str(path)])
    except BaseException:
        tmp.replace(path)  # the uncropped still keeps its name
        raise
    tmp.unlink()


# -- shots ------------------------------------------------------------------------------------


ACTIONS = ("execute", "batch", "start", "click", "drag", "key", "text", "camera", "wait", "settle", "still", "render", "record", "replay", "orbit", "control")


def run_step(c, app, step, out, state):
    """One step of a shot. Returns the files it wrote."""
    kind = [k for k in ACTIONS if k in step]
    if len(kind) != 1:
        raise StepError(f"a step needs exactly one of {', '.join(ACTIONS)}: {json.dumps(step)}")
    kind = kind[0]
    v = step[kind]
    if kind == "execute":
        result = c.ok("engine.execute", {"command": v, "params": step.get("params", {})})
        settle(c)
        return [], result
    if kind == "batch":
        r = c.ok("engine.batch", {"commands": v, "rollback": step.get("rollback", True)})
        if r.get("failed"):
            raise StepError(f"engine.batch failed at step {r['failed']['index']} ({r['failed']['command']}): {r['failed']['error']}")
        settle(c)
        return [], r
    if kind == "start":
        r = c.ok("ui.start", {"command": v, "params": step.get("params", {})})
        settle(c)
        return [], r
    if kind == "click":
        x, y = point(c, v)
        params = {"x": x, "y": y, **{k: step[k] for k in ("button", "shift", "ctrl", "double") if k in step}}
        r = c.ok("ui.click", params)
        settle(c)
        return [], r
    if kind == "drag":
        (x0, y0), (x1, y1) = (point(c, p) for p in v)
        r = c.ok("ui.drag", {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "steps": step.get("steps", 20)})
        settle(c)
        return [], r
    if kind == "key":
        mods = {k: step[k] for k in ("cmd", "ctrl", "shift", "alt") if k in step}
        # Pressed and released in one frame, a value box misses the key: two input frames.
        c.ok("ui.key", {"key": v, "pressed": True, **mods})
        time.sleep(0.1)
        r = c.ok("ui.key", {"key": v, "pressed": False, **mods})
        settle(c)
        return [], r
    if kind == "text":
        r = c.ok("ui.text", {"text": v})
        settle(c)
        return [], r
    if kind == "camera":
        r = c.ok("ui.camera", v)
        settle(c)
        return [], r
    if kind == "wait":
        time.sleep(float(v))
        return [], None
    if kind == "settle":
        settle(c, 120.0 if v is True or v is None else float(v))  # 1 == True in Python: test identity
        return [], None
    if kind == "still":
        path = inside(out, v)
        raise_window(app.pid)
        r = c.ok("ui.screenshot", {"path": str(path)})
        if step.get("crop"):
            scale = step.get("crop_scale") or png_width(path) / state["size"][0]
            crop_png(path, step["crop"], scale)
        return [path], r
    if kind == "render":
        path = inside(out, v)
        params = {"path": str(path), **{k: step[k] for k in ("width", "height", "grid", "axes", "labels") if k in step}}
        return [path], c.ok("ui.render", params)
    if kind == "record":
        if v == "start":
            raise_window(app.pid)
            state["rec"] = Recorder(app.port, app.token, out / ".frames", step.get("fps", 10))
            state["rec_file"] = inside(out, step.get("file", "clip.mp4"))
            state["rec_gif"] = step.get("gif_width")
            return [], None
        if v == "stop":
            rec = state.pop("rec", None)
            if not rec:
                raise StepError('record "stop" without a "start"')
            time.sleep(step.get("hold", 0.5))
            gif = step.get("gif_width", state.pop("rec_gif"))
            return rec.stop(state.pop("rec_file"), gif), None
        raise StepError(f'record takes "start" or "stop", not {v!r}')
    if kind == "replay":
        return [], replay(c, app, {} if v is True else v)
    if kind == "orbit":
        o = {} if v is True else v
        orbit_for(app, float(o.get("seconds", 8)), float(o.get("angle", 6.2832)) / float(o.get("seconds", 8)))
        return [], None
    if kind == "control":
        return [], c.ok(v, step.get("params", {}))
    raise AssertionError(kind)


def orbit_for(app, seconds, rate, stop=None):
    """Turn the camera about its target at `rate` radians a second for `seconds` (or until `stop`)."""
    c = Conn(app.port, app.token)
    yaw0, t0 = c.ok("ui.inspect")["camera"]["yaw"], time.time()
    while time.time() - t0 < seconds and not (stop and stop.is_set()):
        c.ok("ui.camera", {"yaw": yaw0 + rate * (time.time() - t0)})
        time.sleep(0.03)
    c.close()


def replay(c, app, o):
    """Play the design's timeline from empty to finished (the History bar's roll-to) in `steps` even
    steps over `seconds`, the camera turning at `orbit` radians a second meanwhile."""
    n = c.ok("engine.execute", {"command": "timeline.roll_to", "params": {}})["features"]
    steps, seconds = min(int(o.get("steps", n)), n), float(o.get("seconds", 15))
    c.ok("engine.execute", {"command": "timeline.roll_to", "params": {"position": 0}})
    time.sleep(1.0)
    stop, spin = threading.Event(), None
    if o.get("orbit"):
        spin = threading.Thread(target=orbit_for, args=(app, 1e9, float(o["orbit"]), stop), daemon=True)
        spin.start()
    t0 = time.time()
    try:
        for i in range(1, steps + 1):
            pos = round(n * i / steps)
            c.ok("engine.execute", {"command": "timeline.roll_to", "params": {"position": pos} if pos < n else {}})
            time.sleep(max(0.0, t0 + seconds * i / steps - time.time()))
        time.sleep(float(o.get("hold", 2)))
    finally:
        stop.set()
        if spin:
            spin.join()
    return {"features": n, "steps": steps}


def inside(out, name):
    """`out / name`, refused when the name leads out of the capture folder."""
    path = (out / name).resolve()
    if not path.is_relative_to(out.resolve()) or path == out.resolve():
        raise StepError(f"{name!r} leaves the capture folder")
    return path


def load_shot(path):
    """The shot file, checked before any app starts: malformed input is a usage error."""
    try:
        shot = json.loads(Path(path).read_text())
    except OSError as e:
        raise UsageError(f"cannot read the shot {path}: {e.strerror}")
    except json.JSONDecodeError as e:
        raise UsageError(f"the shot {path} is not JSON: {e}")
    if not isinstance(shot, dict) or not isinstance(shot.get("steps"), list) or not all(isinstance(x, dict) for x in shot["steps"]):
        raise UsageError(f'the shot {path} needs "steps": a list of step objects')
    name = shot.get("name") or Path(path).stem
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name):
        raise UsageError(f"the shot's name {name!r} must be letters, digits, '.', '_' or '-'")
    size = shot.get("size", DEFAULT_SIZE)
    if not (isinstance(size, (list, tuple)) and len(size) == 2 and all(isinstance(v, int) and v > 0 for v in size)):
        raise UsageError(f'the shot\'s "size" must be [width, height] in points, not {size!r}')
    return shot, name


def claim_out(out):
    """Empty `out` for a new capture: only a folder of this script's own (it has capture.json)."""
    if out.exists():
        if (out / "session.json").exists():
            raise UsageError(f"{out} holds an app that is still open: scripts/solidcraft-capture.py close {out}")
        if any(out.iterdir()) and not (out / "capture.json").exists():
            raise UsageError(f"refusing to overwrite {out}: not a capture folder (no capture.json)")
        shutil.rmtree(out)
    out.mkdir(parents=True)


def png_width(path):
    with open(path, "rb") as f:
        head = f.read(24)
    return int.from_bytes(head[16:20], "big")


def run_shot(args):
    shot_path = Path(args.shot)
    shot, name = load_shot(shot_path)
    repo = Path(args.repo).expanduser()
    if args.app:
        exe, sha = Path(args.app), args.rev or "unknown"
    else:
        sha = resolve_rev(repo, args.rev)
        exe = build(repo, sha, args.verbose)
    out = Path(args.out).expanduser() if args.out else CAPTURES / sha[:12] / name
    claim_out(out)
    out = out.resolve()  # step files are resolved paths (inside()); the manifest names them relative to this
    size = tuple(shot.get("size", DEFAULT_SIZE))
    shot_rel = str(shot_path.resolve().relative_to(ROOT)) if shot_path.resolve().is_relative_to(ROOT) else str(shot_path.resolve())
    # Written first, so the folder is known as a capture even when the run dies.
    (out / "capture.json").write_text(json.dumps({"shot": shot_rel, "rev": sha, "files": [], "failed": "running"}, indent=2) + "\n")
    start = shot.get("start", "empty")
    if start not in ("empty", "sample"):
        start = str((shot_path.parent / start).resolve())
    work = Path(tempfile.mkdtemp(prefix="solidcraft-app-"))
    app = launch(exe, work, start, args.renderer)
    written, state, failed, lost_app = [], {"size": size}, None, False
    try:
        c = app.conn
        version = (c.call("control.capabilities").get("result") or {}).get("version")
        prepare(c, size, app.pid)
        if args.live is not None or shot.get("cursor"):
            # Upstream's agent cursor: each command glides to its toolbar button and picks first.
            c.ok("ui.agent_cursor", {"show": True, "speed": 1})
        for i, step in enumerate(shot["steps"]):
            log(f"  step {i + 1}/{len(shot['steps'])}: {step.get('note') or json.dumps(step)[:100]}")
            try:
                files, _ = run_step(c, app, step, out, state)
                if args.live:
                    time.sleep(args.live)
            except (StepError, EnvError, OSError, ValueError, TypeError, KeyError) as e:
                # EnvError and OSError: ffmpeg missing, the app gone (exit 3); the rest: a malformed step (exit 1).
                lost_app = isinstance(e, (EnvError, OSError, json.JSONDecodeError))
                malformed = not lost_app and not isinstance(e, StepError)
                failed = {"index": i, "step": step, "error": f"malformed step ({type(e).__name__}: {e})" if malformed else str(e)}
                path = out / f"failed-step-{i + 1}.png"
                try:
                    if c.call("ui.screenshot", {"path": str(path)}).get("ok"):
                        written.append(path)
                        failed["screenshot"] = str(path)
                except (EnvError, OSError):
                    pass
                break
            written += files
        if "rec" in state:  # a clip the shot left recording, or one a failed step cut short
            rec = state.pop("rec")
            try:
                written += rec.stop(state.pop("rec_file"), state.pop("rec_gif"))
            except (StepError, EnvError, OSError) as e:
                if failed:
                    failed["clip"] = str(e)
                else:
                    failed = {"index": len(shot["steps"]), "step": {"record": "stop"}, "error": str(e)}
    finally:
        if args.keep_open or args.live is not None:
            write_private(out / "session.json", json.dumps(app.session(), indent=2) + "\n")
            app.conn.close()
            log(f"the app stays open (pid {app.pid}): quit it in its window, or scripts/solidcraft-capture.py close {out}")
        else:
            app.close()
            shutil.rmtree(work, ignore_errors=True)
    manifest = {
        "shot": shot_rel,
        "rev": sha,
        "version": version,
        "size": list(size),
        "taken": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "platform": sys.platform,
        "files": [str(p.relative_to(out)) for p in written],
        "failed": failed,
        "licence": "upstream UI with its brand-licensed icons: show in chats and reviews, never commit (porting guide §2.6)",
    }
    (out / "capture.json").write_text(json.dumps(manifest, indent=2) + "\n")
    for p in written:
        print(p)
    if failed:
        log(f"step {failed['index'] + 1} failed: {failed['error']}")
        return 3 if lost_app else 1
    log(f"{len(written)} file(s) in {out} (solidcraft {version} at {sha[:12]})")
    return 0


# -- explore ----------------------------------------------------------------------------------


def cmd_open(args):
    repo = Path(args.repo).expanduser()
    sha = args.rev if args.app else resolve_rev(repo, args.rev)
    exe = Path(args.app) if args.app else build(repo, sha, args.verbose)
    work = Path(tempfile.mkdtemp(prefix="solidcraft-app-"))
    app = launch(exe, work, args.start, args.renderer)
    try:
        prepare(app.conn, DEFAULT_SIZE, app.pid)
    except BaseException:
        app.close()
        shutil.rmtree(work, ignore_errors=True)
        raise
    app.conn.close()
    app.log.close()
    write_private(work / "session.json", json.dumps(app.session(), indent=2) + "\n")
    print(work)
    return 0


def load_session(d):
    p = Path(d) / "session.json"
    if not p.exists():
        raise EnvError(f"no session.json in {d}: start one with `open` or `shot --keep-open`")
    return json.loads(p.read_text())


def cmd_ctl(args):
    s = load_session(args.session)
    c = Conn(s["port"], s["token"])
    r = c.call(args.method, json.loads(args.params) if args.params else {})
    c.close()
    print(json.dumps(r, indent=2))
    return 0 if r.get("ok") else 1


def is_session_app(s):
    """True while the session's PID still runs the app it started: the same executable on the same
    control port. A PID the system gave to another process since is never ours to signal."""
    r = subprocess.run(["ps", "-p", str(int(s["pid"])), "-o", "command="], capture_output=True, text=True)
    command = r.stdout.strip()
    return bool(command) and s.get("exe", "\0") in command and f"--control {int(s['port'])}" in command


def cmd_close(args):
    s = load_session(args.session)
    try:
        c = Conn(s["port"], s["token"])
        c.call("app.quit", {"force": True, "ask": False})
        c.close()
    except (OSError, EnvError):
        pass
    for _ in range(100):
        if not is_session_app(s):
            break
        time.sleep(0.1)
    else:
        os.kill(int(s["pid"]), 15)  # still the app this script started: by PID, never by name
    (Path(args.session) / "session.json").unlink(missing_ok=True)
    work = Path(s["work"])
    if work.name.startswith("solidcraft-app-"):  # the app's own folders; with `open`, the session folder too
        shutil.rmtree(work, ignore_errors=True)
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__.split("\n\n", 1)[1])
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p):
        p.add_argument("--repo", default=str(DEFAULT_REPO), help="upstream checkout (default ~/Projects/solidcraft)")
        p.add_argument("--rev", help="upstream revision (default: the ledger pin)")
        p.add_argument("--app", help="use this solidcraft binary instead of building one")
        p.add_argument("--renderer", help="SOLIDCRAFT_RENDERER for the app (e.g. cpu); default: the app's choice")
        p.add_argument("--verbose", action="store_true", help="show cargo output")

    p = sub.add_parser("build", help="build the app at a revision and print the binary's path")
    common(p)
    p = sub.add_parser("shot", help="run a shot file")
    p.add_argument("shot")
    p.add_argument("--out", help="output folder (default ~/.cache/nuocad/solidcraft-captures/<rev12>/<name>)")
    p.add_argument("--keep-open", action="store_true", help="leave the app running afterwards (writes session.json)")
    p.add_argument("--live", type=float, nargs="?", const=1.5, metavar="PAUSE",
                   help="a demo to watch: the agent cursor on, PAUSE seconds (default 1.5) after each step, the app left open")
    common(p)
    p = sub.add_parser("open", help="start an app to explore; prints its session folder")
    p.add_argument("--start", default="empty", help="empty, sample or a design path")
    common(p)
    p = sub.add_parser("ctl", help="send one control request to an open app")
    p.add_argument("session")
    p.add_argument("method")
    p.add_argument("params", nargs="?")
    p = sub.add_parser("close", help="quit an app that open or shot --keep-open started")
    p.add_argument("session")
    args = ap.parse_args()
    try:
        if args.cmd == "build":
            repo = Path(args.repo).expanduser()
            print(build(repo, resolve_rev(repo, args.rev), args.verbose))
            return 0
        return {"shot": run_shot, "open": cmd_open, "ctl": cmd_ctl, "close": cmd_close}[args.cmd](args)
    except (UsageError, json.JSONDecodeError) as e:
        log(f"error: {e}")
        return 2
    except EnvError as e:
        log(f"error: {e}")
        return 3
    except OSError as e:  # a missing app binary, a dropped connection
        log(f"error: {e}")
        return 3
    except StepError as e:
        log(f"error: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
