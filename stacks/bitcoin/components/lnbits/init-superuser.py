import asyncio
import os

from lnbits.core.crud import get_account, get_account_by_username
from lnbits.core.crud.settings import get_settings_by_tag, set_settings_field
from lnbits.core.helpers import migrate_databases
from lnbits.core.models import Account, UserExtra
from lnbits.core.services.users import create_user_account_no_ckeck


async def sync_settings() -> None:
    # On an empty settings table the main process seeds all settings from env.
    # Existing settings (including after an Admin UI reset) ignore env, so sync
    # the component-managed settings into the database before startup.
    if await get_settings_by_tag("core") is None:
        return

    await set_settings_field(
        "lnbits_allow_new_accounts",
        os.environ["LNBITS_ALLOW_NEW_ACCOUNTS"].lower() == "true",
    )
    await set_settings_field(
        "lnbits_allow_custom_wallet_lightning_addresses",
        os.environ["LNBITS_ALLOW_CUSTOM_WALLET_LIGHTNING_ADDRESSES"].lower() == "true",
    )
    await set_settings_field("lnbits_baseurl", os.environ["LNBITS_BASEURL"])
    await set_settings_field(
        "lnbits_backend_wallet_class",
        os.environ["LNBITS_BACKEND_WALLET_CLASS"],
    )
    await set_settings_field(
        "nwc_pairing_url", os.environ.get("NWC_PAIRING_URL") or None
    )
    await set_settings_field(
        "auth_allowed_methods",
        [m for m in os.environ["AUTH_ALLOWED_METHODS"].split(",") if m],
    )
    oidc = {
        "oidc_discovery_url": os.environ.get("OIDC_DISCOVERY_URL"),
        "oidc_client_id": os.environ.get("OIDC_CLIENT_ID"),
        "oidc_client_secret": os.environ.get("OIDC_CLIENT_SECRET"),
        "oidc_client_custom_org": os.environ.get("OIDC_CLIENT_CUSTOM_ORG"),
        "oidc_client_custom_icon": os.environ.get("OIDC_CLIENT_CUSTOM_ICON"),
    }
    for key, value in oidc.items():
        if value is not None:
            await set_settings_field(key, value)


async def main() -> None:
    await migrate_databases()
    await sync_settings()

    user_id = os.environ["SUPER_USER"]
    username = os.environ["SUPERUSER_USERNAME"]
    password = os.environ["SUPERUSER_PASSWORD"]

    account = await get_account(user_id)
    if account:
        if account.username != username:
            raise RuntimeError(
                f"Account {user_id} has username '{account.username}', expected '{username}'"
            )
        print(f"LNbits superuser '{username}' already exists")
        return

    existing = await get_account_by_username(username, active_only=False)
    if existing:
        raise RuntimeError(
            f"Username '{username}' already exists with a different account id; "
            "set lnbits:superuser/id to the existing account id"
        )

    account = Account(
        id=user_id,
        username=username,
        extra=UserExtra(provider="lnbits"),
    )
    account.hash_password(password)
    await create_user_account_no_ckeck(account)
    print(f"Created LNbits superuser '{username}'")


asyncio.run(main())
