import type { NxJsonConfiguration } from 'nx/src/devkit-exports';

export type RemoteCache = {
  readonly retrieve: (hash: string, cacheDirectory: string) => Promise<boolean>;
  readonly store: (hash: string, cacheDirectory: string) => Promise<boolean>;
};

export type RunnerOptions = {
  readonly cacheableOperations?: readonly string[];
  readonly cacheableTargets?: readonly string[];
  readonly maxArtifactSizeBytes?: number;
  readonly maxExtractedSizeBytes?: number;
  readonly retries?: number;
  readonly server?: string;
  readonly skipNxCache?: boolean;
  readonly skipRemoteCache?: boolean;
  readonly timeoutMs?: number;
  readonly [key: string]: unknown;
};

export type NxJsonLike = {
  readonly enableDbCache?: boolean;
  readonly useLegacyCache?: boolean;
};

// Nx declares custom-runner options as any. Keep them unknown until cleanup validates them.
export type WorkspaceNxJson = Omit<NxJsonConfiguration, 'tasksRunnerOptions'> &
  NxJsonLike & {
    readonly tasksRunnerOptions?: Record<
      string,
      {
        readonly runner?: string;
        readonly options?: Record<string, unknown>;
      }
    >;
  };

export type TasksRunnerContext = {
  readonly nxJson?: NxJsonLike;
  readonly [key: string]: unknown;
};

export type TasksRunner = (tasks: readonly unknown[], options: RunnerOptions, context?: TasksRunnerContext) => unknown;

export type ResolvedConfig = {
  readonly accessToken?: string;
  readonly maxArtifactSizeBytes: number;
  readonly maxExtractedSizeBytes: number;
  readonly retries: number;
  readonly server: URL;
  readonly timeoutMs: number;
};

export type WarningHandler = (message: string) => void;
