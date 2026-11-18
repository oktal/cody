import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

export type SearchRegistry = Pick<
  ModelRegistry,
  "getAll" | "getApiKeyAndHeaders"
>;

export interface Source {
  url: string;
  title: string;
}

export interface Citation extends Source {
  start: number;
  end: number;
}

export interface EvidenceText {
  text: string;
  citations: Citation[];
}

export interface SearchProgress {
  searchCalls: number;
  successfulSearchCalls: number;
  queries: string[];
  pageActions: number;
  activity: string;
}

export interface SearchResult {
  provider: string;
  model: string;
  status: "complete" | "no-search" | "incomplete" | "disconnected" | "error";
  progress: SearchProgress;
  findings: EvidenceText[];
  discovered: Source[];
  warnings: string[];
}

export interface SearchRequest {
  query: string;
  model: string | undefined;
  registry: SearchRegistry;
  signal: AbortSignal;
  onProgress: ((progress: SearchProgress) => void) | undefined;
}

export interface SearchProvider {
  readonly id: string;
  search(request: SearchRequest): Promise<SearchResult>;
}
