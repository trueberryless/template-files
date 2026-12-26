export type Preset = "site" | "plugin" | "tooling";

export type Props = Record<string, string>;

export type Operation =
  | { type: "agents"; source: string; target: string }
  | { type: "copy"; source: string; target: string; props: Props }
  | {
      type: "ci";
      source: string;
      target: string;
      props: Props;
      fullHistory: boolean;
    }
  | { type: "merge-json"; source: string; target: string; props: Props }
  | { type: "merge-yaml"; source: string; target: string; props: Props }
  | { type: "add-missing-lines"; source: string; target: string; props: Props }
  | { type: "replace-license"; source: string; target: string; props: Props }
  | { type: "move-ignore-patterns"; source: string; target: string }
  | { type: "prune-yaml-list"; target: string; key: string }
  | { type: "remove-prettier"; target: string }
  | { type: "replace-tsx"; target: string }
  | { type: "delete"; target: string };

export interface SyncSummary {
  changedFiles: number;
  pullRequestUrl: string | undefined;
  repository: string;
}
