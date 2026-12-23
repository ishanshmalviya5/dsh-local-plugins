# Local Plugins

Keeping your own edited versions of dsh plugins running, and keeping them current with their authors.

## Language

**Local plugin**:
A plugin whose source you keep as your own git repo so that you can change it.
_Avoid_: Managed plugin, custom plugin

Local Plugins, this plugin, is always one of them. It cannot be unlinked, only deleted.

**Built-in plugin**:
A plugin that ships as part of dsh itself.
_Avoid_: Core package, core override

**Origin**:
Where a local plugin's releases come from.
_Avoid_: Source, registry

**Commit**:
Saving your edits as a version that can be run.

**Apply**:
Making a committed version the one dsh runs.
_Avoid_: Deploy, activate

**Running version**:
The exact commit of a local plugin that was last applied.
_Avoid_: Deployed version, live snapshot

**Update**:
Combining a newer release from the origin with your own commits. It does not change the running version.

**Unlink**:
Going back to the original plugin while keeping your repo.
_Avoid_: Restore, restore original

**Delete**:
Removing a local plugin, with its repo moved to the trash rather than erased. Deleting Local Plugins first returns every other plugin to stock.

**Link lost**:
The state where a local plugin should be running but dsh is no longer using it.
_Avoid_: Reapply required

**Stock**:
A plugin as its author or dsh ships it, without your commits.
_Avoid_: Original

**Reapply**:
Having an agent rebuild your changes on the stock latest release after a dsh upgrade.
_Avoid_: Reapply all, replay

**Update toast**:
A short message saying a newer release is available.

**Attention card**:
A message that stays on screen until dismissed, about a problem that needs you to act.
_Avoid_: Notification, badge
