import type { ErrorName } from '@bspoke/viewer-api';

/** Thrown by a request handler to reject with a specific API error. */
export class ViewerApiError extends Error {
  readonly error: ErrorName;

  constructor(error: ErrorName, message?: string) {
    super(message ?? error);
    this.error = error;
  }
}
