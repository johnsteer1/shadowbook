import type { components, paths } from "@/lib/api/schema";
import createClient from "openapi-fetch";

export type ApiSchemas = components["schemas"];

export function getServerApiBaseUrl(): string {
  return process.env.API_INTERNAL_URL || "http://127.0.0.1:8000";
}

export const apiClient = createClient<paths>({
  baseUrl: "",
  credentials: "include",
});

export function createServerApiClient() {
  return createClient<paths>({
    baseUrl: getServerApiBaseUrl(),
  });
}
