/**
 * Vulnerabilities (ENG-1086; DESIGN.md, Vulnerabilities): the view of the selected Workspace's
 * Vulnerabilities and Sweeps. The interface for the shell and its previews.
 */
export { VulnerabilitiesMode, vulnerabilitiesChunk } from "./ui/LazyVulnerabilitiesMode.tsx";

export { VulnerabilitiesLayer } from "./data/hooks.tsx";

export { liveVulnerabilitiesApi, type VulnerabilitiesApi } from "./data/api.ts";
