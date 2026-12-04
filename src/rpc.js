// Minimal Solana JSON-RPC client over fetch. Read-only: it never signs or sends anything.

export class RpcError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

// `urls` is one RPC URL or a comma-separated list. Each call tries them in order and
// moves to the next one when a node refuses or fails (public nodes often block
// heavy methods such as getTokenLargestAccounts).
export function createRpc(urls, { timeoutMs = 15000, fetchImpl = globalThis.fetch } = {}) {
  const list = (Array.isArray(urls) ? urls : String(urls).split(",")).map((u) => u.trim()).filter(Boolean);
  let id = 0;
  async function call(method, params = []) {
    let lastErr;
    for (const url of list) {
      try {
        return await callOne(url, method, params);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr ?? new RpcError("No RPC URL configured", "config");
  }

  async function callOne(url, method, params) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new RpcError(`RPC HTTP ${res.status}`, res.status);
      const body = await res.json();
      if (body.error) throw new RpcError(body.error.message ?? "RPC error", body.error.code);
      return body.result;
    } catch (err) {
      if (err.name === "AbortError") throw new RpcError("RPC timeout", "timeout");
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    call,
    getTransaction: (sig) =>
      call("getTransaction", [
        sig,
        { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
      ]),
    getAccountInfo: (addr) => call("getAccountInfo", [addr, { encoding: "jsonParsed", commitment: "confirmed" }]),
    getMultipleAccounts: (addrs) =>
      call("getMultipleAccounts", [addrs, { encoding: "jsonParsed", commitment: "confirmed" }]),
    getTokenLargestAccounts: (mint) => call("getTokenLargestAccounts", [mint, { commitment: "confirmed" }]),
    getSignaturesForAddress: (addr, limit = 1000) =>
      call("getSignaturesForAddress", [addr, { limit, commitment: "confirmed" }]),
  };
}
