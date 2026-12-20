// Help › About NuoCAD (dialogs/AboutWindow.tsx): who holds the copyright, the licence, where the source is, and on the
// hosted site its legal pages: the operator's legal notice (Impressum, § 5 ECG and § 25 MedienG) and privacy note
// (docs/deploy.md, "Legal pages"). Only nuocad.com's release sets the legal pages (main.tsx, when
// scripts/build-release.sh builds it): an embedding app, or another host of the app's build, has an operator and pages
// of its own, and shows none of nuocad.com's.

import { create } from "zustand";
import type { MenuItem } from "./shell/Menu";

/** The copyright line, as LICENSE has it ("The Licensed Work is (c) 2026 Erik Unger"). */
export const COPYRIGHT = "© 2026 Erik Unger";
export const LICENCE_NAME = "Business Source License 1.1";
export const REPOSITORY = "https://github.com/ungerik/NuoCAD";
/** The licence where the build does not carry its own licences.txt (an embedding app, the dev server). */
export const LICENCE_ONLINE = `${REPOSITORY}/blob/main/LICENSE`;

export interface LegalLinks {
  /** The operator's legal notice, a page of its own (another site's is fine when it names this one). */
  readonly legalNotice: string;
  /** The privacy note: what the site does with personal data. */
  readonly privacy: string;
}

/** nuocad.com's, published by Erik Unger as the sole proprietor behind unger.software: its legal notice names
 *  nuocad.com, and its privacy policy has a section for it. */
export const NUOCAD_COM: LegalLinks = {
  legalNotice: "https://unger.software/en/legal-notice",
  privacy: "https://unger.software/en/privacy#nuocad",
};

export const useAbout = create<{ readonly open: boolean; readonly legal: LegalLinks | null }>()(() => ({ open: false, legal: null }));

export function openAbout(): void {
  useAbout.setState({ open: true });
}

export function closeAbout(): void {
  useAbout.setState({ open: false });
}

export function setLegalLinks(legal: LegalLinks | null): void {
  useAbout.setState({ legal });
}

/** The licence a link names: the build's own licences.txt (LICENSE first, then the notices) where the page links it
 *  (vite.config.ts), else the repository's LICENSE. */
export function licenceUrl(doc: Pick<Document, "querySelector"> = document): string {
  return doc.querySelector('link[rel="license"][href="./licences.txt"]') ? "./licences.txt" : LICENCE_ONLINE;
}

/** The Help menu's items for the legal pages: none while no page set them. Each opens in a tab of its own, so the open
 *  design stays as it is. */
export function legalMenuItems(legal: LegalLinks | null, open: (url: string) => void = openTab): MenuItem[] {
  if (!legal) return [];
  return [
    { label: "Legal Notice", tip: "Who publishes this site (Impressum)", run: () => open(legal.legalNotice) },
    { label: "Privacy", tip: "What this site does with personal data: your designs stay on your computer", run: () => open(legal.privacy) },
  ];
}

export function openTab(url: string): void {
  window.open(url, "_blank", "noopener");
}
