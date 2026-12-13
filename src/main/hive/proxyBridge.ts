/**
 * The proxy-bridge sidecar: start with retry, stop.
 * HiveManager methods kept here as `this: HiveManager` functions; the class delegates to them
 * (split out of main/hive.ts, bodies unchanged).
 */
import { resolve } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { PROXY_BIND_ATTEMPTS, PROXY_BIND_BACKOFF_MS } from './helpers';
import type { HiveManager } from '../hive';

/**
 * W1 — start a proxy-bridge sidecar for a hookless proxy-tier agent (qwen).
 * Spawns `<root>/bin/hive-proxy.cjs` under Node, which binds a loopback port and
 * reports it back as a one-line `{"port":N}` on stdout. Resolves the bound port
 * (or 0 on failure, so the caller degrades gracefully without redirecting the
 * CLI). Idempotent: any prior sidecar for the agent is killed first, so a respawn
 * never leaks a listener. Tracked in `proxyChildren` for teardown.
 */
/** startProxyBridge with a short retry ladder. Every attempt kills the previous
 *  sidecar first (startProxyBridge is idempotent), so a retry never leaks a
 *  listener. Resolves the bound port, or 0 once every attempt has failed. */
export async function startProxyBridgeWithRetry(this: HiveManager,
  agentId: string,
  cfg: { sock: string; sessionId: string; api: 'openai' | 'anthropic'; upstream: string }
): Promise<number> {
  for (let attempt = 1; attempt <= PROXY_BIND_ATTEMPTS; attempt++) {
    const port = await this.startProxyBridge(agentId, cfg);
    if (port > 0) return port;
    if (attempt < PROXY_BIND_ATTEMPTS) {
      console.warn(`[hive] proxy bridge for ${agentId} did not bind (attempt ${attempt}/${PROXY_BIND_ATTEMPTS}), retrying`);
      await new Promise((r) => setTimeout(r, PROXY_BIND_BACKOFF_MS[attempt - 1] ?? 1000));
    }
  }
  return 0;
}

export function startProxyBridge(this: HiveManager,
  agentId: string,
  cfg: { sock: string; sessionId: string; api: 'openai' | 'anthropic'; upstream: string }
): Promise<number> {
  this.stopProxyBridge(agentId);
  const script = this.proxyShimPath();
  if (!script) return Promise.resolve(0);
  return new Promise<number>((resolve) => {
    let settled = false;
    const settle = (port: number): void => { if (!settled) { settled = true; resolve(port); } };
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, [script], {
        env: {
          ...process.env,
          // Run the .cjs under Electron's bundled Node, not as a second app window.
          ELECTRON_RUN_AS_NODE: '1',
          HIVE_SOCK: cfg.sock,
          AGENT_ID: agentId,
          UPSTREAM_BASE_URL: cfg.upstream,
          HIVE_PROXY_SESSION: cfg.sessionId,
          HIVE_PROXY_API: cfg.api
        },
        // Read the port line from stdout; never inherit stdio (the sidecar must
        // never write into the agent's terminal or leak request bodies to a log).
        stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch (e) {
      console.error(`[hive] startProxyBridge spawn failed for ${agentId}:`, e);
      return settle(0);
    }
    this.proxyChildren.set(agentId, child);
    let buf = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      if (settled) return;
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        const msg = JSON.parse(buf.slice(0, nl));
        if (typeof msg.port === 'number' && msg.port > 0) settle(msg.port);
        else settle(0);
      } catch { settle(0); }
    });
    child.on('error', () => settle(0));
    child.on('exit', () => {
      if (this.proxyChildren.get(agentId) === child) this.proxyChildren.delete(agentId);
      settle(0); // never hang the spawn if the sidecar dies before reporting
    });
    // Hard ceiling: if the sidecar never reports a port, degrade rather than hang.
    setTimeout(() => settle(0), 4000).unref?.();
  });
}

/** Kill the proxy sidecar for an agent, if any. Idempotent; never throws. */
export function stopProxyBridge(this: HiveManager, agentId: string): void {
  const child = this.proxyChildren.get(agentId);
  if (!child) return;
  this.proxyChildren.delete(agentId);
  try { child.kill(); } catch { /* already gone */ }
}
