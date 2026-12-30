/** Exit codes: 1 something went wrong or a post failed, 2 the command was wrong, 3 still going when --timeout ran out. */
export class CliError extends Error {
  constructor(message, { exitCode = 1, status } = {}) {
    super(message);
    this.exitCode = exitCode;
    this.status = status;
  }
}

export const usage = (message) => new CliError(message, { exitCode: 2 });
