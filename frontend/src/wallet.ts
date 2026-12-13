import { BrowserWallet } from "@meshsdk/core";

// Plain CIP-30 through Mesh's BrowserWallet. @meshsdk/react has only a beta
// that pins other Mesh versions, so it is not used.
export const installedWallets = () => BrowserWallet.getInstalledWallets();

export async function connect(name: string) {
  const wallet = await BrowserWallet.enable(name);
  return { wallet, address: await wallet.getChangeAddress() };
}
