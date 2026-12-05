// Small helpers so every API route returns errors the same way: { error: "..." }.
import "server-only";
import { NextResponse } from "next/server";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function json(data: unknown, status = 200): Response {
  return NextResponse.json(data, { status });
}

/** Parse the request body, or fail with a clean 400. */
export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, "Body must be valid JSON");
  }
}

/**
 * Wrap a route handler: HttpError -> { error } with its status,
 * anything else -> logged + 500 (no internals leaked to the client).
 */
export function withErrors<A extends unknown[]>(
  handler: (req: Request, ...args: A) => Promise<Response>
) {
  return async (req: Request, ...args: A): Promise<Response> => {
    try {
      return await handler(req, ...args);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: "Internal server error" }, 500);
    }
  };
}
