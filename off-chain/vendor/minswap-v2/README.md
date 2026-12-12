# Minswap DEX V2 blueprint (vendored)

`plutus.json` is the compiled Aiken blueprint of Minswap DEX V2, copied
unchanged from the Minswap repository. All credit for the contracts goes to
Minswap Labs.

- Source: https://github.com/minswap/minswap-dex-v2/blob/c3293ad435792ba502f5a2b1691c6736e5f167e6/plutus.json
- Commit: `c3293ad435792ba502f5a2b1691c6736e5f167e6` (main, fetched 11 December 2026)
- Aiken sources for the same commit: https://github.com/minswap/minswap-dex-v2/tree/c3293ad435792ba502f5a2b1691c6736e5f167e6
- Licence: GNU General Public License v3.0, as stated in the repository's
  `LICENSE.md`, copied here unchanged. (The blueprint's own preamble and
  `aiken.toml` say Apache-2.0; the repository licence file is GPL-3.0, so this
  copy is treated as GPL-3.0.) Both licences allow redistribution of an
  unmodified copy with its licence and a pointer to the source, which is what
  this folder holds.

Used by `off-chain/src/dex/minswap-devnet.ts`, which applies the parameters
for a private deployment on a local devnet. See `docs/minswap-devnet.md`.
