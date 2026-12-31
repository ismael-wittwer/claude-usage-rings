#!/usr/bin/env python3
"""Claude Usage Rings: collects local token logs and plan percentages.

Reads  ~/.claude/projects/**/*.jsonl  (only the appended part on later runs)
       `claude -p /usage`             (no tokens are spent)
Writes usage.db, data.json and dashboard.html next to this file.
"""
import json, os, re, sqlite3, subprocess, sys, time, shutil
from datetime import datetime, timedelta

HOME = os.path.dirname(os.path.abspath(__file__))
LOGS = os.path.join(os.path.expanduser("~"), ".claude", "projects")
DB = os.path.join(HOME, "usage.db")
KEEP_DAYS = 22          # logs older than this are not read
SNAP_EVERY = 240        # seconds between plan readings
WEEK = 7 * 86400

# USD per million tokens: input, 5 min cache write, 1 h cache write, cache read, output.
# platform.claude.com/docs/en/about-claude/pricing, read 2026-12-30. Only the ratios matter.
PRICES = [
    ("fable-5-2", (8, 10, 16, .2, 40)), ("fable", (10, 12.5, 20, .25, 50)),
    ("opus-5-6", (4, 5, 8, .2, 20)), ("opus-5-5", (4, 5, 8, .2, 20)), ("opus", (5, 6.25, 10, .5, 25)),
    ("sonnet-5", (2, 2.5, 4, .1, 10)), ("sonnet", (3, 3.75, 6, .3, 15)),
    ("haiku-5", (.1, .125, .2, .01, .5)), ("haiku", (1, 1.25, 2, .1, 5)),
]


def price(model):
    for key, p in PRICES:
        if key in model:
            return p
    return (4, 5, 8, .2, 20)


def units(model, inp, cw5, cw1, cr, out):
    p = price(model)
    if "haiku-5" in model and inp + cw5 + cw1 + cr > 100_000:
        p = tuple(x * 5 for x in p)
    return (inp * p[0] + cw5 * p[1] + cw1 * p[2] + cr * p[3] + out * p[4]) / 1e6


def connect():
    db = sqlite3.connect(DB, timeout=60)
    db.executescript("""
      create table if not exists msg(id text primary key, ts real, model text, project text,
        inp int, cw5 int, cw1 int, cr int, out int);
      create index if not exists msg_ts on msg(ts);
      create table if not exists file(path text primary key, pos int);
      create table if not exists snap(ts real, label text, pct real, reset real);
    """)
    return db


def scan(db):
    """Read new complete lines of every recent log."""
    cutoff = time.time() - KEEP_DAYS * 86400
    pos = dict(db.execute("select path,pos from file"))
    for root, _, files in os.walk(LOGS):
        for name in files:
            if not name.endswith(".jsonl"):
                continue
            path = os.path.join(root, name)
            try:
                st = os.stat(path)
            except OSError:
                continue
            start = pos.get(path, 0)
            if st.st_mtime < cutoff or st.st_size == start:
                continue
            if st.st_size < start:
                start = 0
            rows, done = [], start
            with open(path, "rb") as f:
                f.seek(start)
                for line in f:
                    if not line.endswith(b"\n"):
                        break
                    done += len(line)
                    if b'"usage"' not in line or b'"assistant"' not in line:
                        continue
                    try:
                        d = json.loads(line)
                        m = d["message"]
                        u = m["usage"]
                        model = m.get("model", "")
                        if d.get("type") != "assistant" or not model.startswith("claude"):
                            continue
                        ts = datetime.fromisoformat(d["timestamp"].replace("Z", "+00:00")).timestamp()
                        if ts < cutoff:
                            continue
                        cc = u.get("cache_creation") or {}
                        cw1 = cc.get("ephemeral_1h_input_tokens", 0)
                        cw5 = max((u.get("cache_creation_input_tokens") or 0) - cw1, 0)
                        cwd = (d.get("cwd") or "").replace("\\", "/")
                        cwd = cwd.split("/.claude/worktrees/")[0]
                        project = "(temporary folders)" if "/Temp/" in cwd else (cwd.rstrip("/").split("/")[-1] or "?")
                        rows.append((m.get("id") or d.get("uuid"), ts, model, project,
                                     u.get("input_tokens", 0), cw5, cw1,
                                     u.get("cache_read_input_tokens") or 0, u.get("output_tokens", 0)))
                    except (KeyError, ValueError, TypeError):
                        continue
            # A reply is logged several times while it streams, and forked sessions copy history.
            db.executemany("""insert into msg values(?,?,?,?,?,?,?,?,?)
                on conflict(id) do update set out=max(out,excluded.out), ts=min(ts,excluded.ts)""", rows)
            db.execute("insert or replace into file values(?,?)", (path, done))
            db.commit()


def parse_reset(text, now):
    """'Jan 4, 2027, 7pm (Europe/Zurich)', '7:30pm (...)', in this computer's time zone."""
    text = re.sub(r"\s*\(.*\)\s*$", "", text).replace(" at ", ", ").strip()
    today = datetime.fromtimestamp(now)
    for fmt in ("%b %d, %Y, %I%p", "%b %d, %Y, %I:%M%p", "%b %d, %I%p", "%b %d, %I:%M%p", "%I%p", "%I:%M%p"):
        try:
            t = datetime.strptime(text, fmt)
        except ValueError:
            continue
        if "%b" not in fmt:
            t = t.replace(year=today.year, month=today.month, day=today.day)
            if t.timestamp() < now:
                t += timedelta(days=1)
        elif "%Y" not in fmt:
            t = t.replace(year=today.year)
            if t.timestamp() < now - 86400:
                t = t.replace(year=today.year + 1)
        return t.timestamp()
    return None


def snapshot(db, force=False):
    """Store the plan percentages Claude Code reports. Returns an error text or None."""
    now = time.time()
    last = db.execute("select max(ts) from snap").fetchone()[0] or 0
    if not force and now - last < SNAP_EVERY:
        return None
    exe = shutil.which("claude") or os.path.expanduser("~/.local/bin/claude.exe")
    try:
        r = subprocess.run([exe, "-p", "/usage", "--output-format", "json", "--no-session-persistence"],
                           cwd=HOME, capture_output=True, text=True, encoding="utf-8", timeout=90,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = json.loads(r.stdout)
        if out.get("num_turns"):
            return "/usage was answered by the model, not by the command; reading skipped."
        found = re.findall(r"^Current ([^:\n]+): (\d+(?:\.\d+)?)% used.*?resets (.+?)\s*$", out["result"], re.M)
    except FileNotFoundError:
        return "Claude Code was not found. Install it, sign in, then press Refresh."
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as e:
        return f"Could not read the plan limits ({type(e).__name__})."
    rows = [(now, label.strip(), float(p), parse_reset(reset, now)) for label, p, reset in found]
    rows = [x for x in rows if x[3]]
    if not rows:
        return "Claude Code returned no plan limits. Check that it is signed in with a Claude plan."
    db.executemany("insert into snap values(?,?,?,?)", rows)
    db.commit()
    return None


def compute(db, now, error):
    latest = db.execute("select max(ts) from snap").fetchone()[0]
    if latest is None:
        return {"generated": now, "error": error or "No plan reading yet."}
    limits = [{"label": l, "pct": p, "reset": r} for l, p, r in
              db.execute("select label,pct,reset from snap where ts=?", (latest,))]
    weekly = next((x for x in limits if x["label"].startswith("week (all")), limits[0])
    reset, used = weekly["reset"], weekly["pct"]
    start = reset - WEEK

    msgs = [(ts, model, project, units(model, a, b, c, d, e), a + b + c + d + e, e)
            for ts, model, project, a, b, c, d, e in db.execute(
                "select ts,model,project,inp,cw5,cw1,cr,out from msg order by ts")]

    def total(a, b):
        return sum(m[3] for m in msgs if a <= m[0] < b)

    in_window = total(start, latest + 1)
    k = used / in_window if in_window > 0 else 0          # percent of the weekly limit per unit
    snaps = db.execute("select ts,pct,reset from snap where label=? order by ts", (weekly["label"],)).fetchall()

    def window_of(t):
        s = start + ((t - start) // WEEK) * WEEK
        return s, s + WEEK

    def used_at(t):
        """Percent used of t's window at time t: a plan reading close by, else estimated."""
        s, e = window_of(t)
        near = [(abs(ts - t), p) for ts, p, r in snaps if abs(r - e) < 3600 and abs(ts - t) <= 1800]
        if near:
            return min(near)[1], True
        return min(total(s, t) * k, 100.0), False

    # Calendar days of this plan week, plus earlier days that have real plan readings.
    # Earlier weeks are never estimated: this week's scale does not have to hold for them.
    days = []
    midnight = datetime.fromtimestamp(now).replace(hour=0, minute=0, second=0, microsecond=0)
    tomorrow = (midnight + timedelta(days=1)).timestamp()
    d0 = midnight - timedelta(days=13)
    while d0.timestamp() < reset:
        a, b = d0.timestamp(), (d0 + timedelta(days=1)).timestamp()
        date, d0 = d0.strftime("%Y-%m-%d"), d0 + timedelta(days=1)
        if b <= start:
            s, e = window_of(a)
            u0, m0 = used_at(a)
            u1, m1 = used_at(b - 1)
            if not (m0 and m1 and b <= e):
                continue
            ration, spent, measured, state = (100 - u0) * (b - a) / (e - a), max(u1 - u0, 0), True, "past"
        elif a > now:
            ration = max(100 - used, 0) * (min(b, reset) - a) / max(reset - tomorrow, 1)
            spent, measured, state = 0.0, True, "planned"
        else:
            t = max(a, start)
            u0, m0 = used_at(t) if t > start else (0.0, True)
            u1, m1 = (used, True) if b > now else used_at(b - 1)
            ration = max(100 - u0, 0) * (min(b, reset) - t) / (reset - t)
            spent, measured = max(u1 - u0, 0), m0 and m1
            state = "today" if b > now else "past"
        day = [m for m in msgs if max(a, start if b > start else a) <= m[0] < b]
        days.append({"date": date, "state": state, "ration": ration, "used": spent,
                     "measured": measured, "tokens": sum(m[4] for m in day),
                     "output": sum(m[5] for m in day), "requests": len(day)})

    hours_left = max((reset - now) / 3600, 0)
    remaining = max(100 - used, 0)
    speeds = []
    for label, secs in (("Last hour", 3600), ("Last 6 hours", 6 * 3600), ("Last 24 hours", 86400),
                        ("This week so far", max(now - start, 3600))):
        rate = total(now - secs, now + 1) * k / (secs / 3600)
        out = now + remaining / rate * 3600 if rate > 0 else None
        speeds.append({"label": label, "rate": rate, "empty": out,
                       "atReset": used + rate * hours_left,
                       "tokensPerHour": sum(m[4] for m in msgs if m[0] >= now - secs) / (secs / 3600)})

    hourly, run, i = [], 0.0, 0
    window = [m for m in msgs if m[0] >= start]
    scale = used / sum(m[3] for m in window) if window else 0
    h = start
    while h < now:
        step = min(h + 3600, now)
        add = 0.0
        while i < len(window) and window[i][0] <= step:
            add += window[i][3]
            i += 1
        run += add * scale
        hourly.append([step, round(run, 3)])
        h += 3600

    last48 = []
    base = int(now // 3600) * 3600
    for n in range(47, -1, -1):
        a = base - n * 3600
        last48.append([a, total(a, a + 3600) * k])

    def breakdown(idx):
        agg = {}
        for m in window:
            x = agg.setdefault(m[idx], [0.0, 0, 0])
            x[0] += m[3]
            x[1] += m[4]
            x[2] += 1
        rows = sorted(agg.items(), key=lambda kv: -kv[1][0])
        if len(rows) > 7:
            rest = [sum(v[j] for _, v in rows[6:]) for j in range(3)]
            rows = rows[:6] + [("Everything else", rest)]
        return [{"name": n, "pct": v[0] * scale, "tokens": v[1], "requests": v[2]} for n, v in rows]

    win_tokens = sum(m[4] for m in window)
    return {
        "generated": now, "readAt": latest, "error": error, "limits": limits,
        "start": start, "reset": reset, "used": used, "remaining": remaining,
        "evenPace": min((now - start) / WEEK * 100, 100),
        "sustainable": remaining / hours_left if hours_left else 0,
        "tokens": win_tokens,
        "tokensTotalEstimate": win_tokens / used * 100 if used else None,
        "days": days, "speeds": speeds, "curve": hourly, "last48": last48,
        "models": breakdown(1), "projects": breakdown(2),
    }


def main():
    db = connect()
    scan(db)
    error = snapshot(db, "--force" in sys.argv)
    data = compute(db, time.time(), error)
    text = json.dumps(data).replace("<", "\\u003c")
    with open(os.path.join(HOME, "data.json.tmp"), "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(os.path.join(HOME, "data.json.tmp"), os.path.join(HOME, "data.json"))
    app = os.path.join(HOME, "index.html")
    if os.path.exists(app):
        with open(app, encoding="utf-8") as f:
            page = f.read()
        page = page.replace('<script id="embedded" type="application/json"></script>',
                            f'<script id="embedded" type="application/json">{text}</script>')
        with open(os.path.join(HOME, "dashboard.html"), "w", encoding="utf-8") as f:
            f.write(page)


if __name__ == "__main__":
    main()
