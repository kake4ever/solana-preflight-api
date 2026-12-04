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
  // With `nullMeansTryNext`, an empty answer also moves on to the next node: some public
  // nodes answer null for transactions they have not indexed, which would read as "not found".
  async function call(method, params = [], { nullMeansTryNext = false } = {}) {
    let lastErr;
    let sawNull = false;
    for (const url of list) {
      try {
        const result = await callOne(url, method, params);
        if (result == null && nullMeansTryNext) {
          sawNull = true;
          continue;
        }
        return result;
      } catch (err) {
        lastErr = err;
      }
    }
    if (sawNull) return null;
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
      // Version 1 covers legacy, v0 and v1 transactions (about half of PumpSwap swaps are v1).
      call(
        "getTransaction",
        [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "confirmed" }],
        { nullMeansTryNext: true },
      ),
    getAccountInfo: (addr) => call("getAccountInfo", [addr, { encoding: "jsonParsed", commitment: "confirmed" }]),
    getMultipleAccounts: (addrs) =>
      call("getMultipleAccounts", [addrs, { encoding: "jsonParsed", commitment: "confirmed" }]),
    getTokenLargestAccounts: (mint) => call("getTokenLargestAccounts", [mint, { commitment: "confirmed" }]),
    getSignaturesForAddress: (addr, limit = 1000) =>
      call("getSignaturesForAddress", [addr, { limit, commitment: "confirmed" }]),
  };
}
