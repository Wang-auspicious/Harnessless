"""Loopback-only black-box comparison of the published Slash and Shortmark APIs."""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from dataclasses import dataclass
import http.client
import json
import os
from pathlib import Path
import random
import secrets
import socket
import subprocess
import tempfile
from threading import local
import time
from urllib.parse import quote


@dataclass(frozen=True)
class Sample:
    index: int
    kind: str
    before: dict
    after: dict
    clicks: int


def corpus(seed, size):
    randomizer = random.Random(seed)
    strata = [("create-read", 30), ("edit-read", 30), ("redirect-http", 20), ("analytics", 20)]
    kinds = [name for name, weight in strata for _ in range(weight)] * (size // 100 + 1)
    kinds = kinds[:size]
    randomizer.shuffle(kinds)
    for index, kind in enumerate(kinds):
        suffix = f"{index:06d}-{randomizer.getrandbits(24):06x}"
        prefix = randomizer.choice(("release", "Docs", "ticket", "Roadmap"))
        alias = f"{prefix}-{suffix}"
        host = randomizer.choice(("work.example.invalid", "docs.example.invalid", "links.example.invalid"))
        scheme = randomizer.choice(("https", "http"))
        file_path = randomizer.choice(("manual", "release-notes", "design/v2", "status"))
        argument = randomizer.choice(("", "?tab=overview", "?ref=internal&sort=new", "#section-2"))
        initial = {
            "name": alias, "link": f"{scheme}://{host}/{file_path}/{suffix}{argument}",
            "title": f"{randomizer.choice(('Quick links', '发布记录', 'Sprint'))} {suffix}",
            "description": f"Docs {randomizer.randrange(1, 200)}",
            "tags": randomizer.choice(([], ["dev"], ["ops", "docs"])), "visibility": "PUBLIC",
        }
        changed = {
            **initial, "link": f"https://{host}/updated/{suffix}{argument}",
            "title": initial["title"] + " v2", "description": "新版说明",
            "tags": randomizer.choice(([], ["work"], ["docs", "review"])),
        }
        yield Sample(index, kind, initial, changed, randomizer.randint(1, 3))


def get_port(adjacent=False):
    for _ in range(100):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
            if not adjacent:
                return port
            with socket.socket() as second:
                try:
                    second.bind(("127.0.0.1", port + 1))
                    return port
                except OSError:
                    pass
    raise OSError("cannot reserve adjacent local ports")


class ProtocolError(Exception):
    def __init__(self, operation, status=None):
        super().__init__(operation)
        self.operation = operation
        self.status = status
        self.args = (f"{operation}: HTTP {status}" if status is not None else operation,)


class Service:
    def __init__(self, name, binary, scratch, stack):
        self.name = name
        self.port = get_port(adjacent=name == "gold")
        self.clients = local()
        self.connections = []
        data = scratch / name
        data.mkdir()
        password = secrets.token_urlsafe(20)
        if name == "gold":
            self.command = [binary, "--addr", "127.0.0.1", "--port", str(self.port), "--data", str(data)]
            self.login = "/api/v1/auth/signup", {"email": "benchmark@example.invalid", "nickname": "Benchmark", "password": password}
        else:
            accounts = data / "accounts.json"
            accounts.write_text(json.dumps({"users": [{"username": "benchmark", "password": password, "teams": []}]}), encoding="utf-8")
            self.command = [binary, "--addr", f"127.0.0.1:{self.port}", "--db", str(data / "fixture.db"), "--accounts", str(accounts)]
            self.login = "/api/v1/auth/login", {"username": "benchmark", "password": password}
        log = stack.enter_context((data / "server.log").open("wb"))
        env = {key: value for key, value in os.environ.items()
               if not key.upper().startswith("SLASH_") and key.upper() not in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")}
        self.process = subprocess.Popen(self.command, cwd=data, stdout=log, stderr=subprocess.STDOUT, env=env)
        stack.callback(self.stop)
        self.cookie = ""
        for _ in range(100):
            if self.process.poll() is not None:
                raise RuntimeError(f"{name} startup failed (exit {self.process.returncode})")
            try:
                status, _, _ = self.request("GET", "/api/v1/shortcuts", authenticated=False)
                if status in (200, 401, 403):
                    break
            except OSError:
                pass
            time.sleep(.10)
        else:
            raise RuntimeError(f"{name} loopback service not ready")
        status, headers, _ = self.request("POST", self.login[0], self.login[1], authenticated=False)
        cookie = headers.get("set-cookie") or headers.get("grpc-metadata-set-cookie")
        if status not in (200, 201) or not cookie:
            raise ProtocolError(f"{name} public test account login", status)
        self.cookie = cookie.split(";", 1)[0]
        self.json("GET", "/api/v1/shortcuts", operation="authenticated_list")

    def stop(self):
        for connection in self.connections:
            connection.close()
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=10)

    def request(self, method, path, body=None, headers=None, authenticated=True):
        if not path.startswith("/") or path.startswith("//"):
            raise ValueError("only origin-form loopback paths")
        connection = getattr(self.clients, "connection", None)
        if connection is None:
            connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=12)
            self.clients.connection = connection
            self.connections.append(connection)
        outgoing = dict(headers or {})
        if authenticated and self.cookie:
            outgoing["Cookie"] = self.cookie
        if body is not None:
            outgoing["Content-Type"] = "application/json"
        try:
            connection.request(method, path, None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8"), outgoing)
            response = connection.getresponse()
            return response.status, {name.lower(): value for name, value in response.getheaders()}, response.read()
        except (OSError, http.client.HTTPException):
            connection.close()
            raise

    def json(self, method, path, body=None, operation=None, accepted=(200, 201, 204)):
        status, _, raw = self.request(method, path, body)
        if status not in accepted:
            raise ProtocolError(operation or method, status)
        try:
            return json.loads(raw) if raw else {}
        except ValueError as exc:
            raise ProtocolError(f"{operation or method}_non_json", status) from exc


def fields(item):
    return {"name": item["name"], "link": item["link"], "title": item.get("title", ""),
            "description": item.get("description", ""), "tags": item.get("tags", []),
            "visibility": item["visibility"].upper()}


def sum_group(value):
    if isinstance(value, list):
        return sum(int(row.get("count", 0)) for row in value)
    return sum(map(int, value.values()))


VISIT_HEADERS = (
    {"User-Agent": ""},
    {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36",
     "Referer": "https://docs.example.invalid/"},
    {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:135.0) Gecko/20100101 Firefox/135.0",
     "Referer": "https://work.example.invalid/"},
)


def observe(service, sample):
    endpoint = "/api/v1/shortcuts"
    resource = None
    result = {}
    try:
        created = service.json("POST", endpoint, sample.before, operation="create")
        resource = f"{endpoint}/{int(created['id'])}"
        if sample.kind == "create-read":
            stored = service.json("GET", resource, operation="read")
            result = {"created": fields(created), "read": fields(stored), "freshViews": stored.get("viewCount", 0)}
        elif sample.kind == "edit-read":
            mask = "?updateMask=link,title,description,tags" if service.name == "gold" else ""
            service.json("PUT", resource + mask, sample.after, operation="edit")
            result = fields(service.json("GET", resource, operation="read_after_edit"))
        elif sample.kind == "redirect-http":
            path = "/s/" + quote(sample.before["name"], safe="")
            status, headers, _ = service.request("GET", path, authenticated=False)
            result = {"status": status, "location": headers.get("location")}
        elif sample.kind == "analytics":
            path = "/s/" + quote(sample.before["name"], safe="")
            for headers in VISIT_HEADERS[:sample.clicks]:
                status, _, _ = service.request("GET", path, headers=headers, authenticated=False)
                if status not in (200, 301, 302, 303, 307, 308):
                    raise ProtocolError("visit", status)
            item = service.json("GET", resource, operation="read_counter")
            stats = service.json("GET", resource + "/analytics", operation="analytics")
            groups = ("references", "browsers", "devices") if service.name == "gold" else ("sources", "browsers", "systems")
            result = {"views": item.get("viewCount", 0), "groupTotals": [sum_group(stats.get(group, {})) for group in groups]}
    except ProtocolError as error:
        result = {"error": error.operation, "status": error.status}
    except (OSError, http.client.HTTPException, KeyError, ValueError, TypeError) as error:
        result = {"transportOrShape": type(error).__name__}
    if resource:
        try:
            service.json("DELETE", resource, operation="cleanup")
        except (ProtocolError, OSError, http.client.HTTPException) as error:
            result["cleanupError"] = type(error).__name__
    return result


def run(service, samples, workers):
    with ThreadPoolExecutor(max_workers=workers) as pool:
        started = time.monotonic()
        records = list(pool.map(lambda sample: observe(service, sample), samples))
        elapsed = time.monotonic() - started
    return records, {"seconds": round(elapsed, 3), "samplesPerSecond": round(len(records) / elapsed, 2)}


def evaluate(args):
    samples = list(corpus(args.seed, args.samples))
    with tempfile.TemporaryDirectory(prefix="shortmark-business-diff-") as temporary, ExitStack() as stack:
        scratch = Path(temporary)
        gold = Service("gold", Path(args.gold_bin).resolve(strict=True), scratch, stack)
        candidate = Service("candidate", Path(args.candidate_bin).resolve(strict=True), scratch, stack)
        gold_records, gold_elapsed = run(gold, samples, args.workers)
        candidate_records, candidate_elapsed = run(candidate, samples, args.workers)
    categories = defaultdict(Counter)
    examples = defaultdict(list)
    for sample, first, second in zip(samples, gold_records, candidate_records, strict=True):
        outcome = categories[sample.kind]
        outcome["samples"] += 1
        if "cleanupError" in first or "cleanupError" in second:
            outcome["cleanupFailed"] += 1
        if any("error" in result or "transportOrShape" in result for result in (first, second)):
            outcome["uncomparable"] += 1
        elif first == second:
            outcome["matched"] += 1
            continue
        else:
            outcome["different"] += 1
        if len(examples[sample.kind]) < 4:
            examples[sample.kind].append({"index": sample.index, "input": sample.before, "gold": first, "candidate": second})
    report = {
        "seed": args.seed, "workers": args.workers, "samples": len(samples),
        "gold": gold_elapsed, "candidate": candidate_elapsed,
        "strata": {kind: dict(count) for kind, count in categories.items()},
        "different": sum(item["different"] for item in categories.values()),
        "matched": sum(item["matched"] for item in categories.values()),
        "uncomparable": sum(item["uncomparable"] for item in categories.values()),
        "examples": dict(examples),
    }
    Path(args.output).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "examples"}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--gold-bin", required=True)
    parser.add_argument("--candidate-bin", required=True)
    parser.add_argument("--samples", type=int, default=10000)
    parser.add_argument("--seed", type=int, default=20261129)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--output", required=True)
    arguments = parser.parse_args()
    if arguments.samples < 1 or not 1 <= arguments.workers <= 16:
        parser.error("samples must be positive; use 1–16 loopback workers")
    evaluate(arguments)
