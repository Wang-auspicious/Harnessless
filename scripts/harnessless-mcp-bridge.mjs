#!/usr/bin/env node
/* global process, fetch */
/**
 * Stdio JSON-RPC bridge forwarding MCP calls (`initialize`, `tools/list`, `tools/call`)
 * from native CLIs (`codex`, `claude`, `pi`) into the running Harnessless daemon's
 * `/api/v4/mcp/host-control` endpoint.
 */
import {createInterface} from 'node:readline';

function readArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const apiUrl = (
  readArg('--url') ||
  process.env.HARNESSLESS_API_URL ||
  'http://127.0.0.1:43110'
).replace(/\/+$/, '');
const sessionId =
  readArg('--session') || process.env.HARNESSLESS_SESSION_ID || '';
const apiToken = process.env.HARNESSLESS_API_TOKEN || '';

const endpoint = `${apiUrl}/api/v4/mcp/host-control${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`;

const rl = createInterface({input: process.stdin, crlfDelay: Infinity});

rl.on('line', async line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!req || typeof req !== 'object') return;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiToken ? {Authorization: `Bearer ${apiToken}`} : {}),
      },
      body: JSON.stringify(req),
    });
    const payload = await res.json();
    if (req.id !== undefined) {
      process.stdout.write(JSON.stringify(payload) + '\n');
    }
  } catch (error) {
    if (req.id !== undefined) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : String(error),
          },
        }) + '\n',
      );
    }
  }
});
