import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const PACKAGE = "hostinger-api-mcp@3.22.3";

class HostingerApi {
  #child;
  #next = 1;
  #pending = new Map();
  #stderr = [];

  async start() {
    if (!process.env.HOSTINGER_API_TOKEN) throw new Error("HOSTINGER_API_TOKEN is not set: add it as a repository secret (Settings → Secrets and variables → Actions).");
    // HOSTINGER_API_SERVER: a local stand-in for the package, for testing this script.
    const [command, ...args] = process.env.HOSTINGER_API_SERVER ? ["node", process.env.HOSTINGER_API_SERVER] : ["npx", "--yes", PACKAGE];
    this.#child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, DEBUG: "false" } });
    // The server's own log stays out of the public workflow log unless a call fails.
    this.#child.stderr.on("data", (chunk) => {
      this.#stderr.push(String(chunk));
      if (this.#stderr.length > 50) this.#stderr.shift();
    });
    readline.createInterface({ input: this.#child.stdout }).on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const waiting = message.id !== undefined ? this.#pending.get(message.id) : undefined;
      if (!waiting) return;
      this.#pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error) waiting.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
      else waiting.resolve(message.result);
    });
    this.#child.on("exit", (code) => {
      for (const waiting of this.#pending.values()) waiting.reject(new Error(`the Hostinger API server stopped (exit ${code})`));
      this.#pending.clear();
    });
    await this.#request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "clinicmind-deploy", version: "1.0.0" } }, 180_000);
    this.#send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  stop() {
    this.#child?.stdin.end();
    this.#child?.kill();
  }

  /** The server's recent log lines, for a failure. */
  recentLog() {
    return this.#stderr.join("").split("\n").slice(-20).join("\n");
  }

  #send(message) {
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #request(method, params, timeoutMs = 600_000) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** One API operation (the server runs them through its `execute` tool): its JSON answer, or an error with the server's explanation. */
  async call(operation, params = {}, timeoutMs) {
    const result = await this.#request("tools/call", { name: "execute", arguments: { operation, params } }, timeoutMs);
    const text = (result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      // plain text answer
    }
    if (result?.isError) throw new Error(`${operation}: ${typeof data === "string" ? data : JSON.stringify(data)}`.slice(0, 2000));
    return data;
  }
}


export { HostingerApi };
