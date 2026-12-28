#!/usr/bin/env python3
"""A stand-in for upstream's desktop app in the solidcraft-capture.py fixtures: it serves the control
protocol (one JSON line per request and per reply, the launch's token on a connection's first request)
on the port `--control PORT` names, answers the methods the capture script sends, and writes a
JSON line per request to $FAKE_APP_LOG. No window, no geometry, no cargo.

Knobs: FAKE_APP_EXIT=1 exits before listening (a crashing launch); the method `fake.restless` makes
the camera move on every later ui.inspect, so the window never settles.
The method `fake.roll_fails` makes every later timeline.roll_to to a position above 0 fail.
Engine commands: `fail` fails, `timeline.roll_to` has 3 features, anything else succeeds.
Handles: `toolbar:solid.fillet` and `tab:MODEL`.
"""

import json
import os
import socket
import struct
import sys
import threading
import time
import zlib

if os.environ.get("FAKE_APP_EXIT") == "1":
    print("fake app: told to exit", file=sys.stderr)
    sys.exit(7)

port = int(sys.argv[sys.argv.index("--control") + 1])
token = os.environ["SOLIDCRAFT_CONTROL_TOKEN"]
log_path = os.environ.get("FAKE_APP_LOG")
lock = threading.Lock()
state = {"size": [800, 500], "yaw": 0.0, "home": True, "tool": None, "restless": False, "roll_fails": False}


def log(entry):
    if log_path:
        with lock, open(log_path, "a") as f:
            f.write(json.dumps(entry, sort_keys=True) + "\n")


def end_with_the_fixtures():
    """Ends this process once the folder of $FAKE_APP_LOG is gone: a run that is ended early cannot reach it, as the capture
    script starts the app in a session of its own."""
    while os.path.isdir(os.path.dirname(log_path)):
        time.sleep(0.5)
    os._exit(0)


if log_path:
    threading.Thread(target=end_with_the_fixtures, daemon=True).start()


def png(path, w, h):
    """A grey w x h RGB PNG (twice the window's points, as a Retina screenshot is)."""
    raw = b"".join(b"\x00" + b"\x40\x40\x48" * w for _ in range(h))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def answer(method, p):
    w, h = state["size"]
    if method == "ui.inspect":
        if state["restless"]:
            state["yaw"] += 0.01
        return {"viewport": [0.0, 34.0, float(w), float(h - 34)], "camera": {"yaw": state["yaw"]}, "tool": state["tool"], "dialog": None, "preview": {"busy": False}, "file_busy": False}
    if method == "ui.handles":
        return [{"name": "toolbar:solid.fillet", "x": 120.0, "y": 50.0}, {"name": "tab:MODEL", "x": 60.0, "y": 20.0}]
    if method == "ui.resize":
        state["size"] = [int(p["width"]), int(p["height"])]
        return {}
    if method == "ui.home":
        if "open" in p:
            state["home"] = bool(p["open"])
        return {"open": state["home"]}
    if method == "control.capabilities":
        return {"version": "0.0.0-fake"}
    if method == "ui.camera":
        if "yaw" in p:
            state["yaw"] = float(p["yaw"])
        return {"yaw": state["yaw"]}
    if method == "ui.at":
        return [100.0, 200.0]
    if method in ("ui.screenshot", "ui.render"):
        pw, ph = (int(p.get("width", w)), int(p.get("height", h))) if method == "ui.render" else (2 * w, 2 * h)
        png(p["path"], pw, ph)
        return {"path": p["path"], "width": pw, "height": ph}
    if method == "ui.start":
        state["tool"] = p.get("command")
        return {"tool": state["tool"]}
    if method == "engine.execute":
        cmd = p.get("command")
        if cmd == "fail":
            raise ValueError("fail: the fake app refuses this command")
        if cmd == "timeline.roll_to":
            if state["roll_fails"] and "position" in p.get("params", {}) and p["params"]["position"] > 0:
                raise ValueError("timeline.roll_to: the fake app refuses to roll forward")
            return {"features": 3, "marker": p.get("params", {}).get("position", 3)}
        return {"command": cmd}
    if method == "engine.batch":
        for i, c in enumerate(p.get("commands", [])):
            if c.get("command") == "fail":
                return {"completed": i, "results": [], "undone": True, "failed": {"index": i, "command": "fail", "error": "refused"}}
        return {"completed": len(p.get("commands", [])), "results": []}
    if method == "fake.restless":
        state["restless"] = True
        return {}
    if method == "fake.roll_fails":
        state["roll_fails"] = True
        return {}
    if method in ("ui.click", "ui.drag", "ui.key", "ui.text", "ui.agent_cursor", "ui.set", "ui.prefs"):
        return {}
    raise ValueError(f"unknown method `{method}`")


def serve(conn):
    authed, buf = False, b""
    with conn:
        while True:
            while b"\n" not in buf:
                chunk = conn.recv(1 << 16)
                if not chunk:
                    return
                buf += chunk
            line, buf = buf.split(b"\n", 1)
            req = json.loads(line)
            if not authed:
                if req.get("token") != token:
                    conn.sendall((json.dumps({"id": req.get("id"), "ok": False, "error": "unauthorized: wrong token"}) + "\n").encode())
                    return
                authed = True
            method, params = req.get("method"), req.get("params") or {}
            log({"method": method, "params": params})
            if method == "app.quit":
                conn.sendall((json.dumps({"id": req["id"], "ok": True, "result": {"quitting": True}}) + "\n").encode())
                os._exit(0)
            try:
                reply = {"id": req["id"], "ok": True, "result": answer(method, params)}
            except (ValueError, KeyError) as e:
                reply = {"id": req["id"], "ok": False, "error": str(e)}
            conn.sendall((json.dumps(reply) + "\n").encode())


log({"argv": sys.argv[1:], "env": {k: v for k, v in os.environ.items() if k.startswith("SOLIDCRAFT_") and "TOKEN" not in k}})
srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen()
while True:
    c, _ = srv.accept()
    threading.Thread(target=serve, args=(c,), daemon=True).start()
