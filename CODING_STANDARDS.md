# Coding standards (for review)

The invariants in [CONTRIBUTING.md](CONTRIBUTING.md#invariants) apply. These are the judgement calls no check covers.

## Automatic and destructive actions

For any action that runs without a click, or that removes, reverts, unlinks or resets something, find the code and the test for each case:

1. **Another profile** shares the same dsh home and may be using the plugin.
2. **A second agent** session is already working on the same repo.
3. **A restart** or crash partway through, including a dsh restart that kills a running agent.
4. **A plugin the user removed** or deleted, which must stay removed.

A case that cannot happen is fine; say why in the review.
