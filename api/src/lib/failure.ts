import type { ErrorCode } from '@pawsitivemileage/contracts';

/**
 * A request the API refuses, with the code and message the client gets. Throw it from anywhere
 * below a handler; serve() turns it into the error response.
 */
export class Failure extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'Failure';
  }
}
