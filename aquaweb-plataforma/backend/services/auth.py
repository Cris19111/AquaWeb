"""Autenticación JWT ES256/RS256 vía Supabase JWKS y control de acceso por usuario."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import logging

from fastapi import Header, HTTPException, status
import jwt
from jwt import PyJWKClient

from backend.config import settings

logger = logging.getLogger("aquaweb.auth")

LOCAL_FALLBACK_USER_ID = "00000000-0000-4000-8000-000000000001"


@dataclass(frozen=True)
class AuthUser:
    id: str
    email: str | None = None
    access_token: str | None = None


@lru_cache(maxsize=4)
def _get_jwks_client(jwks_url: str) -> PyJWKClient:
    return PyJWKClient(jwks_url, cache_keys=True, lifespan=3600)


def verify_supabase_jwt(token: str) -> AuthUser:
    """Valida un JWT emitido por Supabase Auth usando su endpoint JWKS público."""
    if not token or not token.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de sesión ausente.",
        )
    try:
        jwk_client = _get_jwks_client(settings.supabase_jwks_url)
        signing_key = jwk_client.get_signing_key_from_jwt(token.strip())
        payload = jwt.decode(
            token.strip(),
            signing_key.key,
            algorithms=["ES256", "RS256"],
            audience="authenticated",
            leeway=30,
        )
        sub = payload.get("sub")
        if not sub:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token inválido: falta claim 'sub'.",
            )
        return AuthUser(id=str(sub), email=payload.get("email"), access_token=token.strip())
    except HTTPException:
        raise
    except Exception as err:
        logger.warning("Fallo validando JWT de Supabase: %s", err)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesión inválida o expirada. Inicia sesión nuevamente.",
        ) from err


def _extract_bearer(authorization: str | None) -> str | None:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return None


def get_current_user(
    authorization: str | None = Header(default=None, alias="Authorization"),
) -> AuthUser:
    """Exige un JWT Bearer válido de Supabase Auth cuando AUTH_REQUIRED=true."""
    token = _extract_bearer(authorization)
    if not settings.auth_required:
        if token:
            return verify_supabase_jwt(token)
        return AuthUser(id=LOCAL_FALLBACK_USER_ID, email="demo@aquaweb.local")
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Autenticación requerida. Inicia sesión con tu cuenta.",
        )
    return verify_supabase_jwt(token)


def verify_write_access(
    authorization: str | None = Header(default=None, alias="Authorization"),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
) -> None:
    """Autoriza escritura con JWT válido de Supabase o con cabecera X-API-Key."""
    token = _extract_bearer(authorization)
    if token:
        verify_supabase_jwt(token)
        return
    if settings.api_key:
        if x_api_key and x_api_key == settings.api_key:
            return
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Cabecera X-API-Key inválida o sesión requerida.",
        )
    if settings.auth_required:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Autenticación requerida.",
        )
