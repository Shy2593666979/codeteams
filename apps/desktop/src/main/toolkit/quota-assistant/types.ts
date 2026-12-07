export interface QuotaConfig {
  enabled: boolean;
  time: string;
  weekdaysOnly: boolean;
  remind: boolean;
  desktop: boolean;
  executable: string;
}
export interface QuotaObservation {
  account: string;
  bucket: string;
  used: number;
  resetsAt: number;
  observedAt: number;
}
export interface QuotaNotice { id: string; title: string; body: string; at: string }
export interface QuotaSnapshot {
  config: QuotaConfig;
  observation: QuotaObservation | null;
  busy: boolean;
  message: string;
  notices: QuotaNotice[];
}
export interface QuotaApi {
  get(): Promise<QuotaSnapshot>;
  save(config: QuotaConfig): Promise<QuotaSnapshot>;
  refresh(): Promise<QuotaSnapshot>;
  selectExecutable(): Promise<string | null>;
  onChanged(listener: (snapshot: QuotaSnapshot) => void): () => void;
}
