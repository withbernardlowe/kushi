/** Why the command stops: something its caller has to put right, told in its message. */
export class Problem extends Error {
  /** 2 when the arguments are wrong, 1 for everything else. */
  readonly exitCode: 1 | 2;

  constructor(message: string, exitCode: 1 | 2 = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Where the settings, and how to read the output, are explained. */
export const DOCUMENT = "docs/agents/diagnostics.md";

/** The part of `fetch` the command uses. */
export type DiagnosticsFetch = (
  url: string,
  init?: {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal?: AbortSignal;
  },
) => Promise<Response>;
