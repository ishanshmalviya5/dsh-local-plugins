# Apply runs only committed code

Coding agents edit local plugin repos, so the working tree may hold half-finished work at any moment. Apply refuses when there are uncommitted edits and asks for a Commit first, instead of committing them itself. The cost is one extra step for hand edits.

No other action (Update, Dependency overrides) commits your files either; they refuse in the same way.

Status: accepted. Apply, Update and Dependency overrides refuse; Reapply all commits nothing: it restores the Running version (ADR 0002). Reapply, which has an agent rebuild your changes after a dsh upgrade (ADR 0003), is the exception: it first commits uncommitted edits so the agent sees them, and applies nothing.
