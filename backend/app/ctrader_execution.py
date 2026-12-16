"""Demo-only cTrader account discovery and manually confirmed order execution."""
import asyncio
import json
from decimal import Decimal
from uuid import uuid4

import websockets
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Literal

from app.auth.api import get_current_user
from app.config import get_settings
from app.database import get_db_session
from app.models import User, UserWorkspace

router = APIRouter(prefix="/ctrader", tags=["cTrader"])
DEMO_WS = "wss://demo.ctraderapi.com:5036"
TIMEOUT_SECONDS = 12
MAX_VOLUME_CENTS = 1000  # cTrader volume is in 0.01-unit increments; max 10 units.
TRADE_PERMISSION = 1


class DemoOrderRequest(BaseModel):
    account_id: int = Field(gt=0)
    side: Literal["BUY", "SELL"]
    volume_cents: int = Field(ge=100, le=MAX_VOLUME_CENTS)
    stop_loss_distance: Decimal = Field(gt=0, le=Decimal("100"))
    take_profit_distance: Decimal = Field(gt=0, le=Decimal("100"))
    confirm_demo_order: bool


def _cipher() -> Fernet:
    key = get_settings().ctrader_token_encryption_key
    if not key:
        raise HTTPException(status_code=503, detail="cTrader token encryption is not configured")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError):
        raise HTTPException(status_code=503, detail="cTrader token encryption is misconfigured")


async def _access_token(session: AsyncSession, user: User) -> str:
    if get_settings().ctrader_environment.lower() != "demo":
        raise HTTPException(status_code=503, detail="cTrader execution is locked to Demo")
    workspace = await session.get(UserWorkspace, user.id)
    saved = dict(workspace.settings or {}) if workspace else {}
    account = saved.get("ctrader") or {}
    if account.get("environment") != "demo" or account.get("status") != "authorized_pending_account_check":
        raise HTTPException(status_code=409, detail="Connect cTrader again and approve trading access for a Demo account")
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
            if kind in (2132, 2142):
                details = message.get("payload") or {}
                code = details.get("errorCode", "cTrader_error")
                raise HTTPException(status_code=502, detail=f"cTrader rejected the request ({code})")
            if kind == expected_type and (not message.get("clientMsgId") or message["clientMsgId"] == message_id):
                return message.get("payload") or {}
    try:
        return await asyncio.wait_for(receive_expected(), timeout=TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail="cTrader did not respond in time")
    except (websockets.exceptions.WebSocketException, json.JSONDecodeError):
        raise HTTPException(status_code=502, detail="Could not communicate with cTrader Demo")


async def _open_account_session(access_token: str, account_id: int | None = None):
    settings = get_settings()
    if not settings.ctrader_client_id or not settings.ctrader_client_secret:
        raise HTTPException(status_code=503, detail="cTrader application credentials are not configured")
    try:
        ws = await websockets.connect(DEMO_WS, open_timeout=TIMEOUT_SECONDS, close_timeout=3)
    except (OSError, websockets.exceptions.WebSocketException, asyncio.TimeoutError):
        raise HTTPException(status_code=502, detail="Could not connect to cTrader Demo")
    try:
        await _request(ws, 2100, {"clientId": settings.ctrader_client_id, "clientSecret": settings.ctrader_client_secret}, 2101)
        account_list = await _request(ws, 2149, {"accessToken": access_token}, 2150)
        accounts = account_list.get("ctidTraderAccount", [])
        permission = account_list.get("permissionScope")
        demo_accounts = [
            item for item in accounts
            if item.get("isLive") is False and item.get("ctidTraderAccountId") is not None
        ]
        if account_id is None:
            return ws, demo_accounts, permission
        chosen = next((item for item in demo_accounts if int(item["ctidTraderAccountId"]) == account_id), None)
        if chosen is None:
            raise HTTPException(status_code=403, detail="Selected account is not verified as a cTrader Demo account")
        if permission not in (TRADE_PERMISSION, 'SCOPE_TRADE'):
            raise HTTPException(status_code=403, detail="Reconnect cTrader and approve trading access before placing a Demo order")
        await _request(ws, 2102, {"ctidTraderAccountId": account_id, "accessToken": access_token}, 2103)
        return ws, chosen, permission
    except Exception:
        await ws.close()
        raise


@router.get("/accounts")
async def list_demo_accounts(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    access_token = await _access_token(session, user)
    ws, accounts, permission = await _open_account_session(access_token)
    await ws.close()
    return {
        "environment": "demo",
        "can_trade": permission in (TRADE_PERMISSION, 'SCOPE_TRADE'),
        "accounts": [
            {"account_id": int(item["ctidTraderAccountId"]), "login": item.get("traderLogin")}
            for item in accounts
        ],
    }


@router.post("/orders/demo")
async def place_demo_order(
    payload: DemoOrderRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    if not payload.confirm_demo_order:
        raise HTTPException(status_code=400, detail="Confirm that this order is for a Demo account")
    access_token = await _access_token(session, user)
    ws, account, _ = await _open_account_session(access_token, payload.account_id)
    account_id = int(account["ctidTraderAccountId"])
    try:
        symbols = await _request(
            ws, 2114, {"ctidTraderAccountId": account_id, "includeArchivedSymbols": False}, 2115
        )
        xauusd = next((item for item in symbols.get("symbol", []) if item.get("symbolName") == "XAUUSD"), None)
        if xauusd is None:
            raise HTTPException(status_code=404, detail="XAUUSD is not available on this Demo account")
        order_payload = {
            "ctidTraderAccountId": account_id,
            "symbolId": int(xauusd["symbolId"]),
            "orderType": 1,
            "tradeSide": 1 if payload.side == "BUY" else 2,
            "volume": payload.volume_cents,
            "relativeStopLoss": int(payload.stop_loss_distance * 100000),
            "relativeTakeProfit": int(payload.take_profit_distance * 100000),
            "label": "XAUUSD-AI-DEMO",
        }
        result = await _request(ws, 2106, order_payload, 2126)
    finally:
        await ws.close()
    execution_type = result.get("executionType")
    if execution_type in (7, "ORDER_REJECTED"):
        raise HTTPException(status_code=502, detail="cTrader rejected the Demo order")
    return {
        "status": "accepted",
        "environment": "demo",
        "symbol": "XAUUSD",
        "side": payload.side,
        "volume_cents": payload.volume_cents,
        "execution_type": execution_type,
        "message": "cTrader Demo order request was accepted; check cTrader for final execution status.",
    }
