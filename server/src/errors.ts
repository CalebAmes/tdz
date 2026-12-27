// Failures that are the caller's to see: they become an ApiError body with this HTTP status.
// Anything else that is thrown is a bug or an I/O problem and is reported as a bare 500.
import type { ApiError } from "../../shared/api.ts";

export class ApiFailure extends Error {
  status: number;
  reason: string | undefined;

  constructor(status: number, error: string, reason?: string) {
    super(error);
    this.name = "ApiFailure";
    this.status = status;
    this.reason = reason;
  }

  body(): ApiError {
    return this.reason === undefined ? { error: this.message } : { error: this.message, reason: this.reason };
  }
}

export const badInput = (reason: string) => new ApiFailure(400, "bad input", reason);
export const notFound = (what: string) => new ApiFailure(404, "not found", `no such ${what}`);
export const wrongState = (reason: string) => new ApiFailure(409, "wrong state", reason);
