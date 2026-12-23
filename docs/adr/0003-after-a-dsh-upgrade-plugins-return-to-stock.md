# After a dsh upgrade, plugins return to stock and an agent re-applies your changes

A copy of a plugin edited against the old dsh may not work on the new one. After a dsh upgrade, a script shipped with this plugin returns every plugin to its stock latest release. Reapply then opens an agent with a prompt to rebuild the earlier features against the new dsh and that release. This trades instant restoration of your changes for a dsh that works right after the upgrade. Your commits are kept, and together with the captured Work on it features they are what the agent rebuilds from.

Local Plugins is itself a local plugin, added by default with no changes of yours. If you have changed it, its Reapply starts automatically after an upgrade, because the other plugins depend on it.

The script runs on the first start after an upgrade and can also be run from a terminal when dsh will not start.

Status: accepted, implemented in 0.4.0.
