import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { create } from "zustand";
import { shortAddr } from "@/lib/format";
import { parseAddressList, parseSecretList } from "@/lib/keys/parse";
import {
  clearVault,
  decryptVault,
  encryptVault,
  loadVault,
  saveVault,
} from "@/lib/keys/vault";
import { keypairSigner, type SolSigner } from "@/solana/signer";

export type WalletEntry = {
  address: string;
  chain: "solana" | "evm";
  label: string;
  keypair: Keypair | null;
};

// Keys live in memory only: no persist middleware, no logging.
const signers = new WeakMap<Keypair, SolSigner>();

const sameAddr = (
  a: WalletEntry,
  address: string,
  chain: WalletEntry["chain"],
) =>
  a.chain === chain &&
  (chain === "evm"
    ? a.address.toLowerCase() === address.toLowerCase()
    : a.address === address);

/** Upgrades or adds keypairs; returns [newEntries, attachedCount]. */
function mergeKeypairs(
  entries: WalletEntry[],
  items: { keypair: Keypair; label?: string }[],
): { entries: WalletEntry[]; attached: number } {
  const next = [...entries];
  let attached = 0;
  for (const { keypair, label } of items) {
    const address = keypair.publicKey.toBase58();
    const i = next.findIndex((e) => sameAddr(e, address, "solana"));
    if (i === -1) {
      next.push({
        address,
        chain: "solana",
        label: label ?? shortAddr(address),
        keypair,
      });
      attached++;
    } else if (!next[i].keypair) {
      next[i] = { ...next[i], keypair };
      attached++;
    }
  }
  return { entries: next, attached };
}

interface WalletsState {
  entries: WalletEntry[];
  feeSponsor: string | null;
  addAddresses: (text: string) => {
    added: number;
    invalid: string[];
    secretDetected?: true;
  };
  importSecrets: (text: string) => {
    added: number;
    errors: { line: number; error: string }[];
  };
  remove: (address: string) => void;
  clear: () => void;
  setFeeSponsor: (address: string | null) => void;
  saveToDevice: (password: string) => Promise<void>;
  unlockFromDevice: (password: string) => Promise<number>;
  forgetDevice: () => Promise<void>;
  signerFor: (address: string) => SolSigner | null;
}

export const useWallets = create<WalletsState>()((set, get) => ({
  entries: [],
  feeSponsor: null,

  addAddresses(text) {
    const parsed = parseAddressList(text);
    const entries = [...get().entries];
    let added = 0;
    const push = (address: string, chain: WalletEntry["chain"]) => {
      if (entries.some((e) => sameAddr(e, address, chain))) return;
      entries.push({
        address,
        chain,
        label: shortAddr(address),
        keypair: null,
      });
      added++;
    };
    for (const a of parsed.solana) push(a, "solana");
    for (const a of parsed.evm) push(a, "evm");
    set({ entries });
    return {
      added,
      invalid: parsed.invalid,
      ...(parsed.secretDetected ? { secretDetected: true as const } : {}),
    };
  },

  importSecrets(text) {
    const { keypairs, errors } = parseSecretList(text);
    const { entries, attached } = mergeKeypairs(
      get().entries,
      keypairs.map((keypair) => ({ keypair })),
    );
    set({ entries });
    return { added: attached, errors };
  },

  remove(address) {
    set((s) => ({
      entries: s.entries.filter((e) => e.address !== address),
      feeSponsor: s.feeSponsor === address ? null : s.feeSponsor,
    }));
  },

  clear() {
    set({ entries: [], feeSponsor: null });
  },

  setFeeSponsor(address) {
    if (
      address !== null &&
      !get().entries.some((e) => e.address === address && e.keypair)
    ) {
      throw new Error("not_signer");
    }
    set({ feeSponsor: address });
  },

  async saveToDevice(password) {
    if (password.length < 8) throw new Error("weak_password");
    const keyed = get().entries.filter((e) => e.keypair);
    if (keyed.length === 0) throw new Error("nothing_to_save");
    const blob = await encryptVault(
      keyed.map((e) => ({
        label: e.label,
        secret: bs58.encode(e.keypair!.secretKey),
      })),
      password,
    );
    await saveVault(blob);
  },

  async unlockFromDevice(password) {
    const blob = await loadVault();
    if (!blob) throw new Error("no_vault");
    const items = await decryptVault(blob, password);
    const keypairs = items.map((i) => ({
      keypair: Keypair.fromSecretKey(bs58.decode(i.secret)),
      label: i.label,
    }));
    const { entries, attached } = mergeKeypairs(get().entries, keypairs);
    set({ entries });
    return attached;
  },

  async forgetDevice() {
    await clearVault();
  },

  signerFor(address) {
    const kp = get().entries.find(
      (e) => e.chain === "solana" && e.address === address,
    )?.keypair;
    if (!kp) return null;
    let s = signers.get(kp);
    if (!s) {
      s = keypairSigner(kp);
      signers.set(kp, s);
    }
    return s;
  },
}));
