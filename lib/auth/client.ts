"use client";

/**
 * The browser half of Better Auth.
 *
 * No baseURL: the client defaults to the origin it is served from, which is
 * what makes this work unchanged across localhost, a preview deployment and
 * production. Hardcoding a URL here is the usual way a preview deployment
 * ends up authenticating against production.
 */
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();
export const { signIn, signUp, signOut, useSession } = authClient;
