// HTTP-level error thrown by the service/repository layers and mapped to a response by router.mjs.
// `errors` is an optional [{field, message}] list used for 400 validation failures.
export class HttpError extends Error {
  constructor(status, message, errors) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    if (errors !== undefined) this.errors = errors;
  }
}
