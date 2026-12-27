// Help › About NuoCAD (dialogs/AboutWindow.tsx): who holds the copyright, the licence, where the source is, and on the
// hosted site its legal pages: the operator's legal notice (Impressum, § 5 ECG and § 25 MedienG) and privacy policy
// (docs/deploy.md, "Legal pages"). Only nuocad.com's release sets the legal pages (main.tsx, when
// scripts/build-release.sh builds it): an embedding app, or another host of the app's build, has an operator and pages
// of its own, and shows none of nuocad.com's.

import { create } from "zustand";
import type { MenuItem } from "./shell/Menu";

/** The copyright line: LICENSE's holder ("The Licensed Work is (c) 2026 Erik Unger"), without the year, which only
 *  the licence files carry. */
export const COPYRIGHT = "© Erik Unger";
export const LICENCE_NAME = "Business Source License 1.1";
export const REPOSITORY = "https://github.com/ungerik/NuoCAD";
/** The licence where the build does not carry its own licences.txt (an embedding app, the dev server). */
export const LICENCE_ONLINE = `${REPOSITORY}/blob/main/LICENSE`;

export interface LegalLinks {
  /** The operator's legal notice (Impressum). */
  readonly legalNotice: string;
  /** The privacy policy: what the site does with personal data. */
  readonly privacy: string;
}

/** nuocad.com's own pages, which scripts/build-release.sh copies from site/ into its release. */
export const NUOCAD_COM: LegalLinks = {
  legalNotice: "/legal-notice/",
  privacy: "/privacy/",
};

/** The same pages for the desktop app, which nuocad.com's operator distributes: on the site, opened in the browser. */
export const NUOCAD_COM_ONLINE: LegalLinks = {
  legalNotice: "https://nuocad.com/legal-notice/",
  privacy: "https://nuocad.com/privacy/",
};

export const useAbout = create<{ readonly open: boolean; readonly legal: LegalLinks | null; readonly downloads: boolean }>()(() => ({ open: false, legal: null, downloads: false }));

export function openAbout(): void {
  useAbout.setState({ open: true });
}

export function closeAbout(): void {
  useAbout.setState({ open: false });
}

export function setLegalLinks(legal: LegalLinks | null): void {
  useAbout.setState({ legal });
}

/** Whether Help and About offer NuoCAD's desktop app (src/ui/desktop.ts): only the app's own web edition says so
 *  (main.tsx); an embedding app, and the desktop app itself, do not. */
export function setDesktopDownloads(on: boolean): void {
  useAbout.setState({ downloads: on });
}

/** The licence a link names: the build's own licences.txt (LICENSE first, then the notices) where the page links it
 *  (vite.config.ts), else the repository's LICENSE. */
export function licenceUrl(doc: Pick<Document, "querySelector"> = document): string {
  return doc.querySelector('link[rel="license"][href="./licences.txt"]') ? "./licences.txt" : LICENCE_ONLINE;
}

/** The Help and NuoCAD menus' items for the legal pages: none while no page set them. Each opens in a tab of its own, so the open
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
