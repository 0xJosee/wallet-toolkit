// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { clearVault } from "@/lib/keys/vault";
import { useSettings } from "@/state/settings";
import { useWallets } from "@/state/wallets";

const walletsInitial = useWallets.getState();
const evmAddr = "0x52908400098527886E0F7030069857D2E4169EE7";

beforeEach(async () => {
  useWallets.setState(walletsInitial, true);
  useSettings.setState({ settings: { ...DEFAULT_SETTINGS } });
  localStorage.clear();
  await clearVault();
});

describe("useWallets", () => {
  it("adds watch-only addresses with dedupe and reports invalid", () => {
    const kp = Keypair.generate();
    const a = kp.publicKey.toBase58();
    const r = useWallets
      .getState()
      .addAddresses(`${a} ${a} ${evmAddr} ${evmAddr.toLowerCase()} nope`);
    expect(r.added).toBe(2);
    expect(r.invalid).toEqual(["nope"]);
    const e = useWallets.getState().entries;
    expect(e.map((x) => x.chain)).toEqual(["solana", "evm"]);
    expect(e[0].keypair).toBeNull();
    expect(useWallets.getState().signerFor(a)).toBeNull();
  });

  it("flags secrets pasted into the address box", () => {
    const kp = Keypair.generate();
    const r = useWallets.getState().addAddresses(bs58.encode(kp.secretKey));
    expect(r.secretDetected).toBe(true);
    expect(useWallets.getState().entries).toHaveLength(0);
  });

  it("upgrades a watch-only entry in place and memoizes the signer", () => {
    const kp = Keypair.generate();
    const a = kp.publicKey.toBase58();
    useWallets.getState().addAddresses(a);
    const label = useWallets.getState().entries[0].label;
    const r = useWallets.getState().importSecrets(bs58.encode(kp.secretKey));
    expect(r.added).toBe(1);
    expect(useWallets.getState().entries).toHaveLength(1);
    expect(useWallets.getState().entries[0].label).toBe(label);
    const s = useWallets.getState().signerFor(a);
    expect(s?.kind).toBe("keypair");
    expect(useWallets.getState().signerFor(a)).toBe(s);
    // re-import of an already-keyed address is not counted
    expect(
      useWallets.getState().importSecrets(bs58.encode(kp.secretKey)).added,
    ).toBe(0);
  });

  it("imports new secrets and reports errors", () => {
    const kp = Keypair.generate();
    const r = useWallets
      .getState()
      .importSecrets(`${bs58.encode(kp.secretKey)}\ngarbage`);
    expect(r.added).toBe(1);
    expect(r.errors).toHaveLength(1);
    expect(useWallets.getState().entries[0].keypair).not.toBeNull();
  });

  it("feeSponsor requires a key and is cleared on remove/clear", () => {
    const watch = Keypair.generate().publicKey.toBase58();
    const kp = Keypair.generate();
    const a = kp.publicKey.toBase58();
    useWallets.getState().addAddresses(watch);
    useWallets.getState().importSecrets(bs58.encode(kp.secretKey));
    expect(() => useWallets.getState().setFeeSponsor(watch)).toThrow(
      "not_signer",
    );
    useWallets.getState().setFeeSponsor(a);
    expect(useWallets.getState().feeSponsor).toBe(a);
    useWallets.getState().remove(a);
    expect(useWallets.getState().feeSponsor).toBeNull();
    expect(useWallets.getState().entries).toHaveLength(1);
    useWallets.getState().importSecrets(bs58.encode(kp.secretKey));
    useWallets.getState().setFeeSponsor(a);
    useWallets.getState().setFeeSponsor(null);
    expect(useWallets.getState().feeSponsor).toBeNull();
    useWallets.getState().setFeeSponsor(a);
    useWallets.getState().clear();
    expect(useWallets.getState().entries).toHaveLength(0);
    expect(useWallets.getState().feeSponsor).toBeNull();
  });

  it("saves to device and restores keyed entries only", async () => {
    const kp = Keypair.generate();
    const watch = Keypair.generate().publicKey.toBase58();
    const a = kp.publicKey.toBase58();
    useWallets.getState().addAddresses(watch);
    await expect(
      useWallets.getState().saveToDevice("longenough"),
    ).rejects.toThrow("nothing_to_save");
    useWallets.getState().importSecrets(bs58.encode(kp.secretKey));
    await expect(useWallets.getState().saveToDevice("short")).rejects.toThrow(
      "weak_password",
    );
    await useWallets.getState().saveToDevice("longenough");
    useWallets.getState().clear();
    await expect(
      useWallets.getState().unlockFromDevice("wrongpassword"),
    ).rejects.toThrow("wrong_password");
    expect(await useWallets.getState().unlockFromDevice("longenough")).toBe(1);
    const e = useWallets.getState().entries;
    expect(e).toHaveLength(1);
    expect(e[0].address).toBe(a);
    expect(e[0].keypair).not.toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain(
      bs58.encode(kp.secretKey),
    );
    await useWallets.getState().forgetDevice();
    await expect(
      useWallets.getState().unlockFromDevice("longenough"),
    ).rejects.toThrow("no_vault");
  });
});

describe("useSettings", () => {
  it("rejects non-allowlisted custom RPC", () => {
    useSettings.getState().update({ customSolRpc: "https://evil.com" });
    expect(useSettings.getState().settings.customSolRpc).toBeNull();
    useSettings
      .getState()
      .update({ customSolRpc: "https://mainnet.helius-rpc.com/?api-key=x" });
    expect(useSettings.getState().settings.customSolRpc).not.toBeNull();
    useSettings.getState().update({ customSolRpc: null });
    expect(useSettings.getState().settings.customSolRpc).toBeNull();
  });

  it("keeps old values for invalid numbers and enums", () => {
    const u = useSettings.getState().update;
    u({ dustUsd: -1 });
    u({ dustUsd: Number.NaN });
    expect(useSettings.getState().settings.dustUsd).toBe(
      DEFAULT_SETTINGS.dustUsd,
    );
    u({ dustUsd: 5 });
    expect(useSettings.getState().settings.dustUsd).toBe(5);
    u({ jupiterRps: 0 });
    u({ jupiterRps: Infinity });
    expect(useSettings.getState().settings.jupiterRps).toBe(1);
    u({ slippageBps: 5001 });
    u({ slippageBps: 1.5 });
    u({ slippageBps: -1 });
    expect(useSettings.getState().settings.slippageBps).toBeNull();
    u({ slippageBps: 50 });
    expect(useSettings.getState().settings.slippageBps).toBe(50);
    u({ slippageBps: null });
    expect(useSettings.getState().settings.slippageBps).toBeNull();
    u({ maxPriorityMicroLamports: -5 });
    expect(useSettings.getState().settings.maxPriorityMicroLamports).toBe(
      DEFAULT_SETTINGS.maxPriorityMicroLamports,
    );
    u({ priorityLevel: "Extreme" as never });
    expect(useSettings.getState().settings.priorityLevel).toBe("Medium");
    u({ priorityLevel: "High" });
    expect(useSettings.getState().settings.priorityLevel).toBe("High");
    u({ jupiterApiKey: "k" });
    expect(useSettings.getState().settings.jupiterApiKey).toBe("k");
    u({ jupiterApiKey: "" });
    expect(useSettings.getState().settings.jupiterApiKey).toBeNull();
  });

  it("persists only settings and merges defaults on rehydrate", async () => {
    useSettings.getState().update({ dustUsd: 7 });
    const raw = JSON.parse(localStorage.getItem("wt-settings-v1")!);
    expect(Object.keys(raw.state)).toEqual(["settings"]);
    localStorage.setItem(
      "wt-settings-v1",
      JSON.stringify({ state: { settings: { dustUsd: 9 } }, version: 0 }),
    );
    await useSettings.persist.rehydrate();
    expect(useSettings.getState().settings.dustUsd).toBe(9);
    expect(useSettings.getState().settings.jupiterRps).toBe(
      DEFAULT_SETTINGS.jupiterRps,
    );
    expect(typeof useSettings.getState().update).toBe("function");
  });

  it("validates a tampered persisted blob on rehydrate", async () => {
    const load = async (settings: unknown) => {
      localStorage.setItem(
        "wt-settings-v1",
        JSON.stringify({ state: { settings }, version: 0 }),
      );
      await useSettings.persist.rehydrate();
      return useSettings.getState().settings as unknown as Record<
        string,
        unknown
      >;
    };
    const s = await load({
      customSolRpc: "https://evil.com",
      dustUsd: "x",
      jupiterRps: 0,
      priorityLevel: "Ultra",
      foo: 1,
    });
    expect(s.customSolRpc).toBeNull();
    expect(s.dustUsd).toBe(DEFAULT_SETTINGS.dustUsd);
    expect(s.jupiterRps).toBe(DEFAULT_SETTINGS.jupiterRps);
    expect(s.priorityLevel).toBe(DEFAULT_SETTINGS.priorityLevel);
    expect("foo" in s).toBe(false);
    expect(await load("garbage")).toEqual(DEFAULT_SETTINGS);
    expect(await load(null)).toEqual(DEFAULT_SETTINGS);
  });
});
