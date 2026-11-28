import "server-only";

import { StackServerApp } from "@/stack/server-app";
import { stackClientApp } from "./client";

export const stackServerApp = new StackServerApp({
  inheritsFrom: stackClientApp,
});
