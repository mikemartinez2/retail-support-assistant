/**
 * Better Auth's own endpoints: sign-up, sign-in, sign-out, session.
 *
 * One catch-all rather than a handler per operation, because the library
 * owns the routes and the shapes. Everything specific to this application
 * lives in lib/auth/index.ts.
 *
 * Note that the handler is resolved per request rather than at module scope.
 * The obvious spelling is
 *
 *   export const { GET, POST } = toNextJsHandler(getAuth().handler);
 *
 * and it fails `next build`: collecting configuration evaluates this module,
 * which would build the auth instance and its connection pool at build time,
 * where no database URL exists and none should. Deferring it to the request
 * is both what makes the build work and what keeps a pool from being opened
 * by anything that merely imports the file.
 */
import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/lib/auth/index.ts";

const handle = (req: Request) => toNextJsHandler(getAuth().handler).POST(req);

export const GET = handle;
export const POST = handle;
