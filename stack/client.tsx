import { StackClientApp } from "@/stack/client-app";

export const stackClientApp = new StackClientApp({
  tokenStore: "nextjs-cookie",
});
