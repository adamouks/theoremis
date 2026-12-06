# Vendored components

Code copied from other projects, kept apart from Theoremis's own so its license and origin stay
clear. Each folder holds its upstream license. The full notices are in
[THIRD_PARTY_NOTICES.md](../../../THIRD_PARTY_NOTICES.md).

| Folder | What | From | License |
| --- | --- | --- | --- |
| `thinking-orbs/` | The animated canvas orb on the website's front page (`site/src/orb.ts`) | [Libraries.dev](https://github.com/Jakubantalik/Libraries.dev) `packages/thinking-orbs/src` at `422180dd`, via [Agents Kit](https://github.com/agents-ui/agents-kit) at `d84eceae` | MIT |

Local changes, kept to what Theoremis's compiler settings require:

- `thinking-orbs/engine/core.ts`: the unused `rMin` parameter of `paint` is named `_rMin`
  (`noUnusedParameters`). Its position and default are unchanged.

The app itself doesn't use the orb; the website imports it from here.
