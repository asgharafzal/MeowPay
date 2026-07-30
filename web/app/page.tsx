"use client";

import { useCallback, useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

interface Cat {
  id: string;
  name: string;
  balance: number;
}

interface HistoryItem {
  id: string;
  direction: "sent" | "received";
  counterparty: string;
  amount: number;
  createdAt: string;
}

// Friendly copy per machine-readable error code from the API.
const ERROR_COPY: Record<string, string> = {
  INSUFFICIENT_FUNDS: "Not enough treats for that transfer.",
  SELF_TRANSFER: "A cat can't send treats to itself.",
  CAT_NOT_FOUND: "That cat doesn't seem to exist.",
  INVALID_AMOUNT: "Enter a positive whole number of treats.",
  IDEMPOTENCY_CONFLICT: "That request was already made with different details — try again.",
};

export default function Home() {
  const [cats, setCats] = useState<Cat[]>([]);
  const [actingAs, setActingAs] = useState<string>("");
  const [recipient, setRecipient] = useState<string>("");
  const [amount, setAmount] = useState<string>("");
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  // One idempotency key per attempt: regenerated when the payload changes or a
  // transfer succeeds, kept stable across retries of the same attempt.
  const [idemKey, setIdemKey] = useState<string>("");

  const loadCats = useCallback(async () => {
    const res = await fetch(`${API}/cats`);
    const data = await res.json();
    setCats(data.cats);
  }, []);

  const loadHistory = useCallback(async (catId: string) => {
    if (!catId) return;
    const res = await fetch(`${API}/cats/${catId}/transfers`);
    const data = await res.json();
    setHistory(data.transfers ?? []);
  }, []);

  useEffect(() => {
    loadCats();
  }, [loadCats]);

  useEffect(() => {
    if (!actingAs && cats.length > 0) setActingAs(cats[0].id);
  }, [cats, actingAs]);

  useEffect(() => {
    loadHistory(actingAs);
    setNotice(null);
  }, [actingAs, loadHistory]);

  // New payload → new attempt → new idempotency key.
  useEffect(() => {
    setIdemKey(crypto.randomUUID());
  }, [actingAs, recipient, amount]);

  const me = cats.find((c) => c.id === actingAs);
  const others = cats.filter((c) => c.id !== actingAs);

  async function send() {
    if (!me || !recipient || !amount) return;
    setSending(true);
    setNotice(null);
    try {
      const res = await fetch(`${API}/transfers`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({
          fromCatId: me.id,
          toCatId: recipient,
          amount: Number(amount),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const code = data?.error?.code as string | undefined;
        setNotice({
          kind: "error",
          text: (code && ERROR_COPY[code]) || data?.error?.message || "Transfer failed.",
        });
        return;
      }
      const to = cats.find((c) => c.id === recipient);
      setNotice({
        kind: "success",
        text: `Sent ${data.transfer.amount} treats to ${to?.name ?? "them"}. 🐾`,
      });
      setAmount("");
      setIdemKey(crypto.randomUUID());
      await Promise.all([loadCats(), loadHistory(actingAs)]);
    } catch {
      setNotice({
        kind: "error",
        text: "Couldn't reach MeowPay. Is the API running? Retrying is safe — the same attempt won't send twice.",
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <main>
      <h1>🐱 MeowPay</h1>
      <p className="tagline">Send treats. Spread joy. Stay solvent.</p>

      <div className="card">
        <h2>Acting as</h2>
        <select
          aria-label="Acting as"
          value={actingAs}
          onChange={(e) => setActingAs(e.target.value)}
        >
          {cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {me && (
          <div className="balance-row">
            <span className="balance">
              {me.balance.toLocaleString()} <small>treats</small>
            </span>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Send treats</h2>
        <label htmlFor="recipient">To</label>
        <select
          id="recipient"
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
        >
          <option value="">Choose a cat…</option>
          {others.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <label htmlFor="amount">Amount</label>
        <input
          id="amount"
          type="number"
          min={1}
          step={1}
          placeholder="How many treats?"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />

        <button onClick={send} disabled={sending || !recipient || !amount}>
          {sending ? "Sending…" : "Send treats"}
        </button>

        {notice && <p className={`notice ${notice.kind}`}>{notice.text}</p>}
      </div>

      <div className="card">
        <h2>History</h2>
        {history.length === 0 ? (
          <p className="empty">No transfers yet.</p>
        ) : (
          <ul className="history">
            {history.map((h) => (
              <li key={h.id}>
                <span>
                  {h.direction === "sent" ? "To" : "From"} <strong>{h.counterparty}</strong>
                  <br />
                  <span className="when">{new Date(h.createdAt).toLocaleString()}</span>
                </span>
                <span className={`amount ${h.direction}`}>
                  {h.direction === "sent" ? "−" : "+"}
                  {h.amount.toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
