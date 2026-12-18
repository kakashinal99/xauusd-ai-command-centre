"use client";

import { useEffect, useState } from "react";
import FeedStatus from "./FeedStatus";
import { PublicGoldPanel, usePublicGold } from "./PublicGoldFeed";

const prices = [2318, 2320, 2317, 2324, 2322, 2327, 2325, 2331, 2328, 2334, 2332, 2337, 2335, 2340, 2338, 2344, 2341, 2346, 2343, 2349, 2347, 2352, 2348, 2354, 2351, 2357, 2354, 2359, 2356, 2362, 2359, 2365, 2361, 2367, 2364, 2370];
function chartPoints(values: number[]) {
  if (values.length < 2) return "";
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = high - low || 1;
  return values.map((price, index) => {
    const x = (index / (values.length - 1)) * 1000;
    const y = 190 - ((price - low) / range) * 150;
    return `${x},${y}`;
  }).join(" ");
}

const strategies = [
  { name: "Donchian ATR", type: "Breakout", status: "Research", trades: "—", pf: "—" },
  { name: "Dow + Candlestick", type: "Structure", status: "Research", trades: "—", pf: "—" },
  { name: "RSI Mean Reversion", type: "Mean reversion", status: "Research", trades: "—", pf: "—" },
  { name: "Breakout + Retest", type: "Retest confirmation", status: "Research", trades: "—", pf: "—" }
];

function Icon({ children }: { children: React.ReactNode }) {
  return <span className="nav-icon" aria-hidden="true">{children}</span>;
}

function DashboardContent({ onLogout, email, token }: { onLogout: () => void; email: string; token: string }) {
  const publicFeed = usePublicGold();
  const [storage, setStorage] = useState<{candles:number;ticks:number;latest_candle:string|null;latest_tick:string|null}|null>(null);
  const [apiState, setApiState] = useState<"checking"|"online"|"offline">("checking");
  const [ctraderBusy, setCtraderBusy] = useState(false);
  const [ctraderError, setCtraderError] = useState("");
  const [demoAccounts, setDemoAccounts] = useState<{account_id:number;login?:number}[]>([]);
  const [feedAccount, setFeedAccount] = useState("");
  const [quote, setQuote] = useState<{price:string|number;bid:string|number|null;ask:string|number|null;event_time:string;source_connected:boolean;quote_fresh:boolean}|null>(null);
  const [quoteHistory, setQuoteHistory] = useState<number[]>([]);
  const [feedError, setFeedError] = useState("");
  const [accountCheck, setAccountCheck] = useState<"checking"|"connected"|"missing"|"error">("checking");
  const [lastReceivedAt, setLastReceivedAt] = useState<string|null>(null);
  useEffect(() => {
    const base = process.env.NEXT_PUBLIC_API_BASE_URL;
    if (!base) { setApiState("offline"); return; }
    fetch(base + "/api/v1/market-data/summary", { cache: "no-store" })
      .then(async (response) => { if (!response.ok) throw new Error("API unavailable"); return response.json(); })
      .then((data) => { setStorage(data); setApiState("online"); })
      .catch(() => setApiState("offline"));
  }, []);
  useEffect(() => {
    if (!API_BASE || !token) return;
    let active = true;
    let timer: number | undefined;
    const refreshAccounts = async () => {
      try {
        const response = await fetch(API_BASE + "/api/v1/ctrader/accounts", {
          headers: { Authorization: "Bearer " + token }, cache: "no-store"
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "Connect cTrader Demo first");
        if (!active) return;
        const accounts: {account_id:number;login?:number}[] = data.accounts || [];
        setDemoAccounts(accounts);
        setAccountCheck(accounts.length ? "connected" : "missing");
        setFeedAccount(current => accounts.some(account => String(account.account_id) === current)
          ? current : accounts.length ? String(accounts[0].account_id) : "");
        setFeedError(accounts.length ? "" : "No verified cTrader Demo account is connected.");
        if (!accounts.length) setQuote(null);
      } catch (error) {
        if (!active) return;
        setAccountCheck("error");
        setDemoAccounts([]);
        setFeedAccount("");
        setQuote(null);
        setFeedError(error instanceof Error ? error.message : "Unable to load cTrader Demo accounts");
      } finally {
        if (active) timer = window.setTimeout(refreshAccounts, 30000);
      }
    };
    refreshAccounts();
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [token]);
  useEffect(() => {
    if (!API_BASE || !token || !feedAccount) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const response = await fetch(API_BASE + "/api/v1/ctrader/quote?account_id=" + encodeURIComponent(feedAccount), {
          headers: { Authorization: "Bearer " + token }, cache: "no-store"
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "cTrader quote unavailable");
        if (!active) return;
        setQuote(data);
        setLastReceivedAt(new Date().toISOString());
        setFeedError("");
        setQuoteHistory((previous) => previous[previous.length - 1] === Number(data.price)
          ? previous
          : [...previous, Number(data.price)].slice(-36));
      } catch (error) {
        if (!active) return;
        setQuote(null);
        setFeedError(error instanceof Error ? error.message : "cTrader quote unavailable");
      } finally {
        if (active) timer = window.setTimeout(poll, 5000);
      }
    };
    poll();
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [token, feedAccount]);
  const quoteAvailable = Boolean(quote?.source_connected);
  const liveQuote = Boolean(quote?.source_connected && quote.quote_fresh);
  const showPublic = !liveQuote && Boolean(publicFeed.quote);
  const displayedPrice = liveQuote && quote ? Number(quote.price) : showPublic && publicFeed.quote
    ? publicFeed.quote.price : quoteAvailable && quote ? Number(quote.price) : 2367.4;
  const chartValues = liveQuote ? quoteHistory : showPublic ? publicFeed.history : prices;
  const chartLive = (liveQuote || showPublic) && chartValues.length > 1;
  const points = chartPoints(chartValues);
  async function connectCtraderDemo() {
    setCtraderBusy(true);
    setCtraderError("");
    try {
      const response = await fetch(API_BASE + "/api/v1/ctrader/connect", {
        headers: { Authorization: "Bearer " + token },
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Unable to start cTrader connection");
      if (data.environment !== "demo" || !data.authorization_url) throw new Error("cTrader Demo authorization is unavailable");
      window.location.assign(data.authorization_url);
    } catch (error) {
      setCtraderError(error instanceof Error ? error.message : "Unable to connect to cTrader");
      setCtraderBusy(false);
    }
  }
  return (
    <main className="shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark">X</div><div><strong>COMMAND CENTRE</strong><small>GOLD / XAUUSD</small></div></div>
        <div className="nav-label">WORKSPACE</div>
        <nav>
          <a className="active" href="#"><Icon>◫</Icon>Overview</a>
          <a href="#market"><Icon>⌁</Icon>Market monitor</a>
          <a href="#strategies"><Icon>◎</Icon>Strategies</a>
          <a href="#regime"><Icon>◈</Icon>Market regimes</a>
          <a href="#research"><Icon>▤</Icon>Research lab</a>
        </nav>
        <div className="sidebar-bottom"><span className="pulse" /> SYSTEM ONLINE <small>Research mode · Trading disabled</small></div>
      </aside>

      <section className="main">
        <header className="topbar">
          <div><div className="eyebrow">TRADING INTELLIGENCE / OVERVIEW</div><h1>Market overview</h1></div>
          <div className="top-actions"><span className="demo-pill">{liveQuote ? "● CTRADER DEMO LIVE" : showPublic ? publicFeed.fresh ? "● PUBLIC SPOT" : "● LAST PUBLIC SPOT" : quoteAvailable ? "● LAST CTRADER QUOTE" : "● SAMPLE DATA"}</span><div className="account-chip">{email}</div><button className="ctrader-connect" type="button" onClick={connectCtraderDemo} disabled={ctraderBusy || !API_BASE}>{ctraderBusy ? "CONNECTING…" : "CONNECT CTRADER DEMO"}</button><button className="logout-button" onClick={onLogout}>SIGN OUT</button></div>
        </header>

        {ctraderError && <div className="ctrader-error" role="status">{ctraderError}</div>}
        <div className="notice"><span>i</span><div><strong>{liveQuote ? "cTrader Demo feed connected" : quoteAvailable ? "Last cTrader Demo quote · feed stale" : "Waiting for cTrader Demo feed"}</strong><p>{liveQuote ? "Bid/ask quotes come from the selected cTrader Demo account and refresh every five seconds." : quoteAvailable ? "The last quote is shown, but its timestamp is older than 90 seconds." : "Connect a cTrader Demo account to replace the sample price. This feed is read-only; no trades are sent."}</p>{feedError && <small role="status">{feedError}</small>}</div></div>

        {demoAccounts.length > 0 && <div className="notice"><span>i</span><div><strong>Quote account</strong><select aria-label="cTrader Demo quote account" value={feedAccount} onChange={e=>{setQuoteHistory([]);setQuote(null);setLastReceivedAt(null);setFeedAccount(e.target.value);}} style={{display:"block",padding:8,marginTop:6}}>{demoAccounts.map((account,index)=><option key={account.account_id} value={account.account_id}>Demo account {index + 1}{account.login ? " · " + String(account.login).slice(-4) : ""}</option>)}</select></div></div>}
        <PublicGoldPanel feed={publicFeed} />
        <FeedStatus apiState={apiState} accountCheck={accountCheck} quote={quote} lastReceivedAt={lastReceivedAt} feedError={feedError} />
        <section className="storage-strip" aria-label="Cloud data storage status">
          <div><span className={apiState === "online" ? "status-led online" : "status-led"} /> CLOUD API <strong>{apiState === "online" ? "CONNECTED" : apiState === "checking" ? "CHECKING" : "NOT CONNECTED"}</strong></div>
          <div>STORED CANDLES <strong>{storage ? storage.candles.toLocaleString() : "—"}</strong></div>
          <div>STORED TICKS <strong>{storage ? storage.ticks.toLocaleString() : "—"}</strong></div>
          <div>LAST FEED UPDATE <strong>{quote?.event_time ? new Date(quote.event_time).toLocaleTimeString() : "NO LIVE QUOTE"}</strong></div>
        </section>

        <section className="metric-grid" id="market">
          <article className="metric-card hero-metric"><div className="metric-head">XAUUSD <span>{liveQuote ? "CTRADER DEMO · LIVE" : showPublic ? publicFeed.fresh ? "PUBLIC SPOT" : "LAST PUBLIC SPOT" : quoteAvailable ? "LAST DEMO QUOTE" : "SAMPLE PRICE"}</span></div><div className="price">{liveQuote || showPublic || quoteAvailable ? "$" + displayedPrice.toLocaleString("en-US", {minimumFractionDigits:2,maximumFractionDigits:2}) : "$2,367.40"}</div><div className="metric-foot">{liveQuote && quote?.bid != null && quote?.ask != null ? <>Bid {Number(quote.bid).toFixed(2)} <i/> Ask {Number(quote.ask).toFixed(2)}</> : showPublic ? "Gold API spot · broker spread unavailable" : "Read-only quote · bid/ask unavailable"}</div></article>
          <article className="metric-card"><div className="metric-head">SPREAD <span>{liveQuote ? "CTRADER DEMO" : quoteAvailable ? "LAST DEMO QUOTE" : "NO LIVE QUOTE"}</span></div><div className="metric-value">{quoteAvailable && quote?.bid != null && quote?.ask != null ? (Number(quote.ask)-Number(quote.bid)).toFixed(2) : "—"} <small>USD</small></div><div className="metric-foot muted">{quoteAvailable ? "Read-only broker quote" : "Connect cTrader Demo"}</div></article>
          <article className="metric-card"><div className="metric-head">MARKET REGIME <span>HEURISTIC</span></div><div className="metric-value"><span className="regime-dot"/> Trending</div><div className="metric-foot muted">Sample classification only</div></article>
          <article className="metric-card"><div className="metric-head">TRADING MODE <span>SAFETY</span></div><div className="metric-value"><span className="lock">Ⅱ</span> Disabled</div><div className="metric-foot muted">Execution locked</div></article>
        </section>

        <section className="panel chart-panel">
          <div className="panel-heading"><div><div className="eyebrow">PRICE ACTION</div><h2>{chartLive ? liveQuote ? "XAUUSD · cTrader Demo" : "XAUUSD · Public spot" : showPublic || liveQuote ? "XAUUSD · Collecting quotes" : "XAUUSD · SAMPLE"}</h2></div><div className="time-tabs"><button className="selected">15m</button><button>1H</button><button>4H</button><button>1D</button></div></div>
          <div className="chart-summary"><strong>{liveQuote || showPublic ? "$" + displayedPrice.toLocaleString("en-US", {minimumFractionDigits:2,maximumFractionDigits:2}) : "$2,367.40"}</strong><span>{liveQuote ? "Bid/ask quote" : showPublic ? publicFeed.fresh ? "Public spot" : "Public spot · may be stale" : "Illustrative sample"}</span><small>{liveQuote ? "Recent cTrader Demo quotes" : showPublic ? "Public spot · sampled while this page is open" : "Illustrative sample series"}</small></div>
          {chartLive || (!liveQuote && !showPublic) ? <><div className="chart-wrap"><div className="y-labels"><span>{Math.max(...chartValues).toFixed(2)}</span><span>{(Math.max(...chartValues)*0.997).toFixed(2)}</span><span>{(Math.min(...chartValues)*1.003).toFixed(2)}</span><span>{Math.min(...chartValues).toFixed(2)}</span></div><svg viewBox="0 0 1000 210" preserveAspectRatio="none" role="img" aria-label={chartLive ? liveQuote ? "Recent cTrader Demo quote chart" : "Recent public gold spot chart" : "Illustrative XAUUSD sample chart"}><defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#35d6a0" stopOpacity=".22"/><stop offset="100%" stopColor="#35d6a0" stopOpacity="0"/></linearGradient></defs><path d={`M ${points.replaceAll(" ", " L ")} L 1000,210 L 0,210 Z`} fill="url(#area)"/><polyline points={points} fill="none" stroke="#35d6a0" strokeWidth="3" vectorEffect="non-scaling-stroke"/><line x1="0" y1="42" x2="1000" y2="42" stroke="#29343d" strokeDasharray="5 7"/></svg></div>
          <div className="chart-x">{chartLive ? <><span>Earlier</span><span>Latest</span></> : <><span>09:00</span><span>10:00</span><span>11:00</span><span>12:00</span><span>13:00</span><span>14:00</span></>}</div></> : <p className="panel-note">Collecting price updates for the chart.</p>}
        </section>

        <div className="lower-grid">
          <section className="panel" id="strategies"><div className="panel-heading"><div><div className="eyebrow">RESEARCH ENGINE</div><h2>Strategy library</h2></div><span className="count">04 ACTIVE IN RESEARCH</span></div><div className="strategy-list">{strategies.map((strategy, index) => <div className="strategy-row" key={strategy.name}><div className="strategy-number">0{index + 1}</div><div className="strategy-name"><strong>{strategy.name}</strong><small>{strategy.type}</small></div><span className="research-tag">{strategy.status}</span></div>)}</div><p className="panel-note">Performance metrics appear after historical candles are loaded and backtests are run.</p></section>
          <section className="panel" id="regime"><div className="panel-heading"><div><div className="eyebrow">CONDITION DETECTION</div><h2>Market regimes</h2></div><span className="count">HEURISTIC V1</span></div><div className="regime-list"><div><span className="regime-symbol trend">↗</span><span><strong>Trending</strong><small>Directional movement</small></span><em>—</em></div><div><span className="regime-symbol range">↔</span><span><strong>Ranging</strong><small>Low directional efficiency</small></span><em>—</em></div><div><span className="regime-symbol vol">⌁</span><span><strong>High volatility</strong><small>Elevated candle range</small></span><em>—</em></div><div><span className="regime-symbol trans">◇</span><span><strong>Transition</strong><small>Unclear / mixed conditions</small></span><em>—</em></div></div><p className="panel-note">No strategy is automatically selected. Regime thresholds still require validation.</p></section>
        </div>

        <footer><span>XAUUSD AI COMMAND CENTRE</span><span>BUILD 0.1.0 · RESEARCH PREVIEW</span></footer>
      </section>
    </main>
  );
}


type AuthUser = { id: string; email: string };
const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "";

export default function DashboardPage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "register">("login");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const saved = window.sessionStorage.getItem("xauusd_access_token");
    if (!saved || !API_BASE) { setChecking(false); return; }
    fetch(API_BASE + "/api/v1/auth/me", { headers: { Authorization: "Bearer " + saved } })
      .then(async (r) => { if (!r.ok) throw new Error("Session expired"); return r.json(); })
      .then((data) => { setToken(saved); setUser(data); })
      .catch(() => window.sessionStorage.removeItem("xauusd_access_token"))
      .finally(() => setChecking(false));
  }, []);

  async function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setMessage("");
    try {
      const response = await fetch(API_BASE + "/api/v1/auth/" + mode, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "Authentication failed");
      window.sessionStorage.setItem("xauusd_access_token", data.access_token);
      setToken(data.access_token); setUser(data.user);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to connect to the account service");
    } finally { setBusy(false); }
  }

  function logout() {
    window.sessionStorage.removeItem("xauusd_access_token");
    setToken(""); setUser(null); setPassword("");
  }

  if (checking) return <main className="auth-screen"><div className="auth-card">Checking your session…</div></main>;
  if (!user || !token) return (
    <main className="auth-screen">
      <form className="auth-card" onSubmit={submitAuth}>
        <div className="auth-mark">X</div>
        <div className="eyebrow">XAUUSD / PRIVATE WORKSPACE</div>
        <h1>{mode === "login" ? "Welcome back" : "Create your account"}</h1>
        <p className="auth-copy">Sign in to access your personal trading research workspace.</p>
        <label>Email address<input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
        <label>Password<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "register" ? 12 : 1} required value={password} onChange={(e) => setPassword(e.target.value)} placeholder={mode === "register" ? "At least 12 characters" : "Your password"} /></label>
        {message && <div className="auth-error">{message}</div>}
        <button className="auth-submit" type="submit" disabled={busy || !API_BASE}>{busy ? "PLEASE WAIT…" : mode === "login" ? "SIGN IN" : "CREATE ACCOUNT"}</button>
        {!API_BASE && <div className="auth-error">Account service is not configured yet. Please try again later.</div>}
        <p className="auth-switch">{mode === "login" ? "New here?" : "Already registered?"} <button type="button" onClick={() => { setMode(mode === "login" ? "register" : "login"); setMessage(""); }}> {mode === "login" ? "Create account" : "Sign in"}</button></p>
        <small className="auth-security">Passwords are hashed on the server. Your workspace requires an authenticated account.</small>
      </form>
    </main>
  );
  return <DashboardContent onLogout={logout} email={user.email} token={token} />;
}
