"""Visit both real short-link UIs with a loopback-only browser destination."""

import argparse
from collections import Counter
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import tempfile
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import Error, sync_playwright

from compare import Service


def run(args):
    node = shutil.which("node")
    if node:
        os.environ.setdefault("PLAYWRIGHT_NODEJS_PATH", node)
    received = Counter()
    results = []

    class Landing(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path.startswith("/landing/"):
                received[self.path] += 1
            body = b"<!DOCTYPE html><title>Local benchmark landing</title><p>Local destination"
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with tempfile.TemporaryDirectory(prefix="shortmark-browser-diff-") as temporary, ExitStack() as stack:
        scratch = Path(temporary)
        landing = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Landing))
        Thread(target=landing.serve_forever, daemon=True).start()
        stack.callback(landing.shutdown)
        origin = f"http://127.0.0.1:{landing.server_port}"
        gold = Service("gold", Path(args.gold_bin).resolve(strict=True), scratch, stack)
        candidate = Service("candidate", Path(args.candidate_bin).resolve(strict=True), scratch, stack)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                channel=args.channel, headless=True, args=["--no-proxy-server", "--disable-background-networking"],
            )
            try:
                for number in range(args.samples):
                    alias = f"browser-diff-{number}"
                    destination = f"/landing/{number}?ticket={1000 + number}"
                    target = origin + destination
                    result = {"sample": number, "target": destination}
                    for service in (gold, candidate):
                        endpoint = f"http://127.0.0.1:{service.port}"
                        shortlink = endpoint + "/s/" + alias
                        record = service.json("POST", "/api/v1/shortcuts", {
                            "name": alias, "link": target, "title": f"Browser journey {number}",
                            "tags": ["browser"], "visibility": "PUBLIC",
                        }, operation="browser_fixture")
                        resource = f"/api/v1/shortcuts/{record['id']}"
                        context = browser.new_context(service_workers="block")
                        forbidden = []
                        page = context.new_page()
                        cdp = context.new_cdp_session(page)
                        allowed_ports = (service.port, landing.server_port)

                        def intercept(event):
                            url = urlsplit(event["request"]["url"])
                            request = {"requestId": event["requestId"]}
                            try:
                                if url.scheme == "http" and url.hostname == "127.0.0.1" and url.port in allowed_ports:
                                    cdp.send("Fetch.continueRequest", request)
                                else:
                                    forbidden.append(True)
                                    cdp.send("Fetch.failRequest", {**request, "errorReason": "BlockedByClient"})
                            except Error as exc:
                                if "has been closed" not in str(exc):
                                    raise

                        cdp.on("Fetch.requestPaused", intercept)
                        cdp.send("Fetch.enable", {"patterns": [{"urlPattern": "*", "requestStage": "Request"}]})
                        first = []
                        page.on("response", lambda response: first.append(response.status) if response.url == shortlink else None)
                        count = received[destination]
                        try:
                            page.goto(shortlink, wait_until="domcontentloaded", timeout=12000)
                        except Error:
                            # The frontend can start the second navigation before goto finishes.
                            pass
                        try:
                            page.wait_for_url(target, wait_until="domcontentloaded", timeout=12000)
                        except Error as exc:
                            error = type(exc).__name__
                        else:
                            error = None
                        actual = page.url
                        hit = received[destination] - count
                        context.close()
                        saved = service.json("GET", resource, operation="browser_view_count")
                        service.json("DELETE", resource, operation="browser_fixture_cleanup")
                        result[service.name] = {
                            "firstHttpStatus": first[0] if first else None,
                            "reachedExactTarget": actual == target,
                            "targetRequests": hit,
                            "recordedViews": saved.get("viewCount", 0),
                            "blockedOtherOrigins": len(forbidden),
                            "browserError": error,
                        }
                    results.append(result)
            finally:
                browser.close()
    matched = sum(all(result[side]["reachedExactTarget"] and result[side]["targetRequests"] == result[side]["recordedViews"] == 1
                      for side in ("gold", "candidate")) for result in results)
    output = {"samples": len(results), "matchingDestinationAndCount": matched, "results": results}
    Path(args.output).write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"samples": len(results), "matchingDestinationAndCount": matched}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--gold-bin", required=True)
    parser.add_argument("--candidate-bin", required=True)
    parser.add_argument("--samples", type=int, default=6)
    parser.add_argument("--channel", default="msedge")
    parser.add_argument("--output", required=True)
    run(parser.parse_args())
