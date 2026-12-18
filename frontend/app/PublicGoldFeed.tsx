"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type GoldQuote = { price: number; updatedAt: string };
const MIN_REFRESH_MS = 30000;
const POLL_MS = 60000;

export function usePublicGold() {
  const [quote, setQuote] = useState<GoldQuote | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<number | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const attemptRef = useRef<number | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    const time = Date.now();
    if (requestRef.current || (attemptRef.current !== null && time - attemptRef.current < MIN_REFRESH_MS)) return;
    attemptRef.current = time;
    setLastAttempt(time);
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    try {
      const response = await fetch("https://api.gold-api.com/price/XAU", {
        cache: "no-store", credentials: "omit", signal: controller.signal
      });
      if (!response.ok) throw new Error("Price service unavailable");
      const data = await response.json();
      const price = Number(data.price);
      if (data.symbol !== "XAU" || data.currency !== "USD" || !Number.isFinite(price) || price <= 0 ||
          typeof data.updatedAt !== "string" || !Number.isFinite(Date.parse(data.updatedAt))) {
        throw new Error("Invalid price response");
      }
      if (controller.signal.aborted) return;
      setQuote({ price, updatedAt: data.updatedAt });
      setHistory(previous => previous[previous.length - 1] === price ? previous : [...previous, price].slice(-60));
      setError("");
    } catch {
      if (!controller.signal.aborted) setError("Public price service unavailable. Please try again.");
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, []);
  useEffect(() => {
    setNow(Date.now());
    const first = window.setTimeout(refresh, 0);
    const poll = window.setInterval(refresh, POLL_MS);
    const clock = window.setInterval(() => setNow(Date.now()), 5000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(poll);
      window.clearInterval(clock);
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [refresh]);
  const age = quote && now !== null ? (now - Date.parse(quote.updatedAt)) / 1000 : NaN;
  const fresh = Boolean(quote && !error && age >= -30 && age <= 120);
  const cooldown = lastAttempt !== null && now !== null ? Math.max(0, Math.ceil((MIN_REFRESH_MS - (now - lastAttempt)) / 1000)) : 0;
  return { quote, history, error, loading, fresh, cooldown, refresh };
}

export function PublicGoldPanel({ feed }: { feed: ReturnType<typeof usePublicGold> }) {
  const time = feed.quote ? new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).format(new Date(feed.quote.updatedAt)) + " MYT" : "—";
  return (
    <section className="public-gold-panel" aria-label="Public gold price">
      <div><strong>Public XAU/USD spot{feed.quote ? " · $" + feed.quote.price.toLocaleString("en-US", {minimumFractionDigits:2, maximumFractionDigits:2}) : ""}</strong>
        <p>{feed.loading ? "Requesting price…" : feed.error ? feed.error : feed.fresh
          ? "Recent public spot price" : feed.quote ? "Last public price · may be stale" : "Waiting for public price"}</p>
        <small>Source <a href="https://gold-api.com/" target="_blank" rel="noreferrer">Gold API</a> · Updated {time} · Independent of cTrader</small>
      </div>
      <button type="button" className="ctrader-connect" onClick={() => void feed.refresh()}
        disabled={feed.loading || feed.cooldown > 0}>
        {feed.loading ? "REFRESHING…" : feed.cooldown > 0 ? "REFRESH IN " + feed.cooldown + "S" : "REFRESH PRICE"}
      </button>
    </section>
  );
}
