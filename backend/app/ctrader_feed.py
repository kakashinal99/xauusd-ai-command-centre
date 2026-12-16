"""Read-only cTrader Demo account discovery and spot quote endpoint."""
import asyncio
import json
from datetime import datetime, timezone
from decimal import Decimal
from uuid import uuid4

import websockets
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.api import get_current_user
from app.config import get_settings
from app.database import get_db_session
from app.models import User, UserWorkspace

router = APIRouter(prefix="/ctrader", tags=["cTrader"])
DEMO_WS = "wss://demo.ctraderapi.com:5036"
TIMEOUT_SECONDS = 12


def _cipher() -> Fernet:
    key = get_settings().ctrader_token_encryption_key
    if not key:
        raise HTTPException(status_code=503, detail="cTrader token encryption is not configured")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError):
        raise HTTPException(status_code=503, detail="cTrader token encryption is misconfigured")


async def _access_token(session: AsyncSession, user: User) -> str:
    settings = get_settings()
    if settings.ctrader_environment.lower() != "demo":
        raise HTTPException(status_code=503, detail="This feed is restricted to cTrader Demo")
    workspace = await session.get(UserWorkspace, user.id)
    saved = dict(workspace.settings or {}) if workspace else {}
    account = saved.get("ctrader") or {}
    if account.get("environment") != "demo" or account.get("status") != "authorized_pending_account_check":
        raise HTTPException(status_code=409, detail="Connect a cTrader Demo account first")
    try:
        return _cipher().decrypt(account["access_token_ciphertext"].encode("ascii")).decode("utf-8")
    except (KeyError, InvalidToken, UnicodeEncodeError, ValueError):
        raise HTTPException(status_code=401, detail="cTrader authorization is unavailable; reconnect the Demo account")


async def _request(ws, payload_type: int, payload: dict, expected_type: int) -> dict:
    message_id = str(uuid4())
    await ws.send(json.dumps({"clientMsgId": message_id, "payloadType": payload_type, "payload": payload}))
    async def receive_expected():
        while True:
            message = json.loads(await ws.recv())
            kind = int(message.get("payloadType", 0))
            if kind == 2142:
                details = message.get("payload") or {}
                code = details.get("errorCode", "cTrader_error")
                raise HTTPException(status_code=502, detail=f"cTrader rejected the request ({code})")
            if kind == expected_type and (not message.get("clientMsgId") or message["clientMsgId"] == message_id):
                return message.get("payload") or {}
    try:
        return await asyncio.wait_for(receive_expected(), timeout=TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail="cTrader Demo did not return a response in time")
    except (websockets.exceptions.WebSocketException, json.JSONDecodeError):
        raise HTTPException(status_code=502, detail="Could not communicate with cTrader Demo")


async def _open_demo_session(access_token: str):
    settings = get_settings()
    if not settings.ctrader_client_id or not settings.ctrader_client_secret:
        raise HTTPException(status_code=503, detail="cTrader application credentials are not configured")
    try:
        ws = await websockets.connect(DEMO_WS, open_timeout=TIMEOUT_SECONDS, close_timeout=3)
    except (OSError, websockets.exceptions.WebSocketException, asyncio.TimeoutError):
        raise HTTPException(status_code=502, detail="Could not connect to cTrader Demo")
    try:
        await _request(ws, 2100, {"clientId": settings.ctrader_client_id, "clientSecret": settings.ctrader_client_secret}, 2101)
        accounts = await _request(ws, 2149, {"accessToken": access_token}, 2150)
        return ws, accounts
    except Exception:
        await ws.close()
        raise


def _demo_accounts(account_list: dict) -> list[dict]:
    return [
        item for item in account_list.get("ctidTraderAccount", [])
        if item.get("isLive") is False and item.get("ctidTraderAccountId") is not None
    ]


async def _authorize_demo_account(ws, access_token: str, account_id: int, account_list: dict) -> None:
    if not any(int(item["ctidTraderAccountId"]) == account_id for item in _demo_accounts(account_list)):
        raise HTTPException(status_code=403, detail="That account was not verified as a cTrader Demo account")
    await _request(ws, 2102, {"ctidTraderAccountId": account_id, "accessToken": access_token}, 2103)


@router.get("/accounts")
async def list_demo_accounts(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    access_token = await _access_token(session, user)
    ws, response = await _open_demo_session(access_token)
    await ws.close()
    return {
        "environment": "demo",
        "accounts": [
            {"account_id": int(item["ctidTraderAccountId"]), "login": item.get("traderLogin")}
            for item in _demo_accounts(response)
        ],
    }


async def _receive_spot(ws, symbol_id: int) -> dict:
    async def receive():
        while True:
            message = json.loads(await ws.recv())
            kind = int(message.get("payloadType", 0))
            if kind == 2142:
                details = message.get("payload") or {}
                code = details.get("errorCode", "cTrader_error")
                raise HTTPException(status_code=502, detail=f"cTrader rejected the quote request ({code})")
            if kind == 2131:
                event = message.get("payload") or {}
                if int(event.get("symbolId", 0)) == symbol_id:
                    return event
    try:
        return await asyncio.wait_for(receive(), timeout=TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail="cTrader did not return an XAUUSD quote in time")
    except (websockets.exceptions.WebSocketException, json.JSONDecodeError):
        raise HTTPException(status_code=502, detail="Could not receive a cTrader Demo quote")


@router.get("/quote")
async def get_demo_quote(
    account_id: int = Query(gt=0),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    access_token = await _access_token(session, user)
    ws, account_list = await _open_demo_session(access_token)
    try:
        await _authorize_demo_account(ws, access_token, account_id, account_list)
        symbols = await _request(
            ws, 2114, {"ctidTraderAccountId": account_id, "includeArchivedSymbols": False}, 2115
        )
        xauusd = next((
            item for item in symbols.get("symbol", [])
            if str(item.get("symbolName", "")).replace("/", "").upper() == "XAUUSD"
        ), None)
        if xauusd is None:
            raise HTTPException(status_code=404, detail="XAUUSD is not available on this Demo account")
        symbol_id = int(xauusd["symbolId"])
        details = await _request(
            ws, 2116, {"ctidTraderAccountId": account_id, "symbolId": [symbol_id]}, 2117
        )
        full_symbol = next((item for item in details.get("symbol", []) if int(item.get("symbolId", 0)) == symbol_id), None)
        if full_symbol is None:
            raise HTTPException(status_code=502, detail="cTrader did not return XAUUSD symbol details")
        await _request(
            ws, 2127,
            {"ctidTraderAccountId": account_id, "symbolId": [symbol_id], "subscribeToSpotTimestamp": True},
            2128,
        )
        spot = await _receive_spot(ws, symbol_id)
    finally:
        await ws.close()
    bid_raw, ask_raw = spot.get("bid"), spot.get("ask")
    bid = Decimal(str(bid_raw)) / Decimal(100000) if bid_raw is not None else None
    ask = Decimal(str(ask_raw)) / Decimal(100000) if ask_raw is not None else None
    if bid is None and ask is None:
        raise HTTPException(status_code=502, detail="cTrader returned a quote without bid or ask")
    price = (bid + ask) / 2 if bid is not None and ask is not None else (bid or ask)
    stamp = spot.get("timestamp")
    now = datetime.now(timezone.utc)
    if stamp is None:
        event_time = now
    else:
        stamp_value = int(stamp)
        event_time = datetime.fromtimestamp(
            stamp_value / 1000 if stamp_value > 10_000_000_000 else stamp_value,
            tz=timezone.utc,
        )
    quote_age_seconds = (now - event_time).total_seconds()
    return {
        "symbol": "XAUUSD",
        "environment": "demo",
        "source": "ctrader_demo",
        "bid": bid,
        "ask": ask,
        "price": price,
        "event_time": event_time,
        "source_connected": True,
        "quote_fresh": -30 <= quote_age_seconds <= 90,
    }
