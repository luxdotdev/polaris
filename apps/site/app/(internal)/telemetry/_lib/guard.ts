/** Every dashboard page and route calls `requireAdmin` first; anyone else gets a 404. */
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { authorize, devAdmin, SESSION_COOKIE, type Admin } from "./admin";

export async function requireAdmin(): Promise<Admin> {
  const dev = devAdmin(process.env);

  if (dev !== null) return dev;

  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const admin = await authorize({ token, env: process.env, fetch });

  if (admin === null) notFound();

  return admin;
}
