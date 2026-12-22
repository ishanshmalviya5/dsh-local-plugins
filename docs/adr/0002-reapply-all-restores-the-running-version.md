# Reapply all restores the running version

After dsh is reinstalled or upgraded, Reapply all switches each plugin back to the exact commit that was running, including after a rollback. It does not check origins, merge updates or pick up newer commits, so a conflict or an offline origin can never leave a plugin switched off. Updating is a separate action.

Status: accepted for a reinstall of the same dsh version, not yet implemented. For dsh upgrades it is superseded by ADR-0003.
