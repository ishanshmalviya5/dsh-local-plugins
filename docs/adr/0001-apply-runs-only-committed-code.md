# Apply runs only committed code

Coding agents edit local plugin repos, so the working tree may hold half-finished work at any moment. Apply refuses when there are uncommitted edits and asks for a Commit first, instead of committing them itself. The cost is one extra step for hand edits.

No other action (Update, Dependency overrides) commits your files either; they refuse in the same way.

Status: accepted. Apply, Update and Dependency overrides refuse; Reapply all still auto-commits until it restores the Running version instead.
