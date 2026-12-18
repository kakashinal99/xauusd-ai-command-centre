"use client";

import { useEffect, useState } from "react";

type Props = {
  apiState: "checking" | "online" | "offline";
  accountCheck: "checking" | "connected" | "missing" | "error";
  quote: { event_time: string; source_connected: boolean; quote_fresh: boolean } | null;
  lastReceivedAt: string | null;
  feedError: string;
};

// Pepperstone publishes hours in server time, which is seven hours ahead
// of New York time in both US standard time and daylight saving time.
const newYorkClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});
const malaysiaClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "short",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
});

function scheduledMarket(now: Date): "open" | "closed" {
  const parts = Object.fromEntries(newYorkClock.formatToParts(now).map(p => [p.type, p.value]));
  const server = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1,
    Number(parts.day), Number(parts.hour) + 7, Number(parts.minute)));
  const date = server.toISOString().slice(0, 10);
  const day = server.getUTCDay();
  const minute = server.getUTCHours() * 60 + server.getUTCMinutes();
  // Published Pepperstone XAUUSD holiday closures for December 2026.
  if (date === "2026-12-25" || date === "2027-01-01") return "closed";
  if (day === 0 || day === 6) return "closed";
  const close = date === "2026-12-24" ? 20 * 60 + 45
    : date === "2026-12-31" ? 21 * 60 + 55
    : day === 5 ? 23 * 60 + 55 : 23 * 60 + 59;
  return minute >= 61 && minute < close ? "open" : "closed";
}

export default function FeedStatus({ apiState, accountCheck, quote, lastReceivedAt, feedError }: Props) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const market = now ? scheduledMarket(now) : null;
  const age = now && quote ? (now.getTime() - Date.parse(quote.event_time)) / 1000 : NaN;
  const fresh = Boolean(quote?.source_connected && quote.quote_fresh && age >= -30 && age <= 90);
  const accountLabel = {
    checking: "Checking", connected: "Demo account detected",
    missing: "No Demo account detected", error: "Account check unavailable"
  }[accountCheck];
  const feedLabel = fresh ? "Fresh quote received" : quote?.source_connected
    ? "Last quote is stale" : feedError ? "Quote unavailable" : "Waiting for quote";
  const formatTime = (value: string | null) => {
    if (!value || !Number.isFinite(Date.parse(value))) return "—";
    return malaysiaClock.format(new Date(value)) + " MYT";
  };
  return (
    <section className="feed-status-panel" aria-label="Feed and market status">
      <div className="feed-status-heading"><strong>Feed &amp; market status</strong>
        <small>{now ? malaysiaClock.format(now) + " MYT" : "Checking time"}</small></div>
      <div className="feed-status-grid">
        <div><span>Cloud API</span><strong data-tone={apiState === "online" ? "good" : "muted"}>{apiState === "online" ? "Connected" : apiState === "checking" ? "Checking" : "Offline"}</strong></div>
        <div><span>cTrader Demo</span><strong data-tone={accountCheck === "connected" ? "good" : "muted"}>{accountLabel}</strong></div>
        <div><span>Price feed</span><strong data-tone={fresh ? "good" : "muted"}>{feedLabel}</strong><small>Last response {formatTime(lastReceivedAt)}</small></div>
        <div><span>XAUUSD session</span><strong data-tone={market === "open" ? "good" : "muted"}>{market ? "Scheduled " + market : "Checking"}</strong><small>Estimated broker hours</small></div>
      </div>
      <p>Session estimate uses <a href="https://pepperstone.com/en/about-us/trading-hours" target="_blank" rel="noreferrer">Pepperstone trading hours</a>. Holidays and broker changes may differ. A closed session can have no fresh quotes.</p>
    </section>
  );
}
