"""cTrader Open API OAuth handshake for account verification.

This module only authorizes a cTrader account and stores encrypted OAuth tokens.
It does not place orders or enable live trading.
"""
from datetime import datetime, timedelta, timezone
from secrets import token_urlsafe
from urllib.parse import urlencode

import httpx
import jwt
from cryptography.fernet import Fernet
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import HTMLResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.api import get_current_user
from app.config import get_settings
from app.database import get_db_session
from app.models import User, UserWorkspace

router = APIRouter(prefix="/ctrader", tags=["cTrader"])
TOKEN_URL = "https://openapi.ctrader.com/apps/token"
AUTHORIZE_URL = "https://id.ctrader.com/my/settings/openapi/grantingaccess/"


def _fernet() -> Fernet:
    key = get_settings().ctrader_token_encryption_key
    if not key:
        raise HTTPException(status_code=503, detail="CTRADER_TOKEN_ENCRYPTION_KEY is not configured")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError):
        raise HTTPException(status_code=503, detail="CTRADER_TOKEN_ENCRYPTION_KEY must be a valid Fernet key")


def _settings_ready() -> None:
    settings = get_settings()
    if not settings.ctrader_client_id or not settings.ctrader_client_secret:
        raise HTTPException(status_code=503, detail="cTrader Open API credentials are not configured")
    if not settings.ctrader_redirect_uri:
        raise HTTPException(status_code=503, detail="CTRADER_REDIRECT_URI is not configured")
    if not settings.jwt_secret:
        raise HTTPException(status_code=503, detail="JWT_SECRET is not configured")
    if settings.ctrader_environment.lower() != "demo":
        raise HTTPException(status_code=503, detail="This cTrader connection flow is restricted to demo")


@router.get("/connect")
async def begin_connect(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    """Create a short-lived, one-use OAuth state and return the cTrader consent URL."""
    _settings_ready()
    _fernet()
    settings = get_settings()
    nonce = token_urlsafe(32)
    now = datetime.now(timezone.utc)
    state = jwt.encode(
        {
            "sub": user.id,
            "purpose": "ctrader_oauth",
            "jti": nonce,
            "aud": "ctrader",
            "iat": now,
            "exp": now + timedelta(minutes=10),
        },
        settings.jwt_secret,
        algorithm="HS256",
    )

    workspace = await session.get(UserWorkspace, user.id)
    workspace_settings = dict(workspace.settings or {}) if workspace else {}
    workspace_settings["ctrader_oauth_state"] = nonce
    if workspace is None:
        workspace = UserWorkspace(user_id=user.id, settings=workspace_settings)
        session.add(workspace)
    else:
        workspace.settings = workspace_settings
    await session.commit()

    params = urlencode(
        {
            "client_id": settings.ctrader_client_id,
            "redirect_uri": settings.ctrader_redirect_uri,
            "scope": "accounts",
            "product": "web",
            "state": state,
        }
    )
    return {"authorization_url": f"{AUTHORIZE_URL}?{params}", "environment": "demo"}


@router.get("/callback", response_class=HTMLResponse)
async def finish_connect(
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
    session: AsyncSession = Depends(get_db_session),
):
    """Validate OAuth state, exchange the short-lived code, and encrypt tokens at rest."""
    if error:
        return HTMLResponse("<h1>cTrader connection was not approved</h1>", status_code=400)
    if not code or not state:
        raise HTTPException(status_code=400, detail="Missing cTrader authorization code or state")

    _settings_ready()
    cipher = _fernet()
    settings = get_settings()
    try:
        claims = jwt.decode(state, settings.jwt_secret, algorithms=["HS256"], audience="ctrader")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=400, detail="Invalid or expired OAuth state")
    if claims.get("purpose") != "ctrader_oauth" or not claims.get("sub") or not claims.get("jti"):
        raise HTTPException(status_code=400, detail="Invalid OAuth state")

    workspace = await session.get(UserWorkspace, claims["sub"])
    saved_settings = dict(workspace.settings or {}) if workspace else {}
    if not workspace or saved_settings.get("ctrader_oauth_state") != claims["jti"]:
        raise HTTPException(status_code=400, detail="OAuth state was already used or has expired")

    saved_settings.pop("ctrader_oauth_state", None)
    workspace.settings = saved_settings
    await session.commit()

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(
                TOKEN_URL,
                params={
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": settings.ctrader_redirect_uri,
                    "client_id": settings.ctrader_client_id,
                    "client_secret": settings.ctrader_client_secret,
                },
            )
            response.raise_for_status()
            token_data = response.json()
    except (httpx.HTTPError, ValueError):
        raise HTTPException(status_code=502, detail="Could not exchange the cTrader authorization code")

    access_token = token_data.get("accessToken")
    refresh_token = token_data.get("refreshToken")
    if token_data.get("errorCode") or not access_token or not refresh_token:
        raise HTTPException(status_code=502, detail="cTrader did not return valid OAuth tokens")

    saved_settings["ctrader"] = {
        "environment": "demo",
        "status": "authorized_pending_account_check",
        "access_token_ciphertext": cipher.encrypt(access_token.encode()).decode("ascii"),
        "refresh_token_ciphertext": cipher.encrypt(refresh_token.encode()).decode("ascii"),
        "expires_at": (
            datetime.now(timezone.utc)
            + timedelta(seconds=int(token_data.get("expiresIn", 0)))
        ).isoformat(),
    }
    workspace.settings = saved_settings
    await session.commit()

    return HTMLResponse(
        "<h1>cTrader authorization received</h1>"
        "<p>Your token was stored encrypted. The website can now request read-only quotes from a verified Demo account.</p>"
        "<p><a href=\"https://xauusd-ai-command-centre.onrender.com\">Return to the XAUUSD dashboard</a></p>",
        status_code=200,
    )
